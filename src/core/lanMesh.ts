import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { deflateSync, inflateSync } from 'fflate';
import { decodeContactCard, encodeContactCard, identityToCard } from './crypto';
import { base64UrlToBytes, bytesToBase64Url, bytesToHex, bytesToUtf8, randomBytes, utf8ToBytes } from './encoding';
import { MeshStorage, MIB, validMeshMeta, type MeshItem, type MeshKind, type MeshMeta } from './meshStorage';
import type { ContactCard, LocalIdentity } from './types';

const LABEL = 'pasargad-lan-v1';
const CODE_TTL = 8 * 60_000;
const MAX_PEERS = 8;
const FRAGMENT = 16 * 1024;
const BUFFER_LIMIT = 512 * 1024;

export type MeshState = 'pairing' | 'connecting' | 'connected' | 'disconnected';

export interface MeshPeer {
  id: string;
  card: ContactCard;
  state: MeshState;
}

export interface MeshSnapshot {
  peers: MeshPeer[];
  pending: number;
  sent: number;
  received: number;
  transfer?: { direction: 'out' | 'in'; bytes: number; total: number };
}

type CandidateCode = {
  type: 'offer' | 'answer';
  id: string;
  expiresAt: number;
  card: string;
  sdp: string;
  sig: string;
};
type Inbound = {
  meta: MeshMeta;
  chunks: ArrayBuffer[];
  received: number;
  hash: ReturnType<typeof sha256.create>;
  started: number;
};
interface Link {
  id: string;
  rtc: RTCPeerConnection;
  card?: ContactCard;
  channel?: RTCDataChannel;
  state: MeshState;
  expiresAt: number;
  queue: Set<string>;
  requested: Map<string, number>;
  sending: boolean;
  incoming?: Inbound;
  activeSend?: string;
}

function pairingInput(code: Omit<CandidateCode, 'sig'>) {
  return utf8ToBytes(JSON.stringify([LABEL, code.type, code.id, code.expiresAt, code.card, code.sdp]));
}

export function readMeshCode(raw: string) {
  try {
    const token = raw.match(/PGM1\.[A-Za-z0-9_-]{30,26000}/)?.[0];
    if (!token) throw new Error();
    const value = JSON.parse(bytesToUtf8(inflateSync(base64UrlToBytes(token.slice(5)), {
      out: new Uint8Array(32_768),
    }))) as CandidateCode;
    if ((value.type !== 'offer' && value.type !== 'answer') || !/^[a-f0-9]{24}$/.test(value.id)
      || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now()
      || value.expiresAt > Date.now() + CODE_TTL + 30_000 || typeof value.sdp !== 'string'
      || value.sdp.length > 24_000 || !value.sdp.startsWith('v=0') || typeof value.card !== 'string') throw new Error();
    const card = decodeContactCard(value.card);
    if (!card || !ed25519.verify(base64UrlToBytes(value.sig), pairingInput(value), base64UrlToBytes(card.ed25519Public))) {
      throw new Error();
    }
    return { code: value, card };
  } catch {
    throw new Error('کد اتصال معتبر نیست یا منقضی شده است. از دستگاه دیگر کد تازه بگیرید.');
  }
}

async function gather(rtc: RTCPeerConnection) {
  if (rtc.iceGatheringState !== 'complete') {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        rtc.removeEventListener('icegatheringstatechange', changed);
        resolve();
      };
      const changed = () => { if (rtc.iceGatheringState === 'complete') finish(); };
      const timer = setTimeout(finish, 4500);
      rtc.addEventListener('icegatheringstatechange', changed);
    });
  }
  const sdp = rtc.localDescription?.sdp;
  if (!sdp || !/\ba=candidate:.*\btyp host\b/m.test(sdp)) {
    throw new Error('این مرورگر مسیر محلی پیدا نکرد. اتصال به وای‌فای و اجازهٔ شبکهٔ محلی را بررسی کنید.');
  }
  return sdp;
}

function belowBuffer(channel: RTCDataChannel) {
  if (channel.readyState !== 'open') return Promise.reject(new Error('Link closed'));
  if (channel.bufferedAmount <= BUFFER_LIMIT) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      channel.removeEventListener('bufferedamountlow', resume);
      channel.removeEventListener('close', fail);
    };
    const resume = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('Link interrupted')); };
    const timeout = setTimeout(fail, 22_000);
    channel.addEventListener('bufferedamountlow', resume);
    channel.addEventListener('close', fail);
    if (channel.bufferedAmount <= channel.bufferedAmountLowThreshold) resume();
  });
}

export class LanMesh {
  readonly storage: MeshStorage;
  private links = new Map<string, Link>();
  private saving = new Set<string>();
  private bufferedInbound = 0;
  private stopped = false;
  private heartbeat: ReturnType<typeof setInterval>;
  private txCount = 0;
  private rxCount = 0;
  private activity?: MeshSnapshot['transfer'];
  private lastProgress = 0;

  constructor(
    private options: {
      identity: () => LocalIdentity | null;
      space: string;
      shouldForward: () => boolean;
      onItem: (item: MeshItem) => void | Promise<void>;
      onStatus: (value: MeshSnapshot) => void;
    }
  ) {
    this.storage = new MeshStorage(options.space);
    this.heartbeat = setInterval(() => {
      const now = Date.now();
      for (const link of this.links.values()) {
        if ((link.state !== 'connected' && link.expiresAt < now) || (link.incoming && link.incoming.started + 180_000 < now)) {
          this.disconnect(link.id);
        } else if (link.state === 'connected') {
          for (const [id, requestedAt] of link.requested) if (requestedAt + 60_000 < now) link.requested.delete(id);
          this.inventory(link).catch(() => {});
        }
      }
    }, 15_000);
  }

  private emit() {
    if (this.stopped) return;
    this.options.onStatus({
      peers: [...this.links.values()].flatMap((link) => link.card ? [{ id: link.id, card: link.card, state: link.state }] : []),
      pending: [...this.links.values()].filter((link) => link.state !== 'connected' && link.state !== 'disconnected').length,
      received: this.rxCount,
      sent: this.txCount,
      transfer: this.activity,
    });
  }

  private progress(direction: 'out' | 'in', bytes: number, total: number) {
    if (Date.now() - this.lastProgress < 100 && bytes < total) return;
    this.lastProgress = Date.now();
    this.activity = { direction, bytes, total };
    this.emit();
  }

  private link(id: string, expiresAt: number) {
    if (!this.options.identity()) throw new Error('ابتدا وارد پاسارگاد شوید.');
    if (typeof RTCPeerConnection === 'undefined') throw new Error('این مرورگر از اتصال مستقیم محلی پشتیبانی نمی‌کند.');
    if (this.links.size >= MAX_PEERS) throw new Error('حداکثر ۸ اتصال هم‌زمان ممکن است.');
    const rtc = new RTCPeerConnection({ iceServers: [] });
    const link: Link = { id, rtc, expiresAt, state: 'pairing', queue: new Set(), requested: new Map(), sending: false };
    this.links.set(id, link);
    rtc.onconnectionstatechange = () => {
      if (rtc.connectionState === 'failed' || rtc.connectionState === 'closed') this.disconnect(id);
      else if (rtc.connectionState === 'disconnected') { link.state = 'disconnected'; link.expiresAt = Date.now() + 30_000; this.emit(); }
      else if (rtc.connectionState === 'connected' && link.channel?.readyState === 'open') {
        link.state = 'connected'; this.emit(); this.inventory(link).catch(() => {});
      }
    };
    this.emit();
    return link;
  }

  private encode(type: CandidateCode['type'], link: Link, sdp: string) {
    const identity = this.options.identity();
    if (!identity) throw new Error('هویت در دسترس نیست.');
    const card = encodeContactCard({ ...identityToCard(identity), avatarUrl: undefined });
    const value = { type, id: link.id, expiresAt: link.expiresAt, card, sdp };
    const sig = bytesToBase64Url(ed25519.sign(pairingInput(value), base64UrlToBytes(identity.ed25519Private)));
    return `PGM1.${bytesToBase64Url(deflateSync(utf8ToBytes(JSON.stringify({ ...value, sig }))))}`;
  }

  async offer() {
    const link = this.link(bytesToHex(randomBytes(12)), Date.now() + CODE_TTL);
    try {
      this.attach(link, link.rtc.createDataChannel(LABEL, { ordered: true }));
      await link.rtc.setLocalDescription(await link.rtc.createOffer());
      return this.encode('offer', link, await gather(link.rtc));
    } catch (error) {
      this.disconnect(link.id);
      throw error;
    }
  }

  async applyCode(raw: string): Promise<{ type: 'answer'; token: string } | { type: 'connecting' }> {
    const { code, card } = readMeshCode(raw);
    if (card.ed25519Public === this.options.identity()?.ed25519Public) throw new Error('برای اتصال، هویت دیگری لازم است.');
    if (code.type === 'answer') {
      const link = this.links.get(code.id);
      if (!link || link.rtc.signalingState !== 'have-local-offer') throw new Error('این پاسخ با دعوت فعال این دستگاه مطابقت ندارد.');
      link.card = card;
      link.state = 'connecting';
      this.emit();
      await link.rtc.setRemoteDescription({ type: 'answer', sdp: code.sdp });
      return { type: 'connecting' };
    }
    if (this.links.has(code.id)) throw new Error('این دعوت قبلاً ثبت شده است.');
    const link = this.link(code.id, code.expiresAt);
    link.card = card;
    link.state = 'connecting';
    try {
      link.rtc.ondatachannel = ({ channel }) => {
        if (channel.label === LABEL && !link.channel) this.attach(link, channel);
        else channel.close();
      };
      await link.rtc.setRemoteDescription({ type: 'offer', sdp: code.sdp });
      await link.rtc.setLocalDescription(await link.rtc.createAnswer());
      return { type: 'answer', token: this.encode('answer', link, await gather(link.rtc)) };
    } catch (error) {
      this.disconnect(link.id);
      throw error;
    }
  }

  private attach(link: Link, channel: RTCDataChannel) {
    link.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 192 * 1024;
    channel.onopen = () => {
      link.state = 'connected';
      this.emit();
      this.inventory(link).catch(() => {});
    };
    channel.onclose = () => this.disconnect(link.id);
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string' && data.length <= 20_000) {
        try { this.handleControl(link, JSON.parse(data)); } catch { /* Ignore malformed control data. */ }
      } else if (data instanceof ArrayBuffer && link.incoming) {
        const inbound = link.incoming;
        if (data.byteLength > FRAGMENT || inbound.received + data.byteLength > inbound.meta.bytes) {
          this.disconnect(link.id);
          return;
        }
        inbound.hash.update(new Uint8Array(data));
        inbound.chunks.push(data);
        inbound.received += data.byteLength;
        this.progress('in', inbound.received, inbound.meta.bytes);
      }
    };
  }

  private control(link: Link, value: object) {
    if (link.channel?.readyState === 'open') {
      try { link.channel.send(JSON.stringify(value)); } catch { /* A closing link will retry from its next inventory. */ }
    }
  }

  private async inventory(link: Link) {
    if (link.channel?.readyState !== 'open') return;
    const rows = await this.storage.list();
    const eligible = rows.filter((row) => !row.private && (!row.received || this.options.shouldForward()) && validMeshMeta(row))
      .sort((a, b) => Number(a.kind === 'asset') - Number(b.kind === 'asset') || b.expiresAt - a.expiresAt);
    for (let i = 0; i < eligible.length; i += 64) {
      this.control(link, { op: 'offer', items: eligible.slice(i, i + 64).map(({ id, kind, bytes, expiresAt }) => ({ id, kind, bytes, expiresAt })) });
    }
  }

  private async want(link: Link, items: unknown[]) {
    const rows = new Set((await this.storage.list()).filter((row) => row.expiresAt > Date.now() || row.keep).map((row) => row.id));
    const ids: string[] = [];
    for (const item of items.slice(0, 64)) {
      if (!validMeshMeta(item) || rows.has(item.id) || this.saving.has(item.id) || link.requested.has(item.id)) continue;
      ids.push(item.id);
      link.requested.set(item.id, Date.now());
    }
    if (ids.length) this.control(link, { op: 'want', ids });
  }

  private handleControl(link: Link, value: { op?: string; items?: unknown[]; ids?: unknown[]; item?: unknown; id?: string }) {
    if (!value || typeof value !== 'object') return;
    if (value.op === 'offer' && Array.isArray(value.items)) {
      this.want(link, value.items).catch(() => {});
    } else if (value.op === 'want' && Array.isArray(value.ids)) {
      for (const id of value.ids.slice(0, 64)) {
        if (link.queue.size < 512 && typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) && id !== link.activeSend) link.queue.add(id);
      }
      this.flush(link).catch(() => {});
    } else if (value.op === 'start' && validMeshMeta(value.item) && link.requested.has(value.item.id)) {
      if (link.incoming || this.bufferedInbound + value.item.bytes > 144 * MIB) { this.disconnect(link.id); return; }
      this.bufferedInbound += value.item.bytes;
      link.incoming = { meta: value.item, received: 0, chunks: [], hash: sha256.create(), started: Date.now() };
    } else if (value.op === 'end' && link.incoming && value.id === link.incoming.meta.id) {
      const incoming = link.incoming;
      link.incoming = undefined;
      this.bufferedInbound -= incoming.meta.bytes;
      link.requested.delete(incoming.meta.id);
      if (incoming.received !== incoming.meta.bytes || bytesToHex(incoming.hash.digest()) !== incoming.meta.id) return;
      if (this.saving.has(incoming.meta.id)) return;
      this.saving.add(incoming.meta.id);
      const item: MeshItem = { ...incoming.meta, body: new Blob(incoming.chunks), received: true };
      this.storeReceived(item, link.id).catch(() => {}).finally(() => this.saving.delete(item.id));
    }
  }

  private async storeReceived(item: MeshItem, peerId: string) {
    if (this.stopped || await this.storage.get(item.id)) return;
    await this.storage.put(item);
    if (this.stopped) return;
    this.rxCount += 1;
    this.activity = undefined;
    this.emit();
    if (this.options.shouldForward()) this.announce(item, peerId);
    await this.options.onItem(item);
  }

  private async flush(link: Link) {
    const channel = link.channel;
    if (!channel || link.sending) return;
    link.sending = true;
    try {
      while (!this.stopped && channel.readyState === 'open' && link.queue.size > 0) {
        const id = link.queue.values().next().value!;
        link.queue.delete(id);
        link.activeSend = id;
        const item = await this.storage.get(id);
        if (!item || item.private || (item.received && !this.options.shouldForward()) || !validMeshMeta(item)) continue;
        await belowBuffer(channel);
        const { kind, bytes, expiresAt } = item;
        this.control(link, { op: 'start', item: { id, kind, bytes, expiresAt } });
        for (let offset = 0; offset < bytes; offset += FRAGMENT) {
          await belowBuffer(channel);
          const frame = await item.body.slice(offset, offset + FRAGMENT).arrayBuffer();
          if (channel.readyState !== 'open') throw new Error('Link closed');
          channel.send(frame);
          this.progress('out', Math.min(offset + frame.byteLength, bytes), bytes);
        }
        this.control(link, { op: 'end', id });
        this.txCount += 1;
        this.activity = undefined;
        this.emit();
      }
    } catch {
      this.disconnect(link.id);
    } finally {
      link.sending = false;
      link.activeSend = undefined;
    }
  }

  private announce(item: MeshItem, except?: string) {
    const { id, kind, bytes, expiresAt } = item;
    for (const link of this.links.values()) {
      if (link.id !== except) this.control(link, { op: 'offer', items: [{ id, kind, bytes, expiresAt }] });
    }
  }

  async publish(item: MeshItem) {
    if (this.stopped || !validMeshMeta(item)) throw new Error('جزئیات بستهٔ محلی معتبر نیست.');
    await this.storage.put(item);
    if (!this.stopped && !item.private) this.announce(item);
  }

  async replay(kinds: MeshKind[] = ['envelope', 'receipt', 'social']) {
    const rows = await this.storage.list();
    for (const row of rows) {
      if (this.stopped) break;
      if (!kinds.includes(row.kind)) continue;
      const item = await this.storage.get(row.id);
      if (item) await this.options.onItem(item);
    }
  }

  disconnect(id: string) {
    const link = this.links.get(id);
    if (!link) return;
    this.links.delete(id);
    if (link.incoming) this.bufferedInbound -= link.incoming.meta.bytes;
    link.rtc.close();
    this.activity = undefined;
    this.emit();
  }

  close() {
    this.stopped = true;
    clearInterval(this.heartbeat);
    for (const id of this.links.keys()) this.disconnect(id);
  }
}

export function signMeshReceipt(identity: LocalIdentity, envelopeId: string, recipientMailbox: string) {
  const message = `pasargad-receipt:${envelopeId}:${recipientMailbox}`;
  const sig = ed25519.sign(utf8ToBytes(message), base64UrlToBytes(identity.ed25519Private));
  return { envelopeId, to: recipientMailbox, sig: bytesToBase64Url(sig) };
}

export function verifyMeshReceipt(receipt: ReturnType<typeof signMeshReceipt>, senderPublicKey: string) {
  try {
    return /^[a-f0-9]{24}$/.test(receipt.envelopeId) && /^[a-f0-9]{24}$/.test(receipt.to) && ed25519.verify(
      base64UrlToBytes(receipt.sig), utf8ToBytes(`pasargad-receipt:${receipt.envelopeId}:${receipt.to}`), base64UrlToBytes(senderPublicKey)
    );
  } catch { return false; }
}