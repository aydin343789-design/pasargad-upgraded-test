import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Camera, Clapperboard, Film, ImagePlus, LoaderCircle, Trash2, Upload, UserRound, X } from 'lucide-react';
import type { CyrusPost, CyrusProfile } from '../core/cyrus';
import { CYRUS_IMAGE_ACCEPT, CYRUS_VIDEO_ACCEPT, cyrusMediaError, prepareCyrusAvatar, prepareCyrusMedia, type PreparedCyrusMedia } from '../core/cyrusMedia';
import { formatBytesFa, formatDurationFa, pickAvatarColor, toFaDigits } from '../core/encoding';
import { Avatar } from './Avatar';

export function CyrusProfileEditor({ initial, name, onSave, onClose }: {
  initial?: CyrusProfile;
  name: string;
  onSave: (profile: CyrusProfile) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState<CyrusProfile>(() => initial || { name: name.slice(0, 54), username: '', bio: '' });
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const photoTask = useRef<AbortController | null>(null);
  useEffect(() => () => photoTask.current?.abort(), []);

  const changePhoto = async (file: File, input: HTMLInputElement) => {
    photoTask.current?.abort();
    const controller = new AbortController();
    photoTask.current = controller;
    setReading(true);
    setError('');
    try {
      const avatar = await prepareCyrusAvatar(file, controller.signal);
      if (!controller.signal.aborted) setValue((prev) => ({ ...prev, avatar }));
    } catch (error) {
      if (!controller.signal.aborted) setError(cyrusMediaError(error, 'این عکس قابل استفاده نیست.'));
    } finally {
      if (photoTask.current === controller) {
        input.value = '';
        setReading(false);
        photoTask.current = null;
      }
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || reading) return;
    const valid: CyrusProfile = { name: value.name.trim(), username: value.username.trim().toLowerCase().replace(/^@/, ''), bio: value.bio.trim(), avatar: value.avatar };
    if (!valid.name || !/^[a-z0-9._]{3,28}$/.test(valid.username)) {
      setError('یک نام و شناسهٔ لاتین ۳ تا ۲۸ کاراکتری وارد کنید.');
      return;
    }
    setBusy(true);
    setError('');
    try { await onSave(valid); }
    catch (error) { setError(cyrusMediaError(error, 'ذخیرهٔ پیج ممکن نشد.')); }
    finally { setBusy(false); }
  };

  return (
    <div className="pas-overlay" onClick={() => !busy && onClose()}>
      <section className="pas-dialog cyrus-dialog anim-modal" role="dialog" aria-modal="true" aria-label="پیج کورش بزرگ" onClick={(e) => e.stopPropagation()}>
        <header className="pas-dialog-head"><div className="pas-icon-title"><UserRound size={20} /><div><h2>{initial ? 'ویرایش پیج' : 'پیج تازه'}</h2><p>پروفایل مستقل شما در کورش بزرگ</p></div></div><button type="button" className="pas-icon" disabled={busy} onClick={onClose} aria-label="بستن"><X size={19} /></button></header>
        <form className="pas-dialog-body cyrus-form" onSubmit={submit}>
          <div className="cyrus-photo-editor">
            <input type="file" ref={picker} accept={CYRUS_IMAGE_ACCEPT} hidden aria-label="بارگذاری عکس پروفایل پیج" onChange={(e) => {
              const field = e.currentTarget;
              const photo = field.files?.[0];
              if (photo) void changePhoto(photo, field);
            }} />
            <button type="button" className="cyrus-edit-avatar" aria-label="انتخاب عکس پروفایل پیج" disabled={busy || reading} onClick={() => picker.current?.click()}>
              <Avatar name={value.name || 'پیج من'} color={pickAvatarColor(value.username || value.name)} src={value.avatar} size="lg" />
              <span>{reading ? <LoaderCircle size={13} className="animate-spin" /> : <Camera size={13} />}</span>
            </button>
            <div><strong>عکس پروفایل پیج</strong><button type="button" className="pas-text-button" disabled={busy || reading} onClick={() => picker.current?.click()}>{reading ? 'در حال خواندن عکس…' : value.avatar ? 'تغییر عکس' : 'انتخاب عکس'}</button></div>
            {value.avatar && <button type="button" className="pas-icon" aria-label="حذف عکس پروفایل پیج" disabled={busy || reading} onClick={() => setValue((prev) => ({ ...prev, avatar: undefined }))}><Trash2 size={17} /></button>}
          </div>
          <label>نام پیج<input maxLength={54} required value={value.name} onChange={(e) => setValue({ ...value, name: e.currentTarget.value })} /></label>
          <label>شناسهٔ پیج<input dir="ltr" required maxLength={29} placeholder="my.page" autoComplete="off" autoCapitalize="none" spellCheck={false} value={value.username} onChange={(e) => setValue({ ...value, username: e.currentTarget.value })} /></label>
          <label>معرفی کوتاه<textarea rows={3} maxLength={240} placeholder="دربارهٔ پیج خود بنویسید" value={value.bio} onChange={(e) => setValue({ ...value, bio: e.currentTarget.value })} /></label>
          {error && <span role="alert" className="pas-error">{error}</span>}
          <button type="submit" className="pas-btn pas-btn-primary" disabled={busy || reading}>{busy ? 'در حال ذخیره…' : 'ذخیره پیج'}</button>
        </form>
      </section>
    </div>
  );
}

const stageLabels = { copy: 'در حال خواندن فایل…', inspect: 'در حال بررسی رسانه…', compress: 'در حال فشرده‌سازی روی دستگاه…' };

export function CyrusPostEditor({ initial, onPublish, onClose }: {
  initial: CyrusPost['format'];
  onPublish: (prepared: PreparedCyrusMedia, format: CyrusPost['format'], caption: string, progress: (n: number) => void) => Promise<void>;
  onClose: () => void;
}) {
  const [format, setFormat] = useState(initial);
  const [preview, setPreview] = useState<PreparedCyrusMedia | null>(null);
  const [caption, setCaption] = useState('');
  const [stage, setStage] = useState<keyof typeof stageLabels | 'posting' | null>(null);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => task.current?.abort(), []);
  const busy = stage !== null;

  const select = async (file: File | undefined, field?: HTMLInputElement) => {
    if (!file || stage === 'posting') return;
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setPreview(null);
    setError('');
    setStage('copy');
    let last = -1;
    let lastStage: string | undefined;
    try {
      const prepared = await prepareCyrusMedia(file, format, (label, value) => {
        const percent = Math.floor((value ?? 0) * 100);
        if (controller.signal.aborted || (lastStage === label && percent === last)) return;
        last = percent;
        lastStage = label;
        setStage(label);
        setProgress(value);
      }, controller.signal);
      if (!controller.signal.aborted) setPreview(prepared);
    } catch (error) {
      if (!controller.signal.aborted) setError(cyrusMediaError(error));
    } finally {
      // Keep the picker reference alive until we own a stable copy.
      if (task.current === controller) {
        if (field) field.value = '';
        task.current = null;
        setStage(null);
      }
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview || busy) return;
    setStage('posting');
    setError('');
    setProgress(0);
    try { await onPublish(preview, format, caption.trim(), setProgress); }
    catch (error) { setError(cyrusMediaError(error, 'انتشار انجام نشد. فایل آماده است؛ دوباره «انتشار» را بزنید.')); }
    finally { setStage(null); }
  };

  const close = () => {
    if (stage === 'posting') return;
    task.current?.abort();
    onClose();
  };

  return (
    <div className="pas-overlay" onClick={close}>
      <section className="pas-dialog cyrus-dialog anim-modal" role="dialog" aria-modal="true" aria-label="انتشار در کورش بزرگ" onClick={(e) => e.stopPropagation()}>
        <header className="pas-dialog-head"><div className="pas-icon-title"><Clapperboard size={22} /><div><h2>انتشار جدید</h2><p>در پیج کورش بزرگ</p></div></div><button type="button" className="pas-icon" disabled={stage === 'posting'} onClick={close} aria-label="بستن انتشار"><X size={19} /></button></header>
        <form className="pas-dialog-body cyrus-form" onSubmit={submit}>
          <div className="post-types">{(['reel', 'story'] as const).map((kind) => <button type="button" key={kind} disabled={busy} aria-pressed={format === kind} onClick={() => { if (kind !== format) { setFormat(kind); setPreview(null); setError(''); } }}>{kind === 'reel' ? <Film size={16} /> : <ImagePlus size={16} />}{kind === 'reel' ? 'ریلز' : 'استوری'}</button>)}</div>
          <input type="file" ref={input} hidden aria-label="فایل انتشار" accept={format === 'reel' ? CYRUS_VIDEO_ACCEPT : `${CYRUS_VIDEO_ACCEPT},${CYRUS_IMAGE_ACCEPT}`} onChange={(e) => {
            const field = e.currentTarget;
            void select(field.files?.[0], field);
          }} />
          <button type="button" disabled={busy} className={`post-drop ${preview ? 'has-preview' : ''}`} onClick={() => input.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!busy) void select(e.dataTransfer.files[0]); }}>
            {preview ? <img src={preview.cover} alt="پیش‌نمایش انتشار" /> : <span className="post-drop-icon">{busy ? <LoaderCircle className="animate-spin" size={24} /> : <Upload size={24} />}</span>}
            <strong dir="auto">{preview?.name || (stage && stage !== 'posting' ? stageLabels[stage] : 'انتخاب یا کشیدن فایل اینجا')}</strong>
            <small>{preview ? `${formatDurationFa(preview.duration)} · ${formatBytesFa(preview.media.size)}` : format === 'reel' ? 'ویدیو ۳ ثانیه تا ۳ دقیقه' : 'عکس یا ویدیو تا ۶۰ ثانیه؛ نمایش برای ۲۴ ساعت'}</small>
            {preview && !busy && <span className="cyrus-replace-file">تغییر فایل</span>}
          </button>
          {!preview && !busy && <p className="cyrus-upload-hint">ویدیوهای حجیم در صورت پشتیبانی مرورگر، پیش از انتشار روی همین دستگاه فشرده می‌شوند.</p>}
          {preview?.compressed && preview.originalSize > preview.media.size && <p className="cyrus-upload-hint is-ready" role="status">{formatBytesFa(preview.originalSize)} به {formatBytesFa(preview.media.size)} کاهش یافت.</p>}
          {stage && <div className="cyrus-upload-progress" role="status"><span>{stage === 'posting' ? 'در حال ذخیرهٔ انتشار…' : stageLabels[stage]}</span>{progress !== undefined && <span>{toFaDigits(Math.round(progress * 100))}٪</span>}<progress value={progress} max={1} /></div>}
          <label>کپشن<textarea maxLength={480} rows={2} placeholder="چیزی دربارهٔ این لحظه بنویسید" dir="auto" value={caption} onChange={(e) => setCaption(e.currentTarget.value)} /></label>
          {error && <span className="pas-error" role="alert">{error}</span>}
          <button type="submit" className="pas-btn pas-btn-primary" disabled={busy || !preview}>{stage === 'posting' ? 'در حال انتشار…' : format === 'reel' ? 'انتشار ریلز' : 'انتشار استوری'}</button>
        </form>
      </section>
    </div>
  );
}