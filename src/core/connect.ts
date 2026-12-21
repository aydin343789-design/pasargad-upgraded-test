import { ed25519 } from '@noble/curves/ed25519.js';
import { base64UrlToBytes, bytesToBase64Url, utf8ToBytes } from './encoding';
import type { LocalIdentity } from './types';

export interface ConnectChannel {
  id: string;
  username: string;
  title: string;
  description?: string;
  status: 'active' | 'paused' | 'error';
  lastSyncAt?: number;
  lastError?: string;
  postCount: number;
  /** Primary avatar URL (relay-cached on v1.2+, or direct t.me userpic on legacy workers). */
  avatarUrl?: string;
  /** Secondary fallback avatar URL tried automatically if primary fails to load. */
  fallbackAvatarUrl?: string;
  /** Public subscriber count reported by the source page. */
  subscribers?: number;
  /** Active LML-VPN / relay route used for the last successful sync (e.g. google-fronted). */
  route?: string;
}

export type ConnectMediaKind = 'photo' | 'video' | 'roundvideo' | 'voice' | 'audio' | 'file' | 'sticker';

export interface ConnectMedia {
  kind: ConnectMediaKind;
  url?: string;
  /** Direct CDN fallback URL (when `url` is a worker proxy URL). */
  fallbackUrl?: string;
  /** Video / round-video thumbnail poster URL. */
  poster?: string;
  /** Human-readable duration label, e.g. "01:24". */
  duration?: string;
  /** Original Telegram post URL; opens in browser when file bytes require MTProto. */
  link?: string;
  name?: string;
  mime?: string;
  size?: number;
}

export interface ConnectPost {
  id: string;
  channelId: string;
  externalId: string;
  text: string;
  caption?: string;
  publishedAt: number;
  media: ConnectMedia[];
  views?: string;
  forwardedFrom?: string;
  replyTo?: { author?: string; text?: string; url?: string };
  link?: string;
}

export interface ConnectStatus { enabled: boolean; source: string; message?: string }
export interface ConnectRouteProbe { id: string; ok: boolean; latencyMs: number; error?: string }
export interface ConnectDiscoveredLink { raw: string; source: string; publishedAt: number }
export type ConnectPostsByChannel = Record<string, ConnectPost[]>;
export interface ConnectSnapshot {
  status: ConnectStatus;
  channels: ConnectChannel[];
  posts: ConnectPostsByChannel;
  workerVersion?: string;
  workerOutdated?: boolean;
}

function auth(identity: LocalIdentity) {
  const ts = Date.now();
  const sig = bytesToBase64Url(ed25519.sign(utf8ToBytes(`pasargad-cloud-auth-v1:${ts}`), base64UrlToBytes(identity.ed25519Private)));
  return { pub: identity.ed25519Public, ts, sig };
}
function base(url: string) { return url.replace(/\/+$/, ''); }
async function request<T>(url: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${base(url)}${path}`, { ...init, credentials: 'omit', headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(data?.message || data?.error || `HTTP ${response.status}`));
  return data as T;
}

export const avatarRelayUrl = (url: string, username: string) => `${base(url)}/api/v1/connect/avatar/${encodeURIComponent(username)}`;
export const directTelegramAvatarUrl = (username: string) => `https://t.me/i/userpic/320/${encodeURIComponent(username)}.jpg`;
export const mediaProxyUrl = (url: string, target: string) => `${base(url)}/api/v1/connect/media?url=${encodeURIComponent(target)}`;

const workerVersionCache = new Map<string, { version: string; at: number }>();

/** Detect live worker capabilities so older deployed workers (1.1.0-connect) keep showing avatars cleanly. */
export async function detectConnectWorkerVersion(url: string): Promise<string> {
  const key = base(url);
  const hit = workerVersionCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.version;
  try {
    const res = await fetch(`${key}/api/v1/health`, { credentials: 'omit', signal: AbortSignal.timeout(4000) });
    const body = (await res.json().catch(() => ({}))) as { version?: string };
    const version = String(body.version || '');
    if (version) workerVersionCache.set(key, { version, at: Date.now() });
    return version;
  } catch {
    return '';
  }
}

export const workerSupportsAvatarProxy = (version: string) => /^1\.[2-9]\.|^[2-9]\./.test(version);
export const workerSupportsMediaProxy = (version: string) => /^1\.[3-9]\.|^[2-9]\./.test(version);

export function resolveChannelAvatars(url: string, channel: Pick<ConnectChannel, 'username' | 'avatarUrl'>, version: string) {
  const direct = directTelegramAvatarUrl(channel.username);
  const relay = avatarRelayUrl(url, channel.username);
  // If worker itself already returned a concrete https:// avatar (e.g. cdn*.telesco.pe), prefer it.
  if (channel.avatarUrl && /^https:\/\//i.test(channel.avatarUrl) && !channel.avatarUrl.includes('/connect/avatar/')) {
    return {
      avatarUrl: workerSupportsMediaProxy(version) ? mediaProxyUrl(url, channel.avatarUrl) : channel.avatarUrl,
      fallbackAvatarUrl: direct,
    };
  }
  if (workerSupportsAvatarProxy(version)) {
    return { avatarUrl: relay, fallbackAvatarUrl: direct };
  }
  // Live worker is still legacy 1.1.0-connect where /connect/avatar/ returns 404 -> use t.me directly first!
  return { avatarUrl: direct, fallbackAvatarUrl: relay };
}

export const connectStatus = (url: string) => request<{ ok: true; status: ConnectStatus }>(url, '/api/v1/connect/status');
export const connectListChannels = (url: string) => request<{ ok: true; channels: ConnectChannel[] }>(url, '/api/v1/connect/channels');
export const connectListPosts = (url: string, channelId: string, before?: number) => request<{ ok: true; posts: ConnectPost[]; nextBefore?: number; subscribers?: number; route?: string; avatarUrl?: string; title?: string }>(url, `/api/v1/connect/channels/${encodeURIComponent(channelId)}/posts${before ? `?before=${before}` : ''}`);
export const connectAddChannel = (url: string, identity: LocalIdentity, username: string) => request<{ ok: true; channel: ConnectChannel }>(url, '/api/v1/connect/channels', { method: 'POST', body: JSON.stringify({ ...auth(identity), username }) });
export const connectSyncChannel = (url: string, identity: LocalIdentity, channelId: string) => request<{ ok: true; imported: number; route?: string; title?: string; subscribers?: number; avatarUrl?: string; channel?: ConnectChannel }>(url, `/api/v1/connect/channels/${encodeURIComponent(channelId)}/sync`, { method: 'POST', body: JSON.stringify(auth(identity)) });
export const connectProbeRoutes = (url: string, username = 'telegram') => request<{ ok: true; channel: string; routes: ConnectRouteProbe[] }>(url, `/api/v1/connect/routes?username=${encodeURIComponent(username)}`);
export const connectFetchMirror = (url: string, username: string, route?: string) => request<{ ok: true; title: string; subscribers?: number; avatarUrl?: string; route?: string; posts: ConnectPost[] }>(url, `/api/v1/connect/mirror?username=${encodeURIComponent(username)}${route ? `&route=${encodeURIComponent(route)}` : ''}`);
export const connectFetchConfigs = (url: string, channel: string) => request<{ ok: true; channel: string; route?: string; links: ConnectDiscoveredLink[] }>(url, `/api/v1/connect/configs?channel=${encodeURIComponent(channel)}`);

/** Run the same ingest path used for the first import, then re-read the cached posts. */
export async function connectRefreshChannel(
  url: string,
  identity: LocalIdentity,
  channelId: string,
): Promise<{ posts: ConnectPost[]; subscribers?: number; route?: string; title?: string; avatarUrl?: string }> {
  const username = channelId.replace(/^tg_/i, '');
  const [version, synced, response, mirror] = await Promise.all([
    detectConnectWorkerVersion(url),
    connectSyncChannel(url, identity, channelId).catch(() => null),
    connectListPosts(url, channelId).catch(() => null),
    connectFetchMirror(url, username).catch(() => null),
  ]);
  if (!response && !mirror) throw new Error('دریافت کانال از تمام مسیرها ممکن نشد.');
  const exactPosts = mirror?.posts?.length ? mirror.posts : response?.posts || [];
  const posts = workerSupportsMediaProxy(version)
    ? exactPosts.map((post) => withProxiedMedia(url, post))
    : exactPosts;
  return {
    posts,
    subscribers: response?.subscribers ?? mirror?.subscribers ?? synced?.subscribers,
    route: response?.route ?? mirror?.route ?? synced?.route,
    title: response?.title ?? mirror?.title ?? synced?.title,
    avatarUrl: response?.avatarUrl ?? mirror?.avatarUrl ?? synced?.avatarUrl,
  };
}

function shouldProxyTelegramMedia(target: string): boolean {
  return /^https:\/\/(?:cdn\d*\.telesco\.pe|t\.me\/i\/userpic)\//i.test(target);
}

function withProxiedMedia(relayUrl: string, post: ConnectPost): ConnectPost {
  return {
    ...post,
    media: (post.media || []).map((item) => {
      const next = { ...item };
      if (next.url && shouldProxyTelegramMedia(next.url)) {
        next.fallbackUrl = next.url;
        next.url = mediaProxyUrl(relayUrl, next.url);
      }
      if (next.poster && shouldProxyTelegramMedia(next.poster)) {
        next.poster = mediaProxyUrl(relayUrl, next.poster);
      }
      return next;
    }),
  };
}

export async function connectListSnapshot(url: string): Promise<ConnectSnapshot> {
  const [version, statusResponse, channelResponse] = await Promise.all([
    detectConnectWorkerVersion(url),
    connectStatus(url),
    connectListChannels(url),
  ]);
  const useMediaProxy = workerSupportsMediaProxy(version);
  const entries = await Promise.all(channelResponse.channels.map(async (channel) => {
    const postResponse = await connectListPosts(url, channel.id);
    let exactPosts = postResponse.posts;
    if (!workerSupportsMediaProxy(version)) {
      const mirror = await connectFetchMirror(url, channel.username).catch(() => null);
      if (mirror?.posts?.length) exactPosts = mirror.posts;
    }
    return [channel, { ...postResponse, posts: exactPosts }] as const;
  }));
  const channels = entries.map(([channel, response]) => {
    const avatars = resolveChannelAvatars(url, {
      username: channel.username,
      avatarUrl: response.avatarUrl || channel.avatarUrl,
    }, version);
    const displayTitle = response.title && response.title !== `@${channel.username}`
      ? response.title
      : channel.title;
    return {
      ...channel,
      title: displayTitle,
      avatarUrl: avatars.avatarUrl,
      fallbackAvatarUrl: avatars.fallbackAvatarUrl,
      subscribers: response.subscribers ?? channel.subscribers,
      route: response.route ?? channel.route,
    };
  });
  return {
    status: statusResponse.status,
    channels,
    workerVersion: version || undefined,
    workerOutdated: Boolean(version && !workerSupportsMediaProxy(version)),
    posts: Object.fromEntries(entries.map(([channel, response]) => [
      channel.id,
      useMediaProxy ? response.posts.map((p) => withProxiedMedia(url, p)) : response.posts,
    ])),
  };
}

/** Turn the avatar URL (or its fallback) into a data URL so it persists offline and across restarts. */
export async function avatarToDataUrl(avatarUrl: string, fallbackUrl?: string): Promise<string | null> {
  for (const target of [avatarUrl, fallbackUrl]) {
    if (!target) continue;
    try {
      const response = await fetch(target, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000) });
      if (!response.ok) continue;
      const blob = await response.blob();
      if (!blob.type.startsWith('image/') || blob.size > 160_000) continue;
      const dataUrl = await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
      if (dataUrl) return dataUrl;
    } catch {
      // Try next avatar candidate
    }
  }
  return null;
}
