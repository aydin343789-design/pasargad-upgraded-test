import { Download, X } from 'lucide-react';

export interface AppUpdateInfo {
  tag: string;
  name: string;
  apkUrl: string;
  releaseUrl: string;
}

export function UpdateNotice({ update, onClose }: { update: AppUpdateInfo; onClose: () => void }) {
  const download = () => {
    window.open(update.apkUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 px-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="app-update-title">
      <div className="w-full max-w-sm rounded-3xl border p-5 shadow-2xl" style={{ backgroundColor: 'var(--tg-bg)', borderColor: 'var(--tg-border)' }} dir="rtl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="mb-1 text-[11px] font-bold" style={{ color: 'var(--tg-accent)' }}>پیام بروزرسانی پاسارگاد</div>
            <h2 id="app-update-title" className="text-base font-extrabold" style={{ color: 'var(--tg-text)' }}>نسخهٔ جدید آماده است</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="بعداً" className="rounded-full p-1.5" style={{ color: 'var(--tg-text-secondary)' }}><X size={17} /></button>
        </div>
        <p className="mt-3 text-xs leading-6" style={{ color: 'var(--tg-text-secondary)' }}>
          نسخهٔ {update.tag.replace(/^pasargad-/i, '')} منتشر شده است. برای دریافت امکانات و اصلاحات جدید، APK را دانلود کنید.
        </p>
        <button type="button" onClick={download} className="pas-btn pas-btn-primary mt-4 w-full justify-center gap-2">
          <Download size={16} /> دانلود و نصب نسخهٔ جدید
        </button>
        <p className="mt-2 text-center text-[10px] leading-5" style={{ color: 'var(--tg-text-muted)' }}>
          اندروید پس از دانلود، تأیید امنیتی نصب را نمایش می‌دهد. اگر نصب خودکار شروع نشد، فایل دانلودشده را از اعلان یا پوشهٔ Downloads باز کنید.
        </p>
        <a href={update.releaseUrl} target="_blank" rel="noreferrer" className="mt-2 block text-center text-[10px] font-semibold" style={{ color: 'var(--tg-accent)' }}>
          مشاهدهٔ جزئیات انتشار
        </a>
      </div>
    </div>
  );
}
