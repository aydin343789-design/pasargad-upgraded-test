import { BlobSource, BufferTarget, Conversion, Input, MATROSKA, MP4, Mp4OutputFormat, OGG, Output, QTFF, Quality, WEBM, WebMOutputFormat } from 'mediabunny';
import { CYRUS_AVATAR_LIMIT, type CyrusPost } from './cyrus';
import { MAX_MESH_FILE, MIB } from './meshStorage';

export const CYRUS_MAX_INPUT = 512 * MIB;
const MEMORY_COPY_LIMIT = 192 * MIB;
const COPY_BLOCK = 4 * MIB;
const PHOTO_INPUT_LIMIT = 40 * MIB;
const COVER_LIMIT = 39_000;
const INPUT_FORMATS = [MP4, QTFF, WEBM, MATROSKA, OGG];

export const CYRUS_VIDEO_ACCEPT = 'video/*,.mp4,.m4v,.mov,.webm,.mkv';
export const CYRUS_IMAGE_ACCEPT = 'image/*,.heic,.heif,.avif';

export interface PreparedCyrusMedia {
  media: Blob;
  name: string;
  cover: string;
  duration: number;
  originalSize: number;
  compressed: boolean;
}

type Stage = 'copy' | 'inspect' | 'compress';
type Progress = (label: Stage, progress?: number) => void;
type Issue = 'read' | 'storage' | 'format' | 'duration' | 'codec' | 'size';

const READ_MESSAGE = 'خواندن فایل از محل انتخاب‌شده ممکن نشد. اگر فایل در فضای ابری یا پیام‌رسان است، ابتدا آن را روی گوشی دانلود کنید و دوباره انتخاب کنید.';
const STORAGE_MESSAGE = 'فضای کافی برای آماده‌سازی رسانه نیست. کمی فضای مرورگر یا دستگاه آزاد کنید و دوباره تلاش کنید.';
const CODEC_MESSAGE = 'این مرورگر نمی‌تواند ویدیو را آماده کند. یک نسخهٔ MP4 با کدک H.264 و کیفیت ۷۲۰p یا فایل WebM انتخاب کنید.';

class MediaIssue extends Error {
  constructor(readonly code: Issue, message: string) { super(message); }
}

export function cyrusMediaError(error: unknown, fallback = 'آماده‌سازی رسانه انجام نشد. دوباره فایل را انتخاب کنید.') {
  if (error instanceof MediaIssue) return error.message;
  const name = (error as { name?: string } | null)?.name;
  if (name && ['NotReadableError', 'NotFoundError', 'NotAllowedError', 'SecurityError'].includes(name)) return READ_MESSAGE;
  if (name === 'QuotaExceededError' || (error instanceof Error && /storage is full/i.test(error.message))) return STORAGE_MESSAGE;
  return fallback;
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Operation canceled', 'AbortError');
}

function detectedMime(file: File) {
  const type = file.type.toLowerCase().split(';')[0];
  const byExtension: Record<string, string> = {
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp',
  };
  const ext = file.name.toLowerCase().split('.').pop() || '';
  if (type === 'image/svg+xml' || ext === 'svg') return '';
  return byExtension[ext] || type;
}

async function readBlock(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  check(signal);
  let bytes: ArrayBuffer;
  try { bytes = await blob.arrayBuffer(); }
  catch {
    check(signal);
    try {
      bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        const abort = () => reader.abort();
        signal?.addEventListener('abort', abort, { once: true });
        reader.onloadend = () => signal?.removeEventListener('abort', abort);
        reader.onload = () => reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(reader.error);
        reader.onerror = () => reject(reader.error);
        reader.onabort = () => reject(new DOMException('Operation canceled', 'AbortError'));
        reader.readAsArrayBuffer(blob);
      });
    } catch {
      check(signal);
      throw new MediaIssue('read', READ_MESSAGE);
    }
  }
  check(signal);
  if (bytes.byteLength !== blob.size) throw new MediaIssue('read', READ_MESSAGE);
  return bytes;
}

type Snapshot = { blob: Blob; release: () => Promise<void> };

async function snapshotPickedFile(file: File, mime: string, progress?: Progress, signal?: AbortSignal): Promise<Snapshot> {
  progress?.('copy', 0);
  let folder: FileSystemDirectoryHandle | undefined;
  let handle: FileSystemFileHandle | undefined;
  let writer: FileSystemWritableFileStream | undefined;
  const name = `preview-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
  const release = async () => { if (folder) await folder.removeEntry(name).catch(() => {}); };

  // Start reading while the picker still owns the File. Very large snapshots use the private filesystem.
  const first = await readBlock(file.slice(0, COPY_BLOCK), signal);
  if (file.size > MEMORY_COPY_LIMIT) {
    try {
      const root = await navigator.storage.getDirectory();
      folder = await root.getDirectoryHandle('cyrus-media-staging', { create: true });
      handle = await folder.getFileHandle(name, { create: true });
      writer = await handle.createWritable();
    } catch {
      await release();
      check(signal);
      // The picker stays populated while conversion reads the source. Only a new encoded Blob leaves preparation.
      return { blob: file.slice(0, file.size, mime), release };
    }
  }

  const parts: ArrayBuffer[] = [];
  try {
    for (let offset = 0; offset < file.size; offset += COPY_BLOCK) {
      const bytes = offset === 0 ? first : await readBlock(file.slice(offset, offset + COPY_BLOCK), signal);
      check(signal);
      if (writer) await writer.write(bytes);
      else parts.push(bytes);
      progress?.('copy', Math.min(1, (offset + bytes.byteLength) / file.size));
    }
    if (writer && handle) {
      await writer.close();
      const staged = await handle.getFile();
      return { blob: staged.slice(0, staged.size, mime), release };
    }
    return { blob: new Blob(parts, { type: mime }), release };
  } catch (error) {
    await writer?.abort().catch(() => {});
    await release();
    check(signal);
    if (writer && ['QuotaExceededError', 'InvalidStateError', 'NoModificationAllowedError'].includes((error as DOMException)?.name)) {
      return { blob: file.slice(0, file.size, mime), release };
    }
    throw error;
  }
}

function waitForMedia(target: EventTarget, events: string[], begin: () => void, signal?: AbortSignal, timeout = 12_000) {
  return new Promise<void>((resolve, reject) => {
    check(signal);
    const cleanup = () => {
      clearTimeout(timer);
      for (const event of events) target.removeEventListener(event, ok);
      target.removeEventListener('error', fail);
      signal?.removeEventListener('abort', aborted);
    };
    const ok = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new MediaIssue('codec', CODEC_MESSAGE)); };
    const aborted = () => { cleanup(); reject(new DOMException('Operation canceled', 'AbortError')); };
    const timer = setTimeout(fail, timeout);
    for (const event of events) target.addEventListener(event, ok);
    target.addEventListener('error', fail);
    signal?.addEventListener('abort', aborted, { once: true });
    try { begin(); } catch { fail(); }
  });
}

function renderImage(source: CanvasImageSource, width: number, height: number, max: number, square = false) {
  if (width < 1 || height < 1) throw new MediaIssue('format', 'ابعاد تصویر معتبر نیست.');
  const scale = Math.min(1, max / Math.max(width, height));
  const side = Math.min(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = square ? Math.min(max, side) : Math.max(1, Math.round(width * scale));
  canvas.height = square ? canvas.width : Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new MediaIssue('format', 'ساخت پیش‌نمایش تصویر ممکن نیست.');
  ctx.fillStyle = '#182b3b';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (square) ctx.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  else ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function jpeg(source: CanvasImageSource, width: number, height: number, limit: number, size: number, square = false) {
  for (const max of [size, Math.floor(size * .75), Math.floor(size * .55), 100]) {
    const canvas = renderImage(source, width, height, max, square);
    for (const quality of [.82, .62, .44]) {
      const result = canvas.toDataURL('image/jpeg', quality);
      if (result.length <= limit && result.startsWith('data:image/jpeg;base64,')) return result;
    }
  }
  throw new MediaIssue('format', 'ساخت پیش‌نمایش این تصویر انجام نشد.');
}

async function withPhoto<T>(blob: Blob, fn: (img: HTMLImageElement) => Promise<T> | T, signal?: AbortSignal) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  try {
    try { await waitForMedia(img, ['load'], () => { img.src = url; }, signal); }
    catch { check(signal); throw new MediaIssue('format', 'عکس در این مرورگر باز نشد. یک نسخهٔ JPG، PNG یا WebP از آن انتخاب کنید.'); }
    check(signal);
    return await fn(img);
  } finally {
    img.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export async function prepareCyrusAvatar(file: File, signal?: AbortSignal) {
  const mime = detectedMime(file);
  if (!mime.startsWith('image/')) throw new MediaIssue('format', 'یک عکس برای پروفایل پیج انتخاب کنید.');
  if (!file.size || file.size > PHOTO_INPUT_LIMIT) throw new MediaIssue('size', 'عکس پروفایل باید حداکثر ۴۰ مگابایت باشد.');
  const source = await snapshotPickedFile(file, mime, undefined, signal);
  try { return await withPhoto(source.blob, (img) => jpeg(img, img.naturalWidth, img.naturalHeight, CYRUS_AVATAR_LIMIT, 224, true), signal); }
  finally { await source.release(); }
}

function cyrusDuration(time: number, format: CyrusPost['format']) {
  const min = format === 'reel' ? 3 : 1;
  const max = format === 'reel' ? 180 : 60;
  // Account for container/frame rounding around the limits, not shorter or longer clips.
  if (!Number.isFinite(time) || time < min - .15 || time > max + .15) {
    throw new MediaIssue('duration', format === 'reel' ? 'مدت ریلز باید بین ۳ تا ۱۸۰ ثانیه باشد.' : 'مدت ویدیوی استوری باید بین ۱ تا ۶۰ ثانیه باشد.');
  }
  return Math.max(min, Math.min(max, Math.round(time * 1000) / 1000));
}

async function inspectVideo(blob: Blob, format: CyrusPost['format'], signal?: AbortSignal) {
  const element = document.createElement('video');
  const url = URL.createObjectURL(blob);
  element.preload = 'auto';
  element.muted = true;
  element.playsInline = true;
  try {
    await waitForMedia(element, ['loadedmetadata'], () => { element.src = url; }, signal);
    if (!Number.isFinite(element.duration) || element.duration <= 0) throw new MediaIssue('codec', CODEC_MESSAGE);
    const duration = cyrusDuration(element.duration, format);
    if (!element.videoWidth || !element.videoHeight) throw new MediaIssue('codec', CODEC_MESSAGE);
    if (element.readyState < 2) {
      await waitForMedia(element, ['loadeddata', 'seeked', 'canplay'], () => { element.currentTime = Math.min(.4, duration / 2); }, signal, 6500);
    }
    check(signal);
    return { duration, cover: jpeg(element, element.videoWidth, element.videoHeight, COVER_LIMIT, 368) };
  } finally {
    element.removeAttribute('src');
    element.load();
    URL.revokeObjectURL(url);
  }
}

async function compressVideo(blob: Blob, format: CyrusPost['format'], notify?: Progress, signal?: AbortSignal) {
  const input = new Input({ source: new BlobSource(blob), formats: INPUT_FORMATS });
  const dispose = () => input.dispose();
  signal?.addEventListener('abort', dispose, { once: true });
  try {
    check(signal);
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new MediaIssue('format', 'فایل انتخاب‌شده ویدیو ندارد.');
    const audio = await input.getPrimaryAudioTrack();
    const reported = await input.getDurationFromMetadata([track]);
    const time = reported !== null && Number.isFinite(reported) && reported > 0 ? reported : await input.computeDuration([track]);
    cyrusDuration(time, format);
    const originalWidth = await track.getDisplayWidth();
    const originalHeight = await track.getDisplayHeight();
    // Longer reels are encoded lighter so they stay shareable through the public relays.
    const long = format === 'reel' && time > 60;
    const factor = Math.min(1, (long ? 960 : 1280) / Math.max(originalWidth, originalHeight));
    const width = Math.max(2, Math.round(originalWidth * factor / 2) * 2);
    const height = Math.max(2, Math.round(originalHeight * factor / 2) * 2);
    const bitrate = long ? 1_900_000 : 3_400_000;
    const options = [
      { container: new Mp4OutputFormat({ fastStart: false }), video: 'avc', audio: 'aac', mime: 'video/mp4', copy: false },
      { container: new WebMOutputFormat(), video: 'vp8', audio: 'opus', mime: 'video/webm', copy: false },
      { container: blob.type === 'video/webm' ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: false }),
        mime: blob.type === 'video/webm' ? 'video/webm' : 'video/mp4', copy: true },
    ] as const;
    for (const choice of options) {
      check(signal);
      notify?.('compress', 0);
      const target = new BufferTarget();
      const output = new Output({ format: choice.container, target });
      let conversion: Conversion | undefined;
      const cancel = () => { void conversion?.cancel().catch(() => {}); };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        conversion = await Conversion.init({ input, output, tracks: 'primary', tags: {}, showWarnings: false,
          ...(choice.copy ? { copy: { mode: 'forced' } } : {
            video: { width, height, fit: 'contain', frameRate: 30, codec: choice.video, quality: new Quality({ bitrate }), forceTranscode: true },
            audio: { codec: choice.audio },
          }),
        });
        check(signal);
        if (!conversion.isValid || !conversion.utilizedTracks.includes(track) || (audio && !conversion.utilizedTracks.includes(audio))) continue;
        conversion.onProgress = (n) => notify?.('compress', n);
        const off = target.on('write', ({ end }) => { if (end > MAX_MESH_FILE) cancel(); });
        try { await conversion.execute(); } finally { off(); }
        if (target.buffer?.byteLength && target.buffer.byteLength <= MAX_MESH_FILE) return new Blob([target.buffer], { type: choice.mime });
      } catch (error) {
        check(signal);
        if (['NotReadableError', 'NotFoundError', 'NotAllowedError', 'SecurityError'].includes((error as DOMException)?.name)) {
          throw new MediaIssue('read', READ_MESSAGE);
        }
      } finally {
        signal?.removeEventListener('abort', cancel);
        if (conversion?.state === 'executing') await conversion.cancel().catch(() => {});
      }
    }
    throw new MediaIssue('codec', CODEC_MESSAGE);
  } finally {
    signal?.removeEventListener('abort', dispose);
    input.dispose();
  }
}

export async function prepareCyrusMedia(file: File, format: CyrusPost['format'], progress?: Progress, signal?: AbortSignal): Promise<PreparedCyrusMedia> {
  const mime = detectedMime(file);
  const video = mime.startsWith('video/');
  if ((!video && format === 'reel') || (!video && !mime.startsWith('image/'))) {
    throw new MediaIssue('format', format === 'reel' ? 'برای ریلز یک ویدیوی MP4، MOV یا WebM انتخاب کنید.' : 'برای استوری یک عکس یا ویدیو انتخاب کنید.');
  }
  if (!file.size) throw new MediaIssue('read', 'فایل خالی است. نسخهٔ سالم فایل را دوباره انتخاب کنید.');
  if (file.size > (video ? CYRUS_MAX_INPUT : PHOTO_INPUT_LIMIT)) {
    throw new MediaIssue('size', video ? 'ورودی ویدیو بیشتر از ۵۱۲ مگابایت است. کیفیت خروجی را پایین‌تر بگذارید و دوباره انتخاب کنید.' : 'عکس بیشتر از ۴۰ مگابایت است. نسخهٔ کوچک‌تر عکس را انتخاب کنید.');
  }
  const snapshot = await snapshotPickedFile(file, mime, progress, signal);
  try {
    progress?.('inspect');
    const originalSize = file.size;
    if (!video) return await withPhoto(snapshot.blob, async (img) => {
      const cover = jpeg(img, img.naturalWidth, img.naturalHeight, COVER_LIMIT, 368);
      const canvas = renderImage(img, img.naturalWidth, img.naturalHeight, 1776);
      const media = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new MediaIssue('format', 'ذخیرهٔ عکس انجام نشد.')), 'image/jpeg', .87));
      check(signal);
      return { name: file.name, media, cover, duration: 6, originalSize, compressed: media.size < originalSize };
    }, signal);

    let media = snapshot.blob;
    let details: { cover: string; duration: number } | undefined;
    const portable = media.type === 'video/mp4' || media.type === 'video/webm';
    if (media.size <= MAX_MESH_FILE && portable) {
      try { details = await inspectVideo(media, format, signal); }
      catch (error) {
        check(signal);
        if (error instanceof MediaIssue && (error.code === 'duration' || error.code === 'read')) throw error;
      }
    }
    if (!details) {
      try { media = await compressVideo(media, format, progress, signal); }
      catch (error) {
        check(signal);
        if (error instanceof MediaIssue && error.code === 'duration') throw error;
        if (media.size <= MAX_MESH_FILE && /^(video\/quicktime|video\/ogg)$/.test(media.type)) {
          details = await inspectVideo(media, format, signal);
        } else if (error instanceof MediaIssue) throw error;
        else throw new MediaIssue('codec', CODEC_MESSAGE);
      }
    }
    if (!details) details = await inspectVideo(media, format, signal);
    check(signal);
    return { name: file.name, media, ...details, originalSize, compressed: media !== snapshot.blob };
  } finally {
    await snapshot.release();
  }
}
