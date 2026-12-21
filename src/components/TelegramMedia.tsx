import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, FileText, Film, Headphones, Music2, PlayCircle } from 'lucide-react';
import { formatBytesFa } from '../core/encoding';
import type { MediaAttachment } from '../core/types';

function fileExtBadge(name: string, subtype?: string): { ext: string; bg: string } {
  const match = /\.([a-zA-Z0-9]{1,5})$/.exec(name || '');
  const ext = (match?.[1] || (subtype === 'audio' ? 'MP3' : subtype === 'voice' ? 'OGG' : 'FILE')).toUpperCase();
  if (['APK', 'AAB'].includes(ext)) return { ext, bg: '#2ea043' };
  if (['PDF'].includes(ext)) return { ext, bg: '#d93f3b' };
  if (['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(ext)) return { ext, bg: '#9b59b6' };
  if (['MP3', 'OGG', 'WAV', 'M4A', 'FLAC', 'OPUS'].includes(ext)) return { ext, bg: '#e67e22' };
  if (['MP4', 'MKV', 'WEBM', 'MOV', 'AVI'].includes(ext)) return { ext, bg: '#2980b9' };
  if (['DOC', 'DOCX', 'TXT', 'MD', 'JSON'].includes(ext)) return { ext, bg: '#235c7d' };
  return { ext: ext.slice(0, 4), bg: '#3390ec' };
}

function isVideoMedia(media: MediaAttachment): boolean {
  return media.mediaSubtype === 'video' || media.mediaSubtype === 'roundvideo'
    || media.mimeType.startsWith('video/')
    || /\.(mp4|webm|mov|m4v|mkv)(?:\?|$)/i.test(media.externalUrl || media.fallbackUrl || '')
    || /\.(mp4|webm|mov|m4v|mkv)$/i.test(media.name);
}

function isAudioMedia(media: MediaAttachment): boolean {
  return media.mediaSubtype === 'voice' || media.mediaSubtype === 'audio'
    || media.mimeType.startsWith('audio/');
}

function mediaCandidates(media: MediaAttachment): string[] {
  // Post links are HTML pages, not media bytes. Prefer actual CDN/data URLs.
  return [media.externalUrl, media.fallbackUrl, media.dataUrl]
    .filter((value, index, array): value is string => Boolean(value) && array.indexOf(value) === index)
    .sort((a, b) => Number(a.startsWith('https://t.me/')) - Number(b.startsWith('https://t.me/')));
}

export const TelegramPhoto: React.FC<{
  media: MediaAttachment;
  caption: string;
  compact?: boolean;
  onPreview: (media: MediaAttachment, caption: string) => void;
}> = ({ media, caption, compact = false, onPreview }) => {
  const candidates = mediaCandidates(media);
  const [idx, setIdx] = useState(0);
  useEffect(() => { setIdx(0); }, [media.externalUrl, media.fallbackUrl, media.dataUrl]);
  const src = candidates[idx];

  if (!src) {
    if (!media.postLink) return null;
    return (
      <a
        href={media.postLink}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium"
        style={{ backgroundColor: 'var(--tg-accent-soft)', color: 'var(--tg-accent)' }}
      >
        <ExternalLink size={14} />
        <span>مشاهده تصویر در تلگرام</span>
      </a>
    );
  }

  return (
    <div className={compact ? 'relative overflow-hidden rounded-lg' : 'mb-1.5 -mx-1 -mt-0.5 overflow-hidden rounded-xl relative'}>
      <img
        src={src}
        alt={media.name}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setIdx((n) => n + 1)}
        onClick={() => onPreview({ ...media, externalUrl: src }, caption)}
        className={compact ? 'w-full h-36 object-cover cursor-pointer block' : 'max-h-80 w-full object-cover cursor-pointer block'}
      />
      {!compact && media.sizeBytes > 0 && (
        <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/55 text-white backdrop-blur-xs">
          {formatBytesFa(media.sizeBytes)}
        </span>
      )}
    </div>
  );
};

export const TelegramVideo: React.FC<{
  media: MediaAttachment;
  compact?: boolean;
}> = ({ media, compact = false }) => {
  const candidates = mediaCandidates(media);
  const [idx, setIdx] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setIdx(0); setFailed(false); }, [media.externalUrl, media.fallbackUrl, media.dataUrl]);

  const src = candidates[idx];
  const isRound = media.mediaSubtype === 'roundvideo';

  if (failed || !src || src.startsWith('https://t.me/')) {
    return (
      <div className={`relative rounded-xl overflow-hidden bg-slate-900/90 text-white mb-1.5 ${compact ? 'h-36' : 'min-h-[160px]'} flex flex-col items-center justify-center p-3 gap-2`}>
        {media.posterUrl && (
          <img
            src={media.posterUrl}
            alt={media.name}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
        )}
        <PlayCircle size={36} className="relative z-10 opacity-95" />
        <div className="relative z-10 text-center text-[11px] font-medium">
          {media.durationLabel ? <span className="px-2 py-0.5 rounded-full bg-black/60 mr-1" dir="ltr">{media.durationLabel}</span> : null}
          {media.postLink && (
            <a
              href={media.postLink}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="mt-1 inline-flex items-center gap-1 px-3 py-1 rounded-full bg-black/70 hover:bg-black/85 text-white text-[11px] font-semibold"
            >
              <ExternalLink size={12} />
              پخش ویدئو در تلگرام
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={isRound ? 'relative w-52 h-52 rounded-full overflow-hidden mb-1.5 mx-auto bg-black ring-2 ring-white/40' : 'relative mb-1.5 -mx-1 -mt-0.5 rounded-xl overflow-hidden bg-black'}>
      <video
        controls
        playsInline
        preload="metadata"
        poster={media.posterUrl}
        src={src}
        onError={() => {
          if (idx + 1 < candidates.length) setIdx(idx + 1);
          else setFailed(true);
        }}
        className={isRound ? 'w-full h-full object-cover block' : compact ? 'w-full h-36 object-cover block' : 'max-h-80 w-full object-contain block bg-black'}
      />
      {media.durationLabel && (
        <span
          dir="ltr"
          className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-black/65 text-white backdrop-blur-xs tabular-nums"
        >
          {media.durationLabel}
        </span>
      )}
      {media.postLink && !compact && !isRound && (
        <a
          href={media.postLink}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title="باز کردن پست اصلی در تلگرام"
          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center"
        >
          <ExternalLink size={13} />
        </a>
      )}
    </div>
  );
};

export const TelegramAudio: React.FC<{ media: MediaAttachment }> = ({ media }) => {
  const src = mediaCandidates(media)[0] || '';
  const isDirectStream = Boolean(src && !src.startsWith('https://t.me/'));
  const badge = fileExtBadge(media.name, media.mediaSubtype);

  return (
    <div
      className="mb-1.5 p-2.5 rounded-xl border min-w-[220px] space-y-2"
      style={{ backgroundColor: 'var(--tg-bg-secondary)', borderColor: 'var(--tg-border)' }}
    >
      <div className="flex items-center gap-2.5">
        <div
          className="w-9 h-9 rounded-full flex items-center justify-center text-white shrink-0"
          style={{ backgroundColor: badge.bg }}
        >
          {media.mediaSubtype === 'audio' ? <Music2 size={16} /> : <Headphones size={16} />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold truncate" style={{ color: 'var(--tg-text)' }}>
            {media.name}
          </div>
          <div className="text-[10.5px] opacity-75 tabular-nums flex items-center gap-1.5" style={{ color: 'var(--tg-text-secondary)' }}>
            {media.durationLabel && <span dir="ltr">{media.durationLabel}</span>}
            {media.sizeBytes > 0 && <span>{formatBytesFa(media.sizeBytes)}</span>}
          </div>
        </div>
      </div>
      {isDirectStream ? (
        <audio controls preload="metadata" src={src} className="w-full h-9" />
      ) : media.postLink ? (
        <a
          href={media.postLink}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1.5 text-[11px] font-bold underline"
          style={{ color: 'var(--tg-accent)' }}
        >
          <ExternalLink size={12} />
          پخش فایل صوتی در تلگرام
        </a>
      ) : null}
    </div>
  );
};

export const TelegramDocumentCard: React.FC<{
  media: MediaAttachment;
  onDownload: (media: MediaAttachment) => void;
}> = ({ media, onDownload }) => {
  const badge = fileExtBadge(media.name, media.mediaSubtype);
  const target = media.externalUrl || media.fallbackUrl || media.postLink || '';
  const isExternalTelegramPost = target.startsWith('https://t.me/');

  return (
    <button
      type="button"
      onClick={() => onDownload(media)}
      className="w-full flex items-center gap-2.5 p-2 mb-1.5 rounded-xl border text-right cursor-pointer hover:opacity-95 min-w-[215px]"
      style={{ backgroundColor: 'var(--tg-bg-secondary)', borderColor: 'var(--tg-border)' }}
    >
      <div
        className="relative w-11 h-11 rounded-xl flex flex-col items-center justify-center text-white shrink-0 font-bold"
        style={{ backgroundColor: badge.bg }}
      >
        {badge.ext === 'MP4' || media.mimeType.startsWith('video/') ? (
          <Film size={16} />
        ) : (
          <Download size={16} />
        )}
        <span className="text-[8.5px] leading-none mt-0.5 tracking-wide">{badge.ext}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-bold truncate selectable" style={{ color: 'var(--tg-text)' }}>
          {media.name}
        </div>
        <div className="text-[10.5px] flex items-center gap-1.5 mt-0.5" style={{ color: 'var(--tg-text-secondary)' }}>
          {media.sizeBytes > 0 && <span className="tabular-nums">{formatBytesFa(media.sizeBytes)}</span>}
          <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--tg-accent)' }}>
            {isExternalTelegramPost ? <><ExternalLink size={10} /> دریافت از تلگرام</> : 'دانلود فایل'}
          </span>
        </div>
      </div>
      <FileText size={14} className="shrink-0 opacity-45" style={{ color: 'var(--tg-text-muted)' }} />
    </button>
  );
};

export const TelegramAlbum: React.FC<{
  items: MediaAttachment[];
  caption: string;
  onPreview: (media: MediaAttachment, caption: string) => void;
  onDownload: (media: MediaAttachment) => void;
}> = ({ items, caption, onPreview, onDownload }) => {
  const visuals = items.filter((m) => isVideoMedia(m) || (!isAudioMedia(m) && (m.kind === 'image' || m.mediaSubtype === 'photo' || m.mediaSubtype === 'sticker')));
  const others = items.filter((m) => !visuals.includes(m));

  return (
    <div className="mb-1.5 space-y-1.5">
      {visuals.length > 0 && (
        <div className={`grid gap-1 overflow-hidden rounded-xl -mx-1 -mt-0.5 ${visuals.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {visuals.map((item, i) =>
            isVideoMedia(item) ? (
              <TelegramVideo key={`vid-${i}`} media={item} compact={visuals.length > 1} />
            ) : (
              <TelegramPhoto key={`img-${i}`} media={item} caption={caption} compact={visuals.length > 1} onPreview={onPreview} />
            ),
          )}
        </div>
      )}
      {others.map((item, i) =>
        item.mediaSubtype === 'voice' || item.mediaSubtype === 'audio' ? (
          <TelegramAudio key={`aud-${i}`} media={item} />
        ) : (
          <TelegramDocumentCard key={`doc-${i}`} media={item} onDownload={onDownload} />
        ),
      )}
    </div>
  );
};
