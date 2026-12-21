import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  bytesToUtf8,
  concatBytes,
  randomBytes,
  utf8ToBytes,
} from './encoding';

const SHORT_CACHE_KEY = 'gereh_short_links_v1';
// Unambiguous lowercase base32 alphabet (no 0/o/1/i/l) — easy to read & type
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

export const SHORT_TOPIC_PREFIX = 'gereh/v2/s/';
export const SHORT_QUERY_PREFIX = 'gereh/v2/q/';

function toShortBase(bytes: Uint8Array, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i % bytes.length] % ALPHABET.length];
  }
  return out;
}

/**
 * Deterministic 8-char code for public cards/channels (u... / c...),
 * or 10-char code for groups (g...) where the last 5 chars act as the
 * decryption secret so a blind relay cannot read the group sender key.
 */
export function makeShortCode(kind: 'u' | 'c' | 'g', seed: string): string {
  const digest = sha256(utf8ToBytes(`gereh-short-v1:${kind}:${seed}`));
  const len = kind === 'g' ? 9 : 7;
  return `${kind}${toShortBase(digest, len)}`;
}

export function normalizeShortCode(raw: string): string | null {
  const clean = raw.trim().replace(/^@+/, '').replace(/[\s\-_]/g, '').toLowerCase();
  if (/^[uc][23456789abcdefghjkmnpqrstuvwxyz]{7}$/.test(clean)) return clean;
  if (/^g[23456789abcdefghjkmnpqrstuvwxyz]{9}$/.test(clean)) return clean;
  return null;
}

/**
 * Blind topic tag published to the relay (only derived from the first 5 chars
 * for groups so the secret suffix never leaves the invite code).
 */
export function shortCodeTopicTag(code: string): string {
  const lookupPart = code.startsWith('g') ? code.slice(0, 5) : code;
  return bytesToHex(sha256(utf8ToBytes(`gereh-short-topic:${lookupPart}`)), 8);
}

/**
 * Wraps a compact payload for storage on the blind relay.
 * Group payloads are encrypted with SHA-256(fullCode).
 */
export function sealShortLinkPayload(code: string, compactPayload: string): string {
  if (!code.startsWith('g')) {
    return `GS1:${compactPayload}`;
  }
  const key = sha256(utf8ToBytes(`gereh-short-key:${code}`));
  const nonce = randomBytes(12);
  const ct = chacha20poly1305(key, nonce).encrypt(utf8ToBytes(compactPayload));
  return `GSE1:${bytesToBase64Url(concatBytes(nonce, ct))}`;
}

export function unsealShortLinkPayload(code: string, wire: string): string | null {
  try {
    if (wire.startsWith('GS1:')) {
      return wire.slice(4);
    }
    if (wire.startsWith('GSE1:')) {
      const buf = base64UrlToBytes(wire.slice(5));
      if (buf.length < 28) return null;
      const key = sha256(utf8ToBytes(`gereh-short-key:${code}`));
      const pt = chacha20poly1305(key, buf.subarray(0, 12)).decrypt(buf.subarray(12));
      return bytesToUtf8(pt);
    }
    return null;
  } catch {
    return null;
  }
}

export function saveShortLinkLocal(code: string, compactPayload: string): void {
  try {
    const raw = localStorage.getItem(SHORT_CACHE_KEY);
    const map: Record<string, string> = raw ? JSON.parse(raw) : {};
    map[code] = compactPayload;
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) delete map[k];
    }
    localStorage.setItem(SHORT_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota */
  }
}

export function readShortLinkLocal(code: string): string | null {
  try {
    const raw = localStorage.getItem(SHORT_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    return map[code] || null;
  } catch {
    return null;
  }
}

function baseAppUrl(): string {
  if (typeof window === 'undefined') return '';
  const { origin, pathname, protocol } = window.location;
  if (!origin || origin === 'null' || protocol === 'file:' || protocol === 'blob:' || protocol === 'about:') {
    return '';
  }
  return `${origin}${pathname}`;
}

/**
 * Primary, 100% self-contained compact invite link (~58-80 chars after `?u=`).
 * Contains the real cryptographic public key (or group key) directly in the URL,
 * so it ALWAYS works immediately — online or offline, across any browser/device/relay.
 * Uses only standard query param + base64url chars (A-Za-z0-9_-) so no messenger strips it.
 */
export function buildCompactWebLink(compactPayload: string): string {
  const base = baseAppUrl();
  if (!base) return compactPayload;
  const match = compactPayload.match(/^([ucg])[.~:]([A-Za-z0-9_-]+)$/);
  if (match) {
    return `${base}?${match[1]}=${match[2]}`;
  }
  return `${base}?i=${encodeURIComponent(compactPayload)}`;
}

/** Secondary ultra-short online-only lookup link (requires relay lookup). */
export function buildShortWebLink(code: string): string {
  const base = baseAppUrl();
  return base ? `${base}?j=${code}` : code;
}

function parseUrlToken(
  url: URL
): { kind: 'short'; code: string } | { kind: 'payload'; payload: string } | null {
  // 1. Clean compact query params (?u=, ?c=, ?g=)
  for (const k of ['u', 'c', 'g'] as const) {
    const val = url.searchParams.get(k);
    if (val && val.trim()) {
      return { kind: 'payload', payload: `${k}.${val.trim()}` };
    }
  }
  // 2. Generic/legacy query params (?i=, ?invite=, ?d=, ?j=)
  const qj = url.searchParams.get('j');
  if (qj) {
    const sc = normalizeShortCode(qj);
    if (sc) return { kind: 'short', code: sc };
    return { kind: 'payload', payload: qj.trim() };
  }
  const qi = url.searchParams.get('i') || url.searchParams.get('invite') || url.searchParams.get('d');
  if (qi) {
    const sc = normalizeShortCode(qi);
    if (sc) return { kind: 'short', code: sc };
    return { kind: 'payload', payload: qi.trim() };
  }
  // 3. Hash fragment (#u=..., #u...., #u~..., #j=...)
  const hash = url.hash.replace(/^#/, '').trim();
  if (hash) {
    if (hash.startsWith('j=')) {
      const sc = normalizeShortCode(hash.slice(2));
      if (sc) return { kind: 'short', code: sc };
    }
    const eqMatch = hash.match(/^([ucg])=([A-Za-z0-9_-]+)$/);
    if (eqMatch) {
      return { kind: 'payload', payload: `${eqMatch[1]}.${eqMatch[2]}` };
    }
    if (/^[ucg][.~:]/.test(hash)) {
      return { kind: 'payload', payload: hash };
    }
    const sc = normalizeShortCode(hash);
    if (sc) return { kind: 'short', code: sc };
  }
  return null;
}

/**
 * Extracts either a short code or a compact/legacy invite payload from any user input or URL,
 * including URLs pasted inside a sentence (e.g. "لینک من: https://.../?u=...").
 */
export function extractInviteToken(input: string):
  | { kind: 'short'; code: string }
  | { kind: 'payload'; payload: string }
  | null {
  const cleaned = input.replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '').trim();
  if (!cleaned) return null;

  // If the text contains an http(s) URL anywhere, inspect it first
  const urlMatch = cleaned.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    const candidate = urlMatch[0].replace(/[.,;!?،؛)]+$/, '');
    try {
      const parsed = parseUrlToken(new URL(candidate));
      if (parsed) return parsed;
    } catch {
      /* continue */
    }
  }

  // If the text contains a legacy gereh:// link anywhere
  const gerehMatch = cleaned.match(/gereh:\/\/[^\s"'<>]+/i);
  if (gerehMatch) {
    return { kind: 'payload', payload: gerehMatch[0].replace(/[.,;!?،؛)]+$/, '') };
  }

  // If the text contains a compact token (u.xxx / c.xxx / g.xxx / u~xxx)
  const compactMatch = cleaned.match(/(?:^|[\s#?])([ucg][.~:][A-Za-z0-9_-]{30,})/);
  if (compactMatch) {
    return { kind: 'payload', payload: compactMatch[1] };
  }

  // Raw query/hash fragment or short code
  const noPrefix = cleaned.replace(/^[#?]+/, '');
  if (noPrefix.startsWith('j=')) {
    const sc = normalizeShortCode(noPrefix.slice(2));
    if (sc) return { kind: 'short', code: sc };
  }
  const eqMatch = noPrefix.match(/^([ucg])=([A-Za-z0-9_-]+)$/);
  if (eqMatch) {
    return { kind: 'payload', payload: `${eqMatch[1]}.${eqMatch[2]}` };
  }
  const directShort = normalizeShortCode(noPrefix);
  if (directShort) return { kind: 'short', code: directShort };

  // Strip stray whitespace from raw base64url paste
  return { kind: 'payload', payload: noPrefix.replace(/\s+/g, '') };
}

/** Reads any invite token present in the current browser URL (query or hash). */
export function readInviteFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const token = parseUrlToken(url);
    if (!token) return null;
    return token.kind === 'short' ? token.code : token.payload;
  } catch {
    return null;
  }
}

export function clearInviteFromLocation(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    for (const key of ['u', 'c', 'g', 'i', 'j', 'invite', 'd']) {
      url.searchParams.delete(key);
    }
    if (/^#(j=|[ucg][=.~:])/.test(url.hash)) {
      url.hash = '';
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    /* noop */
  }
}
