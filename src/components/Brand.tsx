import { useRef, useState } from 'react';
import { ImagePlus, RotateCcw } from 'lucide-react';
import type { AppSettings } from '../core/types';

export const PASARGAD_LOGO = `${import.meta.env.BASE_URL}images/pasargad-emblem.jpg`;
export const PASARGAD_WALLPAPER = `${import.meta.env.BASE_URL}images/pasargad-landscape.jpg`;

export function brandAsset(custom: string | undefined, fallback: string) {
  return typeof custom === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(custom) ? custom : fallback;
}

export function BrandLogo({ src, size = 44, className = '' }: { src?: string; size?: number; className?: string }) {
  return <img className={`pas-logo ${className}`} src={brandAsset(src, PASARGAD_LOGO)} width={size} height={size} alt="نشان پاسارگاد" draggable={false} />;
}

export function BrandArtwork({ artwork, onChange, onNotify }: {
  artwork: AppSettings['artwork'];
  onChange: (artwork: AppSettings['artwork']) => void;
  onNotify: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [slot, setSlot] = useState<'logo' | 'wallpaper'>('logo');
  const input = useRef<HTMLInputElement>(null);

  const apply = async (file: File) => {
    const url = URL.createObjectURL(file);
    setBusy(true);
    try {
      if (!file.type.startsWith('image/') || file.size > 30 * 1024 * 1024) throw new Error();
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      const crop = Math.min(img.naturalHeight, img.naturalWidth);
      const scale = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = slot === 'logo' ? 384 : Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = slot === 'logo' ? 384 : Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error();
      if (slot === 'logo') ctx.drawImage(img, (img.naturalWidth - crop) / 2, (img.naturalHeight - crop) / 2, crop, crop, 0, 0, 384, 384);
      else ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let jpeg = canvas.toDataURL('image/jpeg', .85);
      if (jpeg.length > 470_000) jpeg = canvas.toDataURL('image/jpeg', .63);
      if (jpeg.length > 650_000) throw new Error();
      onChange({ ...artwork, [slot]: jpeg });
      onNotify('تصویر جدید ذخیره شد.');
    } catch { onNotify('این تصویر قابل ذخیره نیست. فایل سبک‌تری انتخاب کنید.'); }
    finally { setBusy(false); URL.revokeObjectURL(url); }
  };

  return (
    <div className="pas-artwork">
      <input ref={input} type="file" accept="image/*" hidden aria-label="بارگذاری تصویر پاسارگاد" onChange={(e) => {
        const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void apply(file);
      }} />
      {(['logo', 'wallpaper'] as const).map((key) => (
        <div key={key} className="pas-artrow">
          <img src={brandAsset(artwork?.[key], key === 'logo' ? PASARGAD_LOGO : PASARGAD_WALLPAPER)} alt="" />
          <div><strong>{key === 'logo' ? 'لوگوی داخل برنامه' : 'تصویر پس‌زمینه'}</strong><small>انتخاب تصویر از دستگاه</small></div>
          <button type="button" disabled={busy} className="pas-icon" aria-label={key === 'logo' ? 'تغییر لوگو' : 'تغییر پس‌زمینه'} onClick={() => { setSlot(key); input.current?.click(); }}><ImagePlus size={17} /></button>
          {artwork?.[key] && <button type="button" className="pas-icon" aria-label="بازگشت به تصویر پیش‌فرض" onClick={() => onChange({ ...artwork, [key]: undefined })}><RotateCcw size={15} /></button>}
        </div>
      ))}
    </div>
  );
}