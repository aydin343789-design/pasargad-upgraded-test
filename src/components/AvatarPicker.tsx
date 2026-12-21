import React, { useRef, useState } from 'react';
import { Camera, Loader2, Trash2 } from 'lucide-react';
import { Avatar } from './Avatar';

const AVATAR_MAX_DATA_URL_CHARS = 140_000;

export async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('فقط تصویر مجاز است');
  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('خواندن تصویر ناموفق بود'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('تصویر نامعتبر است'));
    image.src = raw;
  });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('امکان فشرده‌سازی تصویر نیست');
  const minSide = Math.min(img.width, img.height);
  const sx = (img.width - minSide) / 2;
  const sy = (img.height - minSide) / 2;
  for (const size of [320, 256, 192, 160]) {
    canvas.width = size;
    canvas.height = size;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
    for (const quality of [0.78, 0.68, 0.58, 0.48]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= AVATAR_MAX_DATA_URL_CHARS) return dataUrl;
    }
  }
  throw new Error('حجم تصویر برای اشتراک‌گذاری بیش از حد است');
}

interface AvatarPickerProps {
  name: string;
  color: string;
  src?: string;
  kind?: 'direct' | 'group' | 'channel' | 'saved';
  size?: 'md' | 'lg' | 'xl';
  label?: string;
  onChange: (avatarUrl: string | undefined) => void;
  onNotify?: (message: string) => void;
}

export const AvatarPicker: React.FC<AvatarPickerProps> = ({
  name,
  color,
  src,
  kind = 'direct',
  size = 'xl',
  label = 'عکس پروفایل',
  onChange,
  onNotify,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const pick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const dataUrl = await compressAvatarFile(file);
      onChange(dataUrl);
      onNotify?.('عکس فشرده و ذخیره شد؛ در لینک دعوت مخاطبان هم نمایش داده می‌شود.');
    } catch {
      onNotify?.('خواندن عکس ناموفق بود؛ تصویر دیگری انتخاب کنید.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative">
        <Avatar name={name} color={color} src={src} kind={kind} size={size} />
        <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={pick} />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          aria-label={label}
          className="absolute -bottom-1 -left-1 w-7 h-7 rounded-full text-white flex items-center justify-center shadow-md cursor-pointer border-2"
          style={{ backgroundColor: 'var(--tg-accent)', borderColor: 'var(--tg-modal-bg, #fff)' }}
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Camera size={13} />}
        </button>
        {src && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            aria-label="حذف عکس پروفایل"
            className="absolute -top-1 -left-1 w-6 h-6 rounded-full text-white flex items-center justify-center shadow-md cursor-pointer border-2"
            style={{ backgroundColor: 'var(--tg-danger)', borderColor: 'var(--tg-modal-bg, #fff)' }}
          >
            <Trash2 size={11} />
          </button>
        )}
      </div>
      <span className="text-[10.5px] font-medium" style={{ color: 'var(--tg-text-secondary)' }}>
        {label}
      </span>
    </div>
  );
};
