import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from './encoding';

export const MIB = 1024 * 1024;
export const MAX_MESH_FILE = 100 * MIB;
export const INLINE_FILE_LIMIT = 500 * 1024;
export const MESH_LIFETIME = 48 * 60 * 60 * 1000;
export const MESH_MAX_LIFETIME = 31 * 24 * 60 * 60 * 1000;
export const MESH_STORAGE_LIMIT = 448 * MIB;

export type MeshKind = 'envelope' | 'receipt' | 'asset' | 'social';

export interface MeshMeta {
  id: string;
  kind: MeshKind;
  bytes: number;
  expiresAt: number;
}

export interface MeshItem extends MeshMeta {
  body: Blob;
  private?: boolean;
  keep?: boolean;
  received?: boolean;
}

interface Row extends MeshMeta {
  space: string;
  storageKey: string;
  private?: boolean;
  keep?: boolean;
  received?: boolean;
}

const DB = 'pasargad-mesh-1';
let dbPromise: Promise<IDBDatabase> | undefined;

function database() {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      const meta = request.result.createObjectStore('meta', { keyPath: 'storageKey' });
      meta.createIndex('space', 'space');
      request.result.createObjectStore('bytes');
    };
    request.onerror = () => { dbPromise = undefined; reject(request.error); };
    request.onsuccess = () => resolve(request.result);
  });
  return dbPromise;
}

function requested<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
  });
}

export async function hashBlob(body: Blob): Promise<string> {
  const hash = sha256.create();
  for (let offset = 0; offset < body.size; offset += MIB) {
    hash.update(new Uint8Array(await body.slice(offset, offset + MIB).arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}

export async function makeMeshItem(kind: MeshKind, body: Blob, expiresAt = Date.now() + MESH_LIFETIME): Promise<MeshItem> {
  return { id: await hashBlob(body), kind, bytes: body.size, expiresAt, body };
}

export function validMeshMeta(meta: unknown, now = Date.now()): meta is MeshMeta {
  if (!meta || typeof meta !== 'object') return false;
  const value = meta as MeshMeta;
  const limit = value.kind === 'asset' ? MAX_MESH_FILE + 4096
    : value.kind === 'envelope' ? 4 * MIB
      : value.kind === 'social' ? 128 * 1024
        : value.kind === 'receipt' ? 2048 : 0;
  return typeof value.id === 'string' && /^[a-f0-9]{64}$/.test(value.id)
    && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= limit
    && Number.isSafeInteger(value.expiresAt) && value.expiresAt > now
    && value.expiresAt <= now + MESH_MAX_LIFETIME;
}

export class MeshStorage {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(readonly space: string) {}

  async list() {
    const db = await database();
    return requested<Row[]>(db.transaction('meta').objectStore('meta').index('space').getAll(this.space));
  }

  async get(id: string): Promise<MeshItem | undefined> {
    const db = await database();
    const tx = db.transaction(['meta', 'bytes']);
    const key = `${this.space}/${id}`;
    const [row, body] = await Promise.all([
      requested<Row | undefined>(tx.objectStore('meta').get(key)),
      requested<Blob | undefined>(tx.objectStore('bytes').get(key)),
    ]);
    return row && body && (row.keep || row.expiresAt > Date.now()) ? { ...row, body } : undefined;
  }

  put(item: MeshItem): Promise<void> {
    const task = this.writes.then(async () => {
      const rows = await this.list();
      const existing = rows.find((row) => row.id === item.id);
      const candidates = rows.filter((row) => row.id !== item.id);
      const remove = new Set(candidates.filter((row) => !row.keep && row.expiresAt <= Date.now()).map((row) => row.id));
      let total = candidates.reduce((sum, row) => sum + (remove.has(row.id) ? 0 : row.bytes), item.bytes);
      for (const row of candidates.sort((a, b) => a.expiresAt - b.expiresAt)) {
        if (total <= MESH_STORAGE_LIMIT && candidates.length - remove.size < 1500) break;
        if (row.keep || remove.has(row.id)) continue;
        remove.add(row.id);
        total -= row.bytes;
      }
      if (total > MESH_STORAGE_LIMIT) throw new Error('Local mesh storage is full');
      const db = await database();
      const tx = db.transaction(['meta', 'bytes'], 'readwrite');
      const done = committed(tx);
      const meta = tx.objectStore('meta');
      const bodies = tx.objectStore('bytes');
      for (const id of remove) {
        const key = `${this.space}/${id}`;
        meta.delete(key);
        bodies.delete(key);
      }
      const { body, ...header } = item;
      const key = `${this.space}/${item.id}`;
      meta.put({ ...header, keep: existing?.keep || header.keep, space: this.space, storageKey: key });
      bodies.put(body, key);
      await done;
    });
    this.writes = task.catch(() => {});
    return task;
  }

  async pin(id: string) {
    const db = await database();
    const tx = db.transaction('meta', 'readwrite');
    const done = committed(tx);
    const store = tx.objectStore('meta');
    const select = store.get(`${this.space}/${id}`);
    select.onsuccess = () => { if (select.result) store.put({ ...select.result, keep: true }); };
    await done;
  }

  async delete(id: string) {
    await this.writes;
    const db = await database();
    const tx = db.transaction(['meta', 'bytes'], 'readwrite');
    const done = committed(tx);
    const key = `${this.space}/${id}`;
    tx.objectStore('meta').delete(key);
    tx.objectStore('bytes').delete(key);
    await done;
  }

  async clear() {
    await this.writes;
    const rows = await this.list();
    const db = await database();
    const tx = db.transaction(['meta', 'bytes'], 'readwrite');
    const done = committed(tx);
    for (const row of rows) {
      tx.objectStore('meta').delete(row.storageKey);
      tx.objectStore('bytes').delete(row.storageKey);
    }
    await done;
  }
}