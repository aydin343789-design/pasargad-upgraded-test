import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { base64UrlToBytes, bytesToBase64Url, randomBytes, utf8ToBytes } from './encoding';
import { makeMeshItem, MAX_MESH_FILE, MIB, type MeshItem } from './meshStorage';
import type { LargeMediaReference } from './types';

export const ASSET_CHUNK = MIB;

function nonceFor(prefix: Uint8Array, offset: number) {
  const nonce = new Uint8Array(24);
  nonce.set(prefix);
  new DataView(nonce.buffer).setUint32(20, offset / ASSET_CHUNK);
  return nonce;
}

function aad(size: number, offset: number) {
  return utf8ToBytes(`pasargad-asset-v1:${size}:${offset}`);
}

export function validAssetRef(ref: unknown): ref is LargeMediaReference {
  if (!ref || typeof ref !== 'object') return false;
  const r = ref as LargeMediaReference;
  return typeof r.id === 'string' && /^[0-9a-f]{64}$/.test(r.id)
    && typeof r.key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(r.key)
    && typeof r.noncePrefix === 'string' && /^[A-Za-z0-9_-]{22}$/.test(r.noncePrefix)
    && Number.isSafeInteger(r.plainSize) && r.plainSize > 0 && r.plainSize <= MAX_MESH_FILE;
}

export async function prepareAsset(file: Blob, progress?: (n: number) => void, expiresAt?: number) {
  if (!file.size || file.size > MAX_MESH_FILE) throw new Error('Invalid file size');
  const key = randomBytes(32);
  const prefix = randomBytes(16);
  const chunks: ArrayBuffer[] = [];
  for (let offset = 0; offset < file.size; offset += ASSET_CHUNK) {
    const bytes = new Uint8Array(await file.slice(offset, offset + ASSET_CHUNK).arrayBuffer());
    const encrypted = xchacha20poly1305(key, nonceFor(prefix, offset), aad(file.size, offset)).encrypt(bytes);
    chunks.push(encrypted.buffer as ArrayBuffer);
    progress?.(Math.min(.95, (offset + bytes.length) / file.size * .95));
  }
  const item = await makeMeshItem('asset', new Blob(chunks), expiresAt);
  const ref: LargeMediaReference = {
    id: item.id,
    key: bytesToBase64Url(key),
    noncePrefix: bytesToBase64Url(prefix),
    plainSize: file.size,
  };
  progress?.(1);
  return { item, ref };
}

export async function openAsset(item: MeshItem, ref: LargeMediaReference, mime = 'application/octet-stream'): Promise<Blob> {
  if (!validAssetRef(ref) || item.id !== ref.id || item.kind !== 'asset'
    || item.body.size !== ref.plainSize + 16 * Math.ceil(ref.plainSize / ASSET_CHUNK)) {
    throw new Error('Invalid attachment');
  }
  const key = base64UrlToBytes(ref.key);
  const prefix = base64UrlToBytes(ref.noncePrefix);
  const chunks: ArrayBuffer[] = [];
  let position = 0;
  for (let offset = 0; offset < ref.plainSize; offset += ASSET_CHUNK) {
    const encryptedSize = Math.min(ASSET_CHUNK, ref.plainSize - offset) + 16;
    const bytes = new Uint8Array(await item.body.slice(position, position + encryptedSize).arrayBuffer());
    const clear = xchacha20poly1305(key, nonceFor(prefix, offset), aad(ref.plainSize, offset)).decrypt(bytes);
    chunks.push(clear.buffer as ArrayBuffer);
    position += encryptedSize;
  }
  return new Blob(chunks, { type: mime });
}