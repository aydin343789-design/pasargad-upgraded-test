/**
 * Client for the optional Cloudflare Worker relay (cloudflare/ folder).
 *
 * The worker is a small, content-blind helper that gives Pasargad:
 *  1. Offline mailboxes — sealed (end-to-end encrypted) direct messages wait
 *     for peers who were offline and are delivered the moment they return.
 *  2. Web Push — a generic "new message" notification even when the app is
 *     closed (Chrome/Edge on Android/desktop, Safari 16.4+ when installed to
 *     the home screen). The worker never receives message text.
 *  3. A reel media cache for کوروش so viewers do not depend on the author
 *     being online. Media is already encrypted with a per-reel key, the worker
 *     only stores opaque bytes.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  utf8ToBytes,
} from './encoding';
import { encryptedAssetSize, CYRUS_MEDIA_PIECE } from './cyrusNet';
import { readCyrusRecord, type CyrusRecord } from './cyrus';
import type { MeshItem } from './meshStorage';
import type { AppSettings, LargeMediaReference, LocalIdentity } from './types';

const AUTH_LABEL = 'pasargad-cloud-auth-v1:';
/** Production relay deployed by the app owner (Cloudflare account aydin34378). */
export const DEFAULT_CLOUD_URL = String(
  import.meta.env.VITE_CLOUD_URL || 'https://pasargad-relay.aydin34378.workers.dev',
).trim();
/** Web Push application server key that matches the worker's VAPID secret. */
export const DEFAULT_VAPID_PUBLIC = String(
  import.meta.env.VITE_VAPID_PUBLIC ||
    'BN2tbFoDYRQjMmN1kH3Ot7MOoiCg1whYwQ5xHU-10dVjqOXFc54w_j5Xnq5IEs0UlYDAn2grn827Odc6np4Tii0',
).trim();
const MAX_UPLOAD = 64 * 1024 * 1024;

export function normalizeCloudUrl(url: string | undefined | null) {
  const value = (url || '').trim().replace(/\/+$/, '');
  if (!value) return '';
  return /^https:\/\/[a-z0-9.-]+(:\d+)?(\/.*)?$/i.test(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(value) ? value : '';
}

export function resolveCloud(settings: Pick<AppSettings, 'cloudUrl' | 'vapidKey'>) {
  return {
    url: normalizeCloudUrl(settings.cloudUrl || DEFAULT_CLOUD_URL),
    vapid: (settings.vapidKey || DEFAULT_VAPID_PUBLIC).trim(),
  };
}

/** Public, contact-derivable mailbox id (only people who have your card know it). */
export function inboxIdFor(ed25519Public: string) {
  return bytesToBase64Url(sha256(utf8ToBytes(`pasargad-inbox-v1:${ed25519Public}`))).slice(0, 32);
}

function auth(identity: LocalIdentity) {
  const ts = Date.now();
  const sig = bytesToBase64Url(ed25519.sign(utf8ToBytes(`${AUTH_LABEL}${ts}`), base64UrlToBytes(identity.ed25519Private)));
  return { pub: identity.ed25519Public, ts, sig };
}

async function call(url: string, path: string, body: unknown, timeoutMs = 8000, method = 'POST'): Promise<Response | null> {
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
    });
    return res;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function cloudHealth(url: string) {
  const res = await call(normalizeCloudUrl(url), '/api/v1/health', null, 6000, 'GET');
  if (!res || !res.ok) return null;
  try { return await res.json() as { ok: boolean; push: boolean; version: string }; } catch { return null; }
}

/** Queue a sealed DM for an offline peer. The wire is opaque ciphertext. */
export async function cloudStoreEnvelope(url: string, recipientEdPub: string, envelopeId: string, wire: string) {
  const res = await call(url, '/api/v1/inbox/store', { box: inboxIdFor(recipientEdPub), id: envelopeId, wire }, 10_000);
  return Boolean(res?.ok);
}

export async function cloudDrainInbox(url: string, identity: LocalIdentity): Promise<Array<{ id: string; wire: string }>> {
  const res = await call(url, '/api/v1/inbox/drain', auth(identity), 12_000);
  if (!res?.ok) return [];
  try {
    const data = await res.json() as { messages?: Array<{ id?: string; wire?: string }> };
    return (data.messages || []).filter((m): m is { id: string; wire: string } =>
      typeof m.id === 'string' && typeof m.wire === 'string' && m.wire.startsWith('GEREH1:'));
  } catch { return []; }
}

/** Ask the worker to send a content-free push to a peer with an active subscription. */
export async function cloudNotifyPush(url: string, sender: LocalIdentity, recipientEdPub: string) {
  const res = await call(url, '/api/v1/push/notify', { ...auth(sender), box: inboxIdFor(recipientEdPub) }, 6000);
  if (!res?.ok) return false;
  try { return Boolean((await res.json() as { delivered?: boolean }).delivered); } catch { return false; }
}

export function pushSupported() {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window
    && 'Notification' in window;
}

export interface PushResult { ok: boolean; message: string; endpoint?: string }

export async function enableWebPush(url: string, vapid: string, identity: LocalIdentity): Promise<PushResult> {
  if (!pushSupported()) {
    return { ok: false, message: 'این مرورگر/برنامه از اعلان‌های پس‌زمینهٔ وب پشتیبانی نمی‌کند. در اندروید کروم یا نسخهٔ نصب‌شده روی صفحهٔ اصلی iOS کار می‌کند.' };
  }
  if (!url || !vapid) return { ok: false, message: 'ابتدا نشانی رله ابری و کلید عمومی VAPID را در تنظیمات وارد کنید.' };
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') return { ok: false, message: 'اجازهٔ نمایش اعلان داده نشد.' };
  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToBytes(vapid) as BufferSource,
      });
    }
    const res = await call(url, '/api/v1/push/subscribe', { ...auth(identity), subscription: subscription.toJSON() });
    if (!res?.ok) return { ok: false, message: 'ثبت در رله ابری انجام نشد. نشانی را بررسی کنید.' };
    return { ok: true, message: 'اعلان پس‌زمینه فعال شد. پیام‌های جدید حتی وقتی برنامه بسته است اعلان می‌گیرند.', endpoint: subscription.endpoint };
  } catch (error) {
    return { ok: false, message: `فعال‌سازی اعلان پس‌زمینه ممکن نشد: ${(error as Error)?.message || 'خطای نامشخص'}` };
  }
}

export async function disableWebPush(url: string, identity: LocalIdentity) {
  if (!pushSupported()) return;
  const registration = await navigator.serviceWorker.ready.catch(() => null);
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await call(url, '/api/v1/push/unsubscribe', { ...auth(identity), endpoint: subscription.endpoint }).catch(() => {});
  await subscription.unsubscribe().catch(() => {});
}

/** Upload an encrypted reel to the worker cache (chunked, ~1 MiB rows). */
export async function cloudUploadAsset(url: string, identity: LocalIdentity, ref: LargeMediaReference,
  item: MeshItem, mime: string, onProgress?: (n: number) => void, signal?: AbortSignal) {
  const total = Math.ceil(item.bytes / CYRUS_MEDIA_PIECE);
  if (!url || item.bytes > MAX_UPLOAD) return false;
  const init = await call(url, '/api/v1/blob/init', { ...auth(identity), id: ref.id, size: item.bytes, total, mime }, 8000);
  if (!init?.ok) return false;
  let done = 0;
  const upload = async (index: number) => {
    if (signal?.aborted) return false;
    const start = index * CYRUS_MEDIA_PIECE;
    const bytes = await item.body.slice(start, Math.min(item.bytes, start + CYRUS_MEDIA_PIECE)).arrayBuffer();
    const params = new URLSearchParams(auth(identity) as unknown as Record<string, string>);
    const res = await fetch(`${url}/api/v1/blob/${ref.id}/${index}?${params}`, { method: 'PUT', body: bytes,
      signal, credentials: 'omit' }).catch(() => null);
    done += 1;
    onProgress?.(done / total);
    return Boolean(res?.ok);
  };
  for (let i = 0; i < total; i += 3) {
    const batch = await Promise.all([upload(i), upload(i + 1), upload(i + 2)].slice(0, Math.min(3, total - i)));
    if (batch.includes(false)) return false;
  }
  return true;
}


/** Publish the signed reel wire into the public D1 index after its blob is cached. */
export async function cloudPublishReel(url: string, identity: LocalIdentity, record: CyrusRecord, item: MeshItem) {
  if (record.event.type !== 'post' || record.event.format !== 'reel') return false;
  const wire = await item.body.text().catch(() => '');
  const res = await call(url, '/api/v1/reels', {
    ...auth(identity), id: record.event.id, blobId: record.event.asset.id,
    mime: record.event.mime, caption: record.event.caption, wire,
  }, 10_000);
  return Boolean(res?.ok);
}

/** Store a signed channel packet for subscribers who were offline or missed MQTT. */
export async function cloudPublishChannelMessage(url: string, identity: LocalIdentity, channelId: string, envelopeId: string, wire: string) {
  if (!url || !channelId || !envelopeId || !wire.startsWith('GEREH1:')) return false;
  const safe = encodeURIComponent(channelId);
  const res = await call(url, `/api/v1/channel/${safe}/messages`, { ...auth(identity), id: envelopeId, wire }, 10_000);
  return Boolean(res?.ok);
}

/** Load signed channel packets; the app verifies channel signatures before display. */
export async function cloudListChannelMessages(url: string, channelId: string, limit = 100): Promise<Array<{ id: string; wire: string }>> {
  if (!url || !channelId) return [];
  const res = await call(url, `/api/v1/channel/${encodeURIComponent(channelId)}/messages?limit=${Math.min(100, Math.max(1, limit))}`, null, 10_000, 'GET');
  if (!res?.ok) return [];
  try {
    const data = await res.json() as { messages?: Array<{ env_id?: string; wire?: string }> };
    return (data.messages || []).filter((item): item is { env_id: string; wire: string } =>
      typeof item.env_id === 'string' && typeof item.wire === 'string' && item.wire.startsWith('GEREH1:'))
      .map((item) => ({ id: item.env_id, wire: item.wire }));
  } catch { return []; }
}

/** Load and cryptographically validate public reel records from the D1 index. */
export async function cloudListReels(url: string, limit = 30): Promise<CyrusRecord[]> {
  const res = await call(url, `/api/v1/reels?limit=${Math.min(50, Math.max(1, limit))}`, null, 10_000, 'GET');
  if (!res?.ok) return [];
  try {
    const data = await res.json() as { reels?: Array<{ id?: string; wire?: string }> };
    const records = await Promise.all((data.reels || []).map(async (row) => {
      if (!row.wire || !row.id) return null;
      return readCyrusRecord({ id: row.id, kind: 'social', bytes: row.wire.length,
        expiresAt: Date.now() + CYRUS_MEDIA_PIECE, body: new Blob([row.wire], { type: 'application/json' }) });
    }));
    return records.filter((record): record is CyrusRecord => Boolean(record));
  } catch { return []; }
}

/** Download a cached reel from the worker. Returns null when it is not cached. */
export async function cloudFetchAsset(url: string, ref: LargeMediaReference, onProgress: (n: number) => void,
  signal?: AbortSignal): Promise<Blob | null> {
  if (!url) return null;
  const metaRes = await call(url, `/api/v1/blob/${ref.id}/meta`, null, 6000, 'GET');
  if (!metaRes?.ok) return null;
  let meta: { size?: number; total?: number };
  try { meta = await metaRes.json() as { size?: number; total?: number }; } catch { return null; }
  if (meta.size !== encryptedAssetSize(ref) || !Number.isSafeInteger(meta.total)) return null;
  const total = meta.total!;
  const parts: Array<ArrayBuffer | null> = new Array(total).fill(null);
  let done = 0;
  const fetchPart = async (index: number) => {
    if (signal?.aborted) return true;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal?.aborted) return true;
      const res = await fetch(`${url}/api/v1/blob/${ref.id}/${index}`, { signal, credentials: 'omit' }).catch(() => null);
      if (res?.ok) {
        const bytes = await res.arrayBuffer().catch(() => null);
        if (bytes) {
          parts[index] = bytes;
          done += 1;
          onProgress(done / total);
          return true;
        }
      }
      if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 350 * (attempt + 1)));
    }
    return false;
  };
  for (let i = 0; i < total; i += 3) {
    const results = await Promise.all([fetchPart(i), fetchPart(i + 1), fetchPart(i + 2)].slice(0, Math.min(3, total - i)));
    if (results.includes(false)) return null;
  }
  if (parts.some((part) => !part)) return null;
  return new Blob(parts as ArrayBuffer[], { type: 'application/octet-stream' });
}

export function cloudFetcher(url: string) {
  if (!url) return undefined;
  return (ref: LargeMediaReference, onProgress: (n: number) => void, signal?: AbortSignal) =>
    cloudFetchAsset(url, ref, onProgress, signal);
}

export function shortInboxId(id: string) {
  return bytesToHex(base64UrlToBytes(id), 3);
}
