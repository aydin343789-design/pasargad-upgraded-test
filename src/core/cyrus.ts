import { ed25519 } from '@noble/curves/ed25519.js';
import { base64UrlToBytes, bytesToBase64Url, utf8ToBytes } from './encoding';
import { validAssetRef } from './largeMedia';
import { makeMeshItem, type MeshItem } from './meshStorage';
import type { GerehAppState, LargeMediaReference, LocalIdentity } from './types';

export type CyrusSettings = NonNullable<GerehAppState['cyrus']>;
export type CyrusProfile = NonNullable<CyrusSettings['profile']>;

export const EMPTY_CYRUS: CyrusSettings = { liked: [], saved: [], following: [] };
export const STORY_LIFETIME = 24 * 60 * 60 * 1000;
export const CYRUS_LIFETIME = 30 * STORY_LIFETIME;
export const CYRUS_AVATAR_LIMIT = 22_000;
export const CYRUS_COMMENT_LIMIT = 500;
export const CYRUS_SAMPLE_AUTHOR = 'pasargad-collection';
const samples = new Set(['sample-takht', 'sample-damavand', 'sample-garden']);
const validId = /^[a-f0-9]{24}$/;
const validPublicKey = /^[A-Za-z0-9_-]{43}$/;

export interface CyrusTarget {
  author: string;
  postId: string;
}

export interface CyrusPost {
  type: 'post';
  id: string;
  format: 'reel' | 'story';
  createdAt: number;
  expiresAt: number;
  profile: CyrusProfile;
  caption: string;
  mime: string;
  duration: number;
  cover: string;
  asset: LargeMediaReference;
}

export interface CyrusComment {
  type: 'comment';
  id: string;
  target: CyrusTarget;
  createdAt: number;
  profile: CyrusProfile;
  text: string;
}

export type CyrusEvent = CyrusPost
  | { type: 'remove'; id: string; createdAt: number }
  | { type: 'profile'; profile: CyrusProfile; createdAt: number }
  | { type: 'like'; target: CyrusTarget; active: boolean; createdAt: number }
  | CyrusComment
  | { type: 'remove-comment'; target: CyrusTarget; id: string; createdAt: number };

export interface CyrusRecord {
  issuer: string;
  event: CyrusEvent;
  meshId: string;
}

export function isCyrusAvatar(value: unknown): value is string {
  return typeof value === 'string' && value.length <= CYRUS_AVATAR_LIMIT
    && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value);
}

function isProfile(value: unknown): value is CyrusProfile {
  const p = value as Partial<CyrusProfile> | null;
  return Boolean(p && typeof p.name === 'string' && p.name.trim().length && p.name.length <= 54
    && typeof p.bio === 'string' && p.bio.length <= 240 && typeof p.username === 'string'
    && /^[a-z0-9._]{3,28}$/.test(p.username) && (p.avatar === undefined || isCyrusAvatar(p.avatar)));
}

export function validCyrusMime(mime: string) {
  return /^video\/(?:mp4|webm|quicktime|ogg)$/.test(mime) || /^image\/(?:jpeg|png|webp|gif)$/.test(mime);
}

function validEvent(e: CyrusEvent) {
  if (!e || !Number.isSafeInteger(e.createdAt) || e.createdAt > Date.now() + 60_000 || e.createdAt < 0) return false;
  if (e.type === 'profile') return isProfile(e.profile);
  if (e.type === 'like') return typeof e.active === 'boolean' && isTarget(e.target);
  if (typeof e.id !== 'string' || !validId.test(e.id)) return false;
  if (e.type === 'remove') return true;
  if (e.type === 'remove-comment') return isTarget(e.target);
  if (e.type === 'comment') return isTarget(e.target) && isProfile(e.profile) && typeof e.text === 'string'
    && e.text.length <= CYRUS_COMMENT_LIMIT && e.text.trim().length > 0;
  if (e.type !== 'post' || (e.format !== 'reel' && e.format !== 'story') || !isProfile(e.profile)
    || typeof e.caption !== 'string' || e.caption.length > 480 || typeof e.mime !== 'string' || !validCyrusMime(e.mime)
    || typeof e.cover !== 'string' || e.cover.length > 39_000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(e.cover)
    || !validAssetRef(e.asset)) return false;
  if (e.expiresAt !== e.createdAt + (e.format === 'reel' ? CYRUS_LIFETIME : STORY_LIFETIME)) return false;
  const video = e.mime.startsWith('video/');
  if (!video) return e.format === 'story' && e.duration === 6;
  return Number.isFinite(e.duration) && e.duration >= (e.format === 'reel' ? 3 : 1)
    && e.duration <= (e.format === 'reel' ? 180 : 60);
}

function isTarget(target: CyrusTarget | undefined) {
  return Boolean(target && typeof target.author === 'string' && typeof target.postId === 'string'
    && (target.author === CYRUS_SAMPLE_AUTHOR ? samples.has(target.postId) : validPublicKey.test(target.author) && validId.test(target.postId)));
}

export function cyrusPostKey({ author, postId }: CyrusTarget) {
  return `${author}:${postId}`;
}

export function readCyrusEngagement(records: CyrusRecord[]) {
  const likes = new Map<string, Map<string, boolean>>();
  const comments = new Map<string, (CyrusComment & { issuer: string })[]>();
  const deleted = new Set<string>();
  const commentKeys = new Set<string>();
  const sorted = [...records].sort((a, b) => b.event.createdAt - a.event.createdAt || b.meshId.localeCompare(a.meshId));
  for (const { event, issuer } of sorted) {
    if (event.type === 'remove-comment') deleted.add(`${cyrusPostKey(event.target)}:${issuer}:${event.id}`);
  }
  for (const { event, issuer } of sorted) {
    if (event.type === 'like') {
      const key = cyrusPostKey(event.target);
      const reactions = likes.get(key) || new Map<string, boolean>();
      if (!reactions.has(issuer)) reactions.set(issuer, event.active);
      likes.set(key, reactions);
    } else if (event.type === 'comment') {
      const key = cyrusPostKey(event.target);
      const commentKey = `${key}:${issuer}:${event.id}`;
      if (deleted.has(commentKey) || commentKeys.has(commentKey)) continue;
      commentKeys.add(commentKey);
      const list = comments.get(key) || [];
      list.push({ ...event, issuer });
      comments.set(key, list);
    }
  }
  return { likes, comments };
}

export async function signCyrusEvent(identity: LocalIdentity, event: CyrusEvent): Promise<MeshItem> {
  if (!validEvent(event)) throw new Error('اطلاعات انتشار معتبر نیست.');
  const data = JSON.stringify({ issuer: identity.ed25519Public, event });
  const sig = bytesToBase64Url(ed25519.sign(utf8ToBytes(`pasargad-cyrus-v1:${data}`), base64UrlToBytes(identity.ed25519Private)));
  const item = await makeMeshItem('social', new Blob([JSON.stringify({ data, sig })], { type: 'application/json' }),
    event.type === 'post' ? event.expiresAt : event.createdAt + CYRUS_LIFETIME);
  return { ...item, keep: event.type === 'profile' || event.type === 'remove' || (event.type === 'post' && event.format === 'reel') };
}

export async function readCyrusRecord(item: MeshItem): Promise<CyrusRecord | null> {
  if (item.kind !== 'social' || item.bytes > 128 * 1024) return null;
  try {
    const { data, sig } = JSON.parse(await item.body.text()) as { data: string; sig: string };
    if (typeof data !== 'string' || typeof sig !== 'string') return null;
    const parsed = JSON.parse(data) as Pick<CyrusRecord, 'issuer' | 'event'>;
    if (!validPublicKey.test(parsed.issuer) || !validEvent(parsed.event) || !ed25519.verify(
      base64UrlToBytes(sig), utf8ToBytes(`pasargad-cyrus-v1:${data}`), base64UrlToBytes(parsed.issuer)
    )) return null;
    return { ...parsed, meshId: item.id };
  } catch { return null; }
}
