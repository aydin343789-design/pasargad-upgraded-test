/**
 * Global "Cyrus the Great" social feed over the public blind MQTT relays.
 *
 * Everything is signed by the author's Ed25519 identity and distributed through
 * the same anonymous public brokers used for direct messages. There is no
 * central server: brokers only see topic names derived from public keys or
 * hashes and opaque, signed records.
 *
 * Topics (prefix gereh/v2/cyrus):
 *   u/<author>                         retained channel state (profile + newest posts)
 *   e/<author>/<postId>/<liker>        retained like record for one post
 *   c/<hash(postKey)>/<issuer>/<id>    retained comment record (tombstone on delete)
 *   r/<hash(postKey)>/<reporter>       retained report for the owner/moderator
 *   b/<author>                         retained owner ban record
 *   t/<hash(postKey)>                  retained owner takedown record
 *   mr/<assetId>                       live media request { rid, need[] }
 *   m/<assetId>/<index>                live encrypted media chunk { to, d }
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  cyrusPostKey,
  readCyrusRecord,
  type CyrusComment,
  type CyrusEvent,
  type CyrusProfile,
  type CyrusRecord,
  type CyrusTarget,
} from './cyrus';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  randomBytes,
  utf8ToBytes,
} from './encoding';
import { ASSET_CHUNK, openAsset } from './largeMedia';
import type { MeshItem } from './meshStorage';
import type { LargeMediaReference, LocalIdentity } from './types';

export const CYRUS_NET_PREFIX = 'gereh/v2/cyrus';
export const CYRUS_MEDIA_PIECE = 96 * 1024;
export const CYRUS_CHANNEL_POSTS = 24;
export const CYRUS_RECORD_LIMIT = 900;

const RECORD_LABEL = 'pasargad-cyrus-v1:';
const MOD_LABEL = 'pasargad-cyrus-mod-v1:';
const REPORT_LABEL = 'pasargad-cyrus-report-v1:';
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const POST_ID = /^[a-f0-9]{24}$/;
const PROVIDER_BURST = 6;
const PROVIDER_GAP_MS = 45;
const REQUEST_RETRY_MS = 5000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export function cyrusTopicHash(postKey: string) {
  return bytesToHex(sha256(utf8ToBytes(postKey)), 16);
}

export const cyrusTopics = {
  feed: () => `${CYRUS_NET_PREFIX}/u/+`,
  channel: (author: string) => `${CYRUS_NET_PREFIX}/u/${author}`,
  like: (target: CyrusTarget, liker: string) => `${CYRUS_NET_PREFIX}/e/${target.author}/${target.postId}/${liker}`,
  likeSub: (target: CyrusTarget) => `${CYRUS_NET_PREFIX}/e/${target.author}/${target.postId}/+`,
  comment: (target: CyrusTarget, issuer: string, id: string) =>
    `${CYRUS_NET_PREFIX}/c/${cyrusTopicHash(cyrusPostKey(target))}/${issuer}/${id}`,
  commentSub: (target: CyrusTarget) => `${CYRUS_NET_PREFIX}/c/${cyrusTopicHash(cyrusPostKey(target))}/+/+`,
  reports: () => `${CYRUS_NET_PREFIX}/r/+`,
  report: (target: CyrusTarget, reporter: string) =>
    `${CYRUS_NET_PREFIX}/r/${cyrusTopicHash(cyrusPostKey(target))}/${reporter}`,
  bans: () => `${CYRUS_NET_PREFIX}/b/+`,
  ban: (author: string) => `${CYRUS_NET_PREFIX}/b/${author}`,
  takedowns: () => `${CYRUS_NET_PREFIX}/t/+`,
  takedown: (target: CyrusTarget) => `${CYRUS_NET_PREFIX}/t/${cyrusTopicHash(cyrusPostKey(target))}`,
  mediaRequest: (assetId: string) => `${CYRUS_NET_PREFIX}/mr/${assetId}`,
  mediaChunk: (assetId: string, index: number) => `${CYRUS_NET_PREFIX}/m/${assetId}/${index}`,
  mediaChunks: (assetId: string) => `${CYRUS_NET_PREFIX}/m/${assetId}/#`,
};

export function isCyrusNetTopic(topic: string) {
  return topic.startsWith(`${CYRUS_NET_PREFIX}/`);
}

export function encryptedAssetSize(ref: LargeMediaReference) {
  return ref.plainSize + 16 * Math.ceil(ref.plainSize / ASSET_CHUNK);
}

/** Rebuild the exact wire blob a record was signed with (Ed25519 is deterministic). */
export function rawRecord(identity: LocalIdentity, record: Pick<CyrusRecord, 'issuer' | 'event'>) {
  const data = JSON.stringify({ issuer: record.issuer, event: record.event });
  const sig = bytesToBase64Url(
    ed25519.sign(utf8ToBytes(`${RECORD_LABEL}${data}`), base64UrlToBytes(identity.ed25519Private))
  );
  return JSON.stringify({ data, sig });
}

async function readBlob(blob: string): Promise<CyrusRecord | null> {
  if (!blob || blob.length > 200_000) return null;
  // Content-addressed id: identical wire blobs dedupe across retained republishes.
  const id = `net-${bytesToHex(sha256(utf8ToBytes(blob)), 16)}`;
  return readCyrusRecord({ id, kind: 'social', bytes: blob.length, expiresAt: Date.now() + 1,
    body: new Blob([blob], { type: 'application/json' }) });
}

/** Channel state = retained snapshot of an author's profile + newest posts. */
export function buildChannelState(author: string, records: Pick<CyrusRecord, 'issuer' | 'event'>[], now = Date.now()) {
  const mine = records.filter((r) => r.issuer === author);
  let profile: CyrusProfile | undefined;
  let profileAt = -1;
  const removed = new Set(mine.flatMap((r) => (r.event.type === 'remove' ? [r.event.id] : [])));
  for (const { event } of mine) {
    if (event.type === 'profile' && event.createdAt > profileAt) {
      profile = event.profile;
      profileAt = event.createdAt;
    }
  }
  const posts = new Map<string, Extract<CyrusEvent, { type: 'post' }>>();
  for (const { event } of [...mine].sort((a, b) => b.event.createdAt - a.event.createdAt)) {
    if (event.type !== 'post' || posts.has(event.id) || removed.has(event.id) || event.expiresAt <= now) continue;
    posts.set(event.id, event);
  }
  return {
    profile: profile || null,
    records: [...posts.values()].slice(0, CYRUS_CHANNEL_POSTS).map((event) => ({ issuer: author, event })),
  };
}

export type ModerationKind = 'ban' | 'unban' | 'takedown' | 'untakedown';

export interface ModerationEvent {
  v: 1;
  kind: ModerationKind;
  author?: string;
  postKey?: string;
  reason: string;
  at: number;
  by: string;
  sig: string;
}

function modMessage(event: Omit<ModerationEvent, 'sig'>) {
  return `${MOD_LABEL}${JSON.stringify(event)}`;
}

export function signModeration(identity: LocalIdentity, kind: ModerationKind, params: {
  author?: string;
  target?: CyrusTarget;
  reason?: string;
  at?: number;
}): ModerationEvent {
  if ((kind === 'ban' || kind === 'unban') && !(params.author && PUBLIC_KEY.test(params.author))) {
    throw new Error('شناسهٔ کاربر معتبر نیست.');
  }
  if ((kind === 'takedown' || kind === 'untakedown') && !params.target) throw new Error('انتشار انتخاب نشده است.');
  const body: Omit<ModerationEvent, 'sig'> = {
    v: 1,
    kind,
    ...(params.author ? { author: params.author } : {}),
    ...(params.target ? { postKey: cyrusPostKey(params.target) } : {}),
    reason: (params.reason || '').trim().slice(0, 200),
    at: params.at || Date.now(),
    by: identity.ed25519Public,
  };
  const sig = bytesToBase64Url(ed25519.sign(utf8ToBytes(modMessage(body)), base64UrlToBytes(identity.ed25519Private)));
  return { ...body, sig };
}

export function verifyModeration(raw: string, allowed: Set<string>): ModerationEvent | null {
  try {
    if (!raw || raw.length > 4096) return null;
    const event = JSON.parse(raw) as ModerationEvent;
    if (!event || event.v !== 1 || !['ban', 'unban', 'takedown', 'untakedown'].includes(event.kind)) return null;
    if (typeof event.by !== 'string' || !PUBLIC_KEY.test(event.by) || !allowed.has(event.by)) return null;
    if (typeof event.sig !== 'string' || !Number.isSafeInteger(event.at) || typeof event.reason !== 'string') return null;
    if ((event.kind === 'ban' || event.kind === 'unban') && !(event.author && PUBLIC_KEY.test(event.author))) return null;
    if ((event.kind === 'takedown' || event.kind === 'untakedown')
      && !(event.postKey && event.postKey.length <= 80 && /^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/.test(event.postKey))) return null;
    const { sig, ...body } = event;
    return ed25519.verify(base64UrlToBytes(sig), utf8ToBytes(modMessage(body)), base64UrlToBytes(event.by)) ? event : null;
  } catch {
    return null;
  }
}

export interface CyrusReport {
  v: 1;
  kind: 'report';
  target: CyrusTarget;
  reason: string;
  at: number;
  by: string;
  sig: string;
}

export function signReport(identity: LocalIdentity, target: CyrusTarget, reason: string, at = Date.now()): CyrusReport {
  if (!POST_ID.test(target.postId) || !PUBLIC_KEY.test(target.author)) throw new Error('انتشار معتبر نیست.');
  const body = { v: 1 as const, kind: 'report' as const, target, reason: reason.trim().slice(0, 200), at, by: identity.ed25519Public };
  const sig = bytesToBase64Url(ed25519.sign(utf8ToBytes(`${REPORT_LABEL}${JSON.stringify(body)}`), base64UrlToBytes(identity.ed25519Private)));
  return { ...body, sig };
}

export function verifyReport(raw: string): CyrusReport | null {
  try {
    if (!raw || raw.length > 4096) return null;
    const report = JSON.parse(raw) as CyrusReport;
    if (!report || report.kind !== 'report' || !report.target || typeof report.reason !== 'string'
      || typeof report.by !== 'string' || !PUBLIC_KEY.test(report.by) || !Number.isSafeInteger(report.at)
      || !PUBLIC_KEY.test(report.target.author) || !POST_ID.test(report.target.postId)) return null;
    const { sig, ...body } = report;
    return ed25519.verify(base64UrlToBytes(sig), utf8ToBytes(`${REPORT_LABEL}${JSON.stringify(body)}`),
      base64UrlToBytes(report.by)) ? report : null;
  } catch {
    return null;
  }
}

export const CYRUS_REPORT_REASONS = [
  'فحاشی و توهین',
  'محتوای مستهجن',
  'خشونت یا خطر جانی',
  'آزار و تهدید',
  'کلاهبرداری و اسپم',
  'سایر موارد',
];

export interface RelayLike {
  publish(topic: string, payload: string, retain?: boolean): boolean;
  addSubscription(topic: string): void;
  removeSubscription(topic: string): void;
}

export interface CyrusNetHandlers {
  relay: () => RelayLike | null;
  identity: () => LocalIdentity | null;
  onRecords: (records: CyrusRecord[]) => void;
  onModeration: (event: ModerationEvent) => void;
  onReport: (report: CyrusReport) => void;
  onCommentOnMine: (comment: CyrusComment & { issuer: string }) => void;
  loadAsset: (id: string) => Promise<MeshItem | undefined>;
  saveAsset: (item: MeshItem) => Promise<void>;
  cloudFetch?: (ref: LargeMediaReference, onProgress: (n: number) => void, signal?: AbortSignal) => Promise<Blob | null>;
}

interface Download {
  rid: string;
  ref: LargeMediaReference;
  mime: string;
  encryptedSize: number;
  total: number;
  parts: Map<number, Uint8Array>;
  onProgress: (n: number) => void;
  resolve: (blob: Blob) => void;
  reject: (error: Error) => void;
  timer: number | null;
  lastProgressAt: number;
  topic: string;
  cleanup: () => void;
}

interface Provider {
  ref: LargeMediaReference;
  mime: string;
  item?: Promise<MeshItem | undefined>;
  active: number;
  queue: Array<{ index: number; rid: string }>;
}

export class CyrusNet {
  private watched = new Map<string, { topics: string[]; refs: number }>();
  private downloads = new Map<string, Download>();
  private providers = new Map<string, Provider>();

  constructor(private handlers: CyrusNetHandlers, private moderators: () => Set<string>) {}

  private relay() { return this.handlers.relay(); }

  /** Base subscriptions required while the app is online. */
  baseTopics(ownPosts: { target: CyrusTarget; asset: LargeMediaReference; mime: string }[], isModerator: boolean) {
    const topics = [cyrusTopics.feed(), cyrusTopics.bans(), cyrusTopics.takedowns()];
    if (isModerator) topics.push(cyrusTopics.reports());
    for (const post of ownPosts.slice(0, CYRUS_CHANNEL_POSTS)) {
      topics.push(cyrusTopics.commentSub(post.target));
      this.registerAsset(post.asset, post.mime);
    }
    return topics;
  }

  handleMessage(topic: string, payload: string) {
    if (!isCyrusNetTopic(topic) || !payload) return;
    const rest = topic.slice(CYRUS_NET_PREFIX.length + 1);
    if (rest.startsWith('u/')) return this.readChannel(payload, rest.slice(2));
    if (rest.startsWith('e/') || rest.startsWith('c/')) {
      const myKey = this.handlers.identity()?.ed25519Public;
      void readBlob(payload).then((record) => {
        if (!record) return;
        if (myKey && record.event.type === 'comment' && record.issuer !== myKey
          && record.event.target.author === myKey) {
          this.handlers.onCommentOnMine({ ...record.event, issuer: record.issuer });
        }
        this.handlers.onRecords([record]);
      });
      return;
    }
    if (rest.startsWith('b/')) {
      const event = verifyModeration(payload, this.moderators());
      if (event && event.author === rest.slice(2)) this.handlers.onModeration(event);
      return;
    }
    if (rest.startsWith('t/')) {
      const event = verifyModeration(payload, this.moderators());
      if (event) this.handlers.onModeration(event);
      return;
    }
    if (rest.startsWith('r/')) {
      const report = verifyReport(payload);
      if (report && cyrusTopicHash(cyrusPostKey(report.target)) === rest.slice(2).split('/')[0]) {
        this.handlers.onReport(report);
      }
      return;
    }
    if (rest.startsWith('m/')) return this.receiveChunk(rest.slice(2), payload);
    if (rest.startsWith('mr/')) return this.receiveRequest(rest.slice(3), payload);
  }

  private readChannel(payload: string, author: string) {
    if (!PUBLIC_KEY.test(author) || payload.length > 900_000) return;
    let blobs: unknown;
    try {
      const state = JSON.parse(payload) as { v?: number; a?: string; r?: unknown };
      if (state.v !== 1 || state.a !== author || !Array.isArray(state.r)) return;
      blobs = state.r;
    } catch { return; }
    void Promise.all((blobs as unknown[]).slice(0, CYRUS_CHANNEL_POSTS + 1).map((blob) =>
      typeof blob === 'string' ? readBlob(blob) : null
    )).then((records) => {
      const valid = records.filter((r): r is CyrusRecord => Boolean(r && r.issuer === author));
      if (valid.length) this.handlers.onRecords(valid);
    });
  }

  private channelPayload(identity: LocalIdentity, records: Pick<CyrusRecord, 'issuer' | 'event'>[]) {
    const state = buildChannelState(identity.ed25519Public, records);
    const blobs: string[] = [];
    if (state.profile) {
      blobs.push(rawRecord(identity, { issuer: identity.ed25519Public,
        event: { type: 'profile', profile: state.profile, createdAt: Date.now() } }));
    }
    for (const record of state.records) blobs.push(rawRecord(identity, record));
    return JSON.stringify({ v: 1, a: identity.ed25519Public, r: blobs });
  }

  /** Publish a freshly signed local record to the global feed. */
  publishRecord(record: Pick<CyrusRecord, 'issuer' | 'event'>, allMyRecords: Pick<CyrusRecord, 'issuer' | 'event'>[]) {
    const relay = this.relay();
    const identity = this.handlers.identity();
    if (!relay || !identity || record.issuer !== identity.ed25519Public) return;
    const event = record.event;
    if (event.type === 'profile' || event.type === 'post' || event.type === 'remove') {
      relay.publish(cyrusTopics.channel(identity.ed25519Public), this.channelPayload(identity, allMyRecords), true);
      return;
    }
    const blob = rawRecord(identity, record);
    if (event.type === 'like') relay.publish(cyrusTopics.like(event.target, identity.ed25519Public), blob, true);
    else if (event.type === 'comment' || event.type === 'remove-comment') {
      relay.publish(cyrusTopics.comment(event.target, identity.ed25519Public, event.id), blob, true);
    }
  }

  /** Re-publish my retained channel snapshot (e.g. after reconnecting). */
  republishChannel(allMyRecords: Pick<CyrusRecord, 'issuer' | 'event'>[]) {
    const relay = this.relay();
    const identity = this.handlers.identity();
    if (!relay || !identity || !allMyRecords.some((r) => r.issuer === identity.ed25519Public)) return;
    relay.publish(cyrusTopics.channel(identity.ed25519Public), this.channelPayload(identity, allMyRecords), true);
  }

  /** Subscribe to retained likes/comments of a post while it is on screen. */
  watchPost(target: CyrusTarget) {
    const key = cyrusPostKey(target);
    const entry = this.watched.get(key) || { topics: [cyrusTopics.likeSub(target), cyrusTopics.commentSub(target)], refs: 0 };
    entry.refs += 1;
    this.watched.set(key, entry);
    if (entry.refs === 1) {
      for (const topic of entry.topics) this.relay()?.addSubscription(topic);
    }
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const current = this.watched.get(key);
      if (!current) return;
      current.refs -= 1;
      if (current.refs > 0) return;
      this.watched.delete(key);
      for (const topic of current.topics) this.relay()?.removeSubscription(topic);
    };
  }

  /** Register locally stored encrypted media so we can serve viewers on demand. */
  registerAsset(ref: LargeMediaReference, mime: string) {
    if (!ref || this.providers.has(ref.id)) return;
    this.providers.set(ref.id, { ref, mime, active: 0, queue: [] });
    this.relay()?.addSubscription(cyrusTopics.mediaRequest(ref.id));
  }

  unregisterAsset(id: string) {
    if (!this.providers.delete(id)) return;
    this.relay()?.removeSubscription(cyrusTopics.mediaRequest(id));
  }

  private async assetItem(provider: Provider) {
    provider.item ??= this.handlers.loadAsset(provider.ref.id).catch(() => undefined);
    return provider.item;
  }

  private receiveRequest(assetId: string, payload: string) {
    const provider = this.providers.get(assetId);
    if (!provider || payload.length > 16_000) return;
    try {
      const request = JSON.parse(payload) as { rid?: string; need?: unknown };
      if (typeof request.rid !== 'string' || !/^[A-Za-z0-9_-]{8,24}$/.test(request.rid) || !Array.isArray(request.need)) return;
      const total = Math.ceil(encryptedAssetSize(provider.ref) / CYRUS_MEDIA_PIECE);
      for (const value of request.need.slice(0, 512)) {
        if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) >= total) continue;
        const index = value as number;
        if (provider.queue.some((q) => q.index === index && q.rid === request.rid)) continue;
        if (provider.queue.length >= 512) break;
        provider.queue.push({ index, rid: request.rid });
      }
      void this.flushProvider(provider);
    } catch { /* malformed request */ }
  }

  private async flushProvider(provider: Provider) {
    if (provider.active) return;
    const item = await this.assetItem(provider);
    if (!item) { provider.queue.length = 0; return; }
    const encryptedSize = encryptedAssetSize(provider.ref);
    while (provider.queue.length && provider.active < PROVIDER_BURST) {
      const relay = this.relay();
      if (!relay) { provider.queue.length = 0; return; }
      const next = provider.queue.shift()!;
      const start = next.index * CYRUS_MEDIA_PIECE;
      if (start >= encryptedSize) continue;
      provider.active += 1;
      void item.body.slice(start, Math.min(encryptedSize, start + CYRUS_MEDIA_PIECE)).arrayBuffer().then((bytes) => {
        relay.publish(cyrusTopics.mediaChunk(provider.ref.id, next.index),
          JSON.stringify({ to: next.rid, d: bytesToBase64Url(new Uint8Array(bytes)) }));
      }).catch(() => {}).finally(() => {
        window.setTimeout(() => {
          provider.active -= 1;
          if (provider.queue.length) void this.flushProvider(provider);
        }, PROVIDER_GAP_MS);
      });
    }
  }

  private receiveChunk(rest: string, payload: string) {
    const [assetId, indexText] = rest.split('/');
    const index = Number(indexText);
    if (!/^[a-f0-9]{64}$/.test(assetId || '') || !Number.isSafeInteger(index) || index < 0) return;
    const targets = [...this.downloads.values()].filter((d) => d.ref.id === assetId && !d.parts.has(index));
    if (!targets.length || payload.length > CYRUS_MEDIA_PIECE * 2) return;
    let message: { to?: string; d?: string };
    try { message = JSON.parse(payload) as { to?: string; d?: string }; } catch { return; }
    if (typeof message.to !== 'string' || typeof message.d !== 'string') return;
    for (const download of targets) {
      if (message.to !== download.rid) continue;
      try {
        const bytes = base64UrlToBytes(message.d);
        const expected = Math.min(CYRUS_MEDIA_PIECE, download.encryptedSize - index * CYRUS_MEDIA_PIECE);
        if (bytes.length !== expected) continue;
        download.parts.set(index, bytes);
        download.lastProgressAt = Date.now();
        download.onProgress(Math.min(.98, download.parts.size / download.total));
        if (download.parts.size >= download.total) this.finishDownload(download);
      } catch { /* malformed chunk */ }
    }
  }

  private finishDownload(download: Download) {
    if (download.timer) window.clearInterval(download.timer);
    download.cleanup();
    this.downloads.delete(download.rid);
    const parts: BlobPart[] = [];
    for (let i = 0; i < download.total; i += 1) {
      const part = download.parts.get(i);
      if (!part) { download.reject(new Error('ریلز ناقص دریافت شد.')); return; }
      parts.push(part as BlobPart);
    }
    const item: MeshItem = { id: download.ref.id, kind: 'asset', bytes: download.encryptedSize,
      expiresAt: Date.now() + 31 * 24 * 60 * 60 * 1000, keep: true, body: new Blob(parts) };
    download.onProgress(1);
    void this.handlers.saveAsset(item).catch(() => {}).then(() =>
      openAsset(item, download.ref, download.mime)
    ).then(download.resolve).catch(download.reject);
  }

  /** Download a reel posted by someone else (cloud cache first, then peer relays). */
  fetchMedia(ref: LargeMediaReference, mime: string, onProgress: (n: number) => void, signal?: AbortSignal): Promise<Blob> {
    return new Promise<Blob>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => { if (!settled) { settled = true; signal?.removeEventListener('abort', aborted); fn(); } };
      const aborted = () => done(() => reject(new DOMException('Operation canceled', 'AbortError')));
      if (signal?.aborted) return aborted();
      signal?.addEventListener('abort', aborted, { once: true });

      void (async () => {
        if (this.handlers.cloudFetch) {
          try {
            const cached = await this.handlers.cloudFetch(ref, (n) => { if (!settled) onProgress(n * .95); }, signal);
            if (cached && !settled) {
              const item: MeshItem = { id: ref.id, kind: 'asset', bytes: cached.size,
                expiresAt: Date.now() + 31 * 24 * 60 * 60 * 1000, keep: true, body: cached };
              await this.handlers.saveAsset(item).catch(() => {});
              const blob = await openAsset(item, ref, mime);
              if (settled) return;
              onProgress(1);
              done(() => resolve(blob));
              return;
            }
          } catch { /* fall back to peer relays */ }
        }
        if (settled) return;
        const relay = this.relay();
        if (!relay) return done(() => reject(new Error('به رله‌ها متصل نیستید.')));
        const encryptedSize = encryptedAssetSize(ref);
        const total = Math.ceil(encryptedSize / CYRUS_MEDIA_PIECE);
        const rid = bytesToBase64Url(randomBytes(9));
        const topic = cyrusTopics.mediaChunks(ref.id);
        const send = (indices?: number[]) => {
          const need = indices ?? Array.from({ length: Math.min(total, 512) }, (_, i) => i).filter((i) => !download.parts.has(i));
          relay.publish(cyrusTopics.mediaRequest(ref.id), JSON.stringify({ rid, need, at: Date.now() }));
        };
        const download: Download = {
          rid, ref, mime, encryptedSize, total, parts: new Map(), onProgress,
          resolve: (blob) => done(() => resolve(blob)),
          reject: (error) => done(() => reject(error)),
          timer: null, lastProgressAt: Date.now(), topic,
          cleanup: () => {
            if (download.timer) window.clearInterval(download.timer);
            download.timer = null;
            relay.removeSubscription(topic);
          },
        };
        download.timer = window.setInterval(() => {
          if (Date.now() - download.lastProgressAt > DOWNLOAD_TIMEOUT_MS) {
            this.downloads.delete(rid);
            download.cleanup();
            done(() => reject(new Error('ریلز از رله‌ها دریافت نشد. صاحب ریلز آنلاین نیست؛ بعداً دوباره تلاش کنید.')));
            return;
          }
          send();
        }, REQUEST_RETRY_MS);
        this.downloads.set(rid, download);
        relay.addSubscription(topic);
        send();
      })();
    });
  }

  report(identity: LocalIdentity, target: CyrusTarget, reason: string) {
    const report = signReport(identity, target, reason);
    this.relay()?.publish(cyrusTopics.report(target, identity.ed25519Public), JSON.stringify(report), true);
    return report;
  }

  publishModeration(event: ModerationEvent) {
    const relay = this.relay();
    if (!relay) return false;
    if (event.kind === 'ban' || event.kind === 'unban') {
      return relay.publish(cyrusTopics.ban(event.author!), JSON.stringify(event), true);
    }
    const [author, postId] = event.postKey!.split(':');
    return relay.publish(cyrusTopics.takedown({ author, postId }), JSON.stringify(event), true);
  }
}
