import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Share2, ShieldCheck, User, X } from 'lucide-react';
import { encodeContactCard, identityToCard } from '../core/crypto';
import { buildCompactWebLink, buildShortWebLink, makeShortCode } from '../core/shortLinks';
import type { LocalIdentity } from '../core/types';
import { AvatarPicker } from './AvatarPicker';

interface IdentityModalProps {
  open: boolean;
  identity: LocalIdentity;
  onClose: () => void;
  onUpdateIdentity: (patch: { displayName?: string; avatarUrl?: string }) => void;
  onPublishShortLink: (code: string, payload: string) => void;
  onNotify: (msg: string) => void;
}

export const IdentityModal: React.FC<IdentityModalProps> = ({
  open,
  identity,
  onClose,
  onUpdateIdentity,
  onPublishShortLink,
  onNotify,
}) => {
  const [qrUrl, setQrUrl] = useState<string>('');
  const [editingName, setEditingName] = useState(identity.displayName);
  const [copied, setCopied] = useState<'link' | 'code' | null>(null);

  // Self-contained compact binary card (~58 chars for derived keys)
  const compactCard = useMemo(
    () => encodeContactCard({ ...identityToCard(identity), avatarUrl: undefined }),
    [identity]
  );

  const shortCode = useMemo(
    () => makeShortCode('u', identity.ed25519Public),
    [identity.ed25519Public]
  );
  const shareableAvatar = typeof identity.avatarUrl === 'string'
    && identity.avatarUrl.startsWith('data:image/')
    && identity.avatarUrl.length <= 180_000;

  const sharePayload = useMemo(
    () => shareableAvatar ? encodeContactCard(identityToCard(identity)) : compactCard,
    [shareableAvatar, identity, compactCard]
  );
  const inviteWebLink = useMemo(
    () => shareableAvatar ? buildShortWebLink(shortCode) : buildCompactWebLink(compactCard),
    [shareableAvatar, shortCode, compactCard]
  );

  useEffect(() => {
    setEditingName(identity.displayName);
  }, [identity.displayName, open]);

  // Also register the 8-char alias in the background for anyone typing it manually
  useEffect(() => {
    if (!open) return;
    onPublishShortLink(shortCode, sharePayload);
  }, [open, shortCode, sharePayload, onPublishShortLink]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    QRCode.toDataURL(inviteWebLink, {
      width: 220,
      margin: 2,
      color: { dark: '#102336', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, inviteWebLink]);

  if (!open) return null;

  const copyValue = (value: string, kind: 'link' | 'code', label: string) => {
    onPublishShortLink(shortCode, sharePayload);
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopied(kind);
    onNotify(label);
    setTimeout(() => setCopied(null), 1800);
  };

  const handleShare = async () => {
    onPublishShortLink(shortCode, sharePayload);
    if (navigator.share && /^https?:\/\//i.test(inviteWebLink)) {
      try {
        await navigator.share({
          title: `افزودن ${identity.displayName} در پاسارگاد`,
          text: 'با این لینک در پاسارگاد به من پیام بدهید.',
          url: inviteWebLink,
        });
        return;
      } catch {
        /* fallback to copy */
      }
    }
    copyValue(inviteWebLink, 'link', 'لینک دعوت کپی شد.');
  };

  const handleSaveName = () => {
    const clean = editingName.trim();
    if (clean && clean !== identity.displayName) {
      onUpdateIdentity({ displayName: clean });
      onNotify('نام نمایشی به‌روزرسانی شد.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--tg-overlay)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-3xl shadow-2xl border overflow-hidden anim-modal max-h-[92vh] flex flex-col"
        style={{ backgroundColor: 'var(--tg-modal-bg)', borderColor: 'var(--tg-border)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 flex items-center justify-between border-b"
          style={{ borderColor: 'var(--tg-border)' }}
        >
          <div className="flex items-center gap-2 font-bold text-sm">
            <User size={17} style={{ color: 'var(--tg-accent)' }} />
            <span>پروفایل و لینک دعوت من</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="بستن"
            className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer hover:bg-[var(--tg-bg-hover)]"
            style={{ color: 'var(--tg-text-secondary)' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto tg-scroll space-y-4">
          <div className="flex items-center gap-3.5">
            <AvatarPicker
              name={identity.displayName}
              color={identity.avatarColor}
              src={identity.avatarUrl}
              size="lg"
              onChange={(avatarUrl) => onUpdateIdentity({ avatarUrl })}
              onNotify={onNotify}
              label="تغییر عکس"
            />
            <div className="flex-1 min-w-0">
              <input
                type="text"
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onBlur={handleSaveName}
                onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
                className="text-base font-bold bg-transparent border-b border-transparent focus:border-[var(--tg-accent)] outline-none w-full"
                style={{ color: 'var(--tg-text)' }}
              />
              <div className="text-xs font-mono-ltr mt-0.5" style={{ color: 'var(--tg-accent)' }}>
                {identity.handle}
              </div>
              <div
                className="text-[11px] inline-flex items-center gap-1 mt-1"
                style={{ color: 'var(--tg-green)' }}
              >
                <ShieldCheck size={12} />
                حساب امن و بدون شماره تلفن
              </div>
            </div>
          </div>

          {/* QR Code */}
          <div className="flex flex-col items-center">
            <div className="p-2.5 rounded-2xl bg-white shadow-sm border" style={{ borderColor: '#e6ebee' }}>
              {qrUrl ? (
                <img src={qrUrl} alt="کد QR دعوت" className="w-40 h-40 block" />
              ) : (
                <div className="w-40 h-40 flex items-center justify-center text-xs text-slate-400">
                  در حال ساخت…
                </div>
              )}
            </div>
          </div>

          {/* Self-contained compact invite link */}
          <div
            className="rounded-2xl p-3.5 border space-y-2"
            style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold" style={{ color: 'var(--tg-text-secondary)' }}>
                {shareableAvatar ? 'لینک دعوت همراه عکس پروفایل' : 'لینک دعوت کوتاه و مستقیم شما'}
              </span>
              <span className="text-[10px] font-semibold" style={{ color: 'var(--tg-green)' }}>
                فوری و همیشه فعال
              </span>
            </div>
            <div
              className="font-mono-ltr text-[11px] break-all px-2.5 py-2 rounded-xl selectable leading-relaxed"
              style={{ backgroundColor: 'var(--tg-bg)', color: 'var(--tg-text)' }}
            >
              {inviteWebLink}
            </div>
            <p className="text-[10.5px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
              {shareableAvatar
                ? 'این لینک و QR عکس پروفایل را هم برای مخاطب نمایش می‌دهند؛ برای انتقال عکس، دستگاه فرستنده باید هنگام بازکردن لینک به رله دسترسی داشته باشد.'
                : 'هر کسی این لینک را باز کند یا در «افزودن مخاطب» بگذارد، بلافاصله شما را می‌شناسد و می‌تواند مستقیم پیام بدهد.'}
            </p>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => copyValue(inviteWebLink, 'link', 'لینک دعوت کپی شد.')}
              className="flex-1 py-2.5 rounded-2xl text-xs font-bold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              style={{ backgroundColor: 'var(--tg-accent)' }}
            >
              {copied === 'link' ? <Check size={15} /> : <Copy size={15} />}
              {copied === 'link' ? 'کپی شد!' : 'کپی لینک دعوت'}
            </button>
            <button
              type="button"
              onClick={handleShare}
              className="px-4 py-2.5 rounded-2xl text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer hover:bg-[var(--tg-bg-hover)]"
              style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
            >
              <Share2 size={14} />
              ارسال
            </button>
          </div>

          <button
            type="button"
            onClick={() => copyValue(compactCard, 'code', 'کد فشرده مخاطب کپی شد.')}
            className="w-full py-1.5 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer opacity-75 hover:opacity-100"
            style={{ color: 'var(--tg-text-secondary)' }}
          >
            {copied === 'code' ? <Check size={14} /> : <Copy size={14} />}
            {copied === 'code' ? 'کد فشرده کپی شد' : 'کپی فقط کد مخاطب (بدون آدرس سایت)'}
          </button>
        </div>
      </div>
    </div>
  );
};
