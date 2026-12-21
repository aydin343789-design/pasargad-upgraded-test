import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64UrlToBytes, bytesToBase64Url, bytesToUtf8, randomBytes, utf8ToBytes } from './encoding';
import type { ChatMessage, GerehAppState, MediaAttachment } from './types';

const DB_NAME = 'pasargad-vault-media-v1';
const STORE_NAME = 'values';
const INLINE_LIMIT = 700_000;
const LARGE_VALUE_LENGTH = 32_000;
const MESSAGE_LIMIT = 100;
const FORCE_MESSAGE_LIMIT = 20;
const VALUE_PREFIX = 'v1';

let dbPromise: Promise<IDBDatabase> | undefined;
const compactCache = new WeakMap<GerehAppState, GerehAppState>();

function database(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'));
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
    };
    request.onerror = () => { dbPromise = undefined; reject(request.error); };
    request.onsuccess = () => resolve(request.result);
  });
  return dbPromise;
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function mediaKey(state: GerehAppState): Uint8Array {
  // The identity private key never leaves the vault; deriving a separate key
  // keeps indexed media encrypted even though it lives outside localStorage.
  const secret = state.identity?.ed25519Private || 'pasargad-local-vault-media';
  return sha256(utf8ToBytes(`pasargad-vault-media-v1:${secret}`));
}

function encodeValue(state: GerehAppState, value: string): string {
  const nonce = randomBytes(12);
  const encrypted = chacha20poly1305(mediaKey(state), nonce, utf8ToBytes('pasargad-vault-media-v1')).encrypt(utf8ToBytes(value));
  return `${VALUE_PREFIX}.${bytesToBase64Url(nonce)}.${bytesToBase64Url(encrypted)}`;
}

function decodeValue(state: GerehAppState, value: string): string {
  if (!value.startsWith(`${VALUE_PREFIX}.`)) return value; // backwards compatibility
  const [, nonce, ciphertext] = value.split('.');
  if (!nonce || !ciphertext) return value;
  return bytesToUtf8(chacha20poly1305(mediaKey(state), base64UrlToBytes(nonce), utf8ToBytes('pasargad-vault-media-v1')).decrypt(base64UrlToBytes(ciphertext)));
}

export async function putVaultValue(key: string, value: string, state: GerehAppState): Promise<void> {
  const db = await database();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).put(encodeValue(state, value), key);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Vault media write aborted'));
  });
}

export async function getVaultValue(key: string, state: GerehAppState): Promise<string | undefined> {
  const db = await database();
  const value = await requestValue<string | undefined>(db.transaction(STORE_NAME).objectStore(STORE_NAME).get(key));
  if (typeof value !== 'string') return undefined;
  try { return decodeValue(state, value); } catch { return undefined; }
}

export async function clearVaultMedia(): Promise<void> {
  const db = await database();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).clear();
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Vault media clear aborted'));
  });
}

export async function pruneVaultMedia(state: GerehAppState): Promise<void> {
  const scope = state.identity?.id || 'local';
  const active = new Set<string>();
  for (const messages of Object.values(state.messages || {})) {
    for (const message of messages) {
      if (message.media?.localMediaId) active.add(message.media.localMediaId);
      for (const media of message.album || []) if (media.localMediaId) active.add(media.localMediaId);
      if (message.proof?.localWireId) active.add(message.proof.localWireId);
    }
  }
  const db = await database();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  const keys = await requestValue<IDBValidKey[]>(store.getAllKeys());
  for (const key of keys) {
    if (typeof key === 'string' && key.startsWith(`${scope}:`) && !active.has(key)) store.delete(key);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Vault media prune aborted'));
  });
}

export function hasVaultReferences(state: GerehAppState): boolean {
  return Object.values(state.messages || {}).some((messages) => messages.some((message) =>
    Boolean(message.media?.localMediaId) || Boolean(message.album?.some((media) => media.localMediaId)) || Boolean(message.proof?.localWireId)
  ));
}

function estimatedSize(state: GerehAppState): number {
  try { return JSON.stringify(state).length; } catch { return Number.POSITIVE_INFINITY; }
}

function externalizeMedia(
  media: MediaAttachment,
  key: string,
  force: boolean,
  writes: Promise<void>[],
  state: GerehAppState,
): MediaAttachment {
  if (!media.localMediaId && !force && media.dataUrl.length <= LARGE_VALUE_LENGTH) return media;
  const id = media.localMediaId || key;
  if (media.dataUrl) writes.push(putVaultValue(id, media.dataUrl, state).catch(() => {}));
  return { ...media, dataUrl: '', localMediaId: id };
}

function externalizeMessage(
  message: ChatMessage,
  chatId: string,
  force: boolean,
  writes: Promise<void>[],
  state: GerehAppState,
): ChatMessage {
  const scope = state.identity?.id || 'local';
  let media = message.media;
  if (media) media = externalizeMedia(media, `${scope}:media:${chatId}:${message.id}:0`, force, writes, state);
  let album = message.album;
  if (album) album = album.map((item, index) => externalizeMedia(item, `${scope}:media:${chatId}:${message.id}:${index + 1}`, force, writes, state));

  let proof = message.proof;
  if (proof && (proof.localWireId || force || proof.wirePacket.length > LARGE_VALUE_LENGTH)) {
    const id = proof.localWireId || `${scope}:wire:${chatId}:${message.id}`;
    if (proof.wirePacket) writes.push(putVaultValue(id, proof.wirePacket, state).catch(() => {}));
    proof = { ...proof, wirePacket: '', localWireId: id };
  }

  return { ...message, ...(media ? { media } : {}), ...(album ? { album } : {}), ...(proof ? { proof } : {}) };
}

/** Creates a compact, encrypted-sidecar vault copy without mutating the UI state. */
export function compactVaultState(state: GerehAppState, force = false): GerehAppState {
  if (!force) {
    const cached = compactCache.get(state);
    if (cached) return cached;
  }
  const tooManyMessages = Object.values(state.messages || {}).some((messages) => messages.length > MESSAGE_LIMIT);
  if (!force && !hasVaultReferences(state) && !tooManyMessages && estimatedSize(state) <= INLINE_LIMIT) {
    void pruneVaultMedia(state).catch(() => {});
    return state;
  }

  const writes: Promise<void>[] = [];
  const messages: GerehAppState['messages'] = {};
  const limit = force ? FORCE_MESSAGE_LIMIT : MESSAGE_LIMIT;
  for (const [chatId, list] of Object.entries(state.messages || {})) {
    messages[chatId] = list.slice(-limit).map((message) => externalizeMessage(message, chatId, force, writes, state));
  }
  const compact = { ...state, messages };
  void pruneVaultMedia(compact).catch(() => {});
  if (!force) compactCache.set(state, compact);
  return compact;
}

/** Restores large media and wire packets from the encrypted IndexedDB sidecar. */
export async function hydrateVaultState(state: GerehAppState): Promise<GerehAppState> {
  if (!hasVaultReferences(state)) return state;
  const messages: GerehAppState['messages'] = {};

  for (const [chatId, list] of Object.entries(state.messages || {})) {
    messages[chatId] = await Promise.all(list.map(async (message) => {
      let next = message;
      const restoreMedia = async (media: MediaAttachment): Promise<MediaAttachment> => {
        if (!media.localMediaId) return media;
        const value = await getVaultValue(media.localMediaId, state).catch(() => undefined);
        return value ? { ...media, dataUrl: value, localMediaId: undefined } : { ...media, localMediaId: undefined };
      };

      if (message.media) next = { ...next, media: await restoreMedia(message.media) };
      if (message.album) next = { ...next, album: await Promise.all(message.album.map(restoreMedia)) };
      if (message.proof?.localWireId) {
        const wire = await getVaultValue(message.proof.localWireId, state).catch(() => undefined);
        next = { ...next, proof: wire ? { ...message.proof, wirePacket: wire, localWireId: undefined } : { ...message.proof, localWireId: undefined } };
      }
      return next;
    }));
  }
  return { ...state, messages };
}
