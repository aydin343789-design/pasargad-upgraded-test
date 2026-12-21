import React from 'react';
import { BookOpen, Check, Copy, ExternalLink, MessageCircle, X } from 'lucide-react';

const PASARGAD_INVITE = 'https://localhost/?j=uvnqhq3r';
const TELEGRAM_URL = 'https://t.me/AYDIN_SAIDI_PYTHON';

export const HelpContactModal: React.FC<{
  mode: 'help' | 'contact' | null;
  onClose: () => void;
}> = ({ mode, onClose }) => {
  const [copied, setCopied] = React.useState('');
  if (!mode) return null;
  const copy = async (value: string, key: string) => {
    try { await navigator.clipboard?.writeText(value); setCopied(key); window.setTimeout(() => setCopied(''), 1800); } catch { /* clipboard unavailable */ }
  };
  const open = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" style={{ backgroundColor: 'var(--tg-overlay)' }} onClick={onClose}>
      <section className="w-full max-w-xl max-h-[90vh] overflow-hidden rounded-3xl border shadow-2xl" style={{ backgroundColor: 'var(--tg-modal-bg)', borderColor: 'var(--tg-border)' }} dir="rtl" onClick={(e) => e.stopPropagation()}>
        <header className="px-5 py-4 flex items-center justify-between border-b" style={{ borderColor: 'var(--tg-border)' }}>
          <div className="flex items-center gap-2 font-bold"><span style={{ color: 'var(--tg-accent)' }}>{mode === 'help' ? <BookOpen size={19} /> : <MessageCircle size={19} />}</span>{mode === 'help' ? 'آموزش پاسارگاد' : 'تماس با سازنده'}</div>
          <button type="button" className="p-2 rounded-full cursor-pointer hover:bg-[var(--tg-bg-hover)]" onClick={onClose} aria-label="بستن"><X size={18} /></button>
        </header>
        <div className="p-5 overflow-y-auto tg-scroll space-y-4 text-xs leading-7">
          {mode === 'help' ? <>
            <div className="p-3 rounded-2xl" style={{ backgroundColor: 'var(--tg-accent-soft)', color: 'var(--tg-text)' }}><b>شروع سریع:</b> هویت شما روی همین دستگاه ساخته و در vault رمزگذاری‌شده نگه‌داری می‌شود. برای آزمایش واقعی، از منوی سه‌خط «پروفایل و لینک دعوت» را باز کنید و لینک خود را به مخاطب بدهید.</div>
            {[
              ['گفتگوها', 'گفتگوی خصوصی، گروه‌ها، کانال‌ها و پیام‌های ذخیره‌شده در این صفحه هستند. با دکمهٔ مداد می‌توانید مخاطب، گروه یا کانال جدید بسازید. پوشهٔ کانال‌ها برای دسترسی سریع به کانال‌های داخلی و کانال‌های عمومی Connect است.'],
              ['مخاطبین و لینک دعوت', 'از «مخاطبین / افزودن» کد یا QR را وارد کنید. برای ارتباط نزدیک، هر دو گوشی باید روی یک Wi‑Fi یا هات‌اسپات باشند و کد شبکهٔ مش را ردوبدل کنند.'],
              ['کانال‌های عمومی تلگرام / Connect', 'در بخش Connect شناسهٔ عمومی کانال را وارد کنید یا از بانک ۶۰۰ کانال LML-VPN انتخاب کنید. دریافت پست‌ها، آلبوم‌ها، ویدئوها و مشخصات فایل بدون فیلترشکن از مسیرهای آینه‌ای Google انجام می‌شود و کانال مستقیم در صفحهٔ گفتگوها قرار می‌گیرد.'],
              ['سپر پاسارگاد / VPN (LML-VPN)', 'در بخش مستقل «سپر / VPN» موتورهای اتر (MASQUE/WARP)، شیر و خورشید (Psiphon)، تور، آرگو، DNS تمیز (DoH)، اسکنر IP تمیز Cloudflare، سازندهٔ کانفیگ Xray (VLESS/VMess/Trojan/SS) و آزمون مسیرهای بدون فیلتر تلگرام یکجا در دسترس هستند.'],
              ['ربات‌ها', 'در تنظیمات → ربات‌ها، برای تلگرام، روبیکا و بله جداگانه توکن و Chat ID وارد کنید. پاسارگاد بدون سرور واسط مستقیم به API رسمی همان پلتفرم وصل میشود و برای هرکدام یک چت جداگانه در گفتگوها وجود دارد.'],
              ['اعلان، رسانه و حریم خصوصی', 'رسانه‌های خصوصی در vault محلی رمزگذاری می‌شوند. برای اعلان کامل در APK محدودیت WebView وجود دارد؛ اعلان‌های درون‌برنامه‌ای فعال هستند. توکن ربات داخل vault است و در Git یا APK قرار نمی‌گیرد.'],
              ['شبکهٔ مش و کوروش بزرگ', 'شبکهٔ مش برای انتقال محلی پیام و رسانه بین دستگاه‌های جفت‌شده است. کوروش بزرگ فضای انتشار عمومی ریلز و استوری است و با گفتگوهای خصوصی تفاوت دارد.'],
              ['پشتیبان و قفل', 'در تنظیمات → داده می‌توانید پشتیبان رمزگذاری‌شده بگیرید. رمز vault را فراموش نکنید؛ بازیابی بدون رمز ممکن نیست.'],
            ].map(([title, text]) => <article key={title}><h3 className="font-bold text-sm" style={{ color: 'var(--tg-text)' }}>{title}</h3><p style={{ color: 'var(--tg-text-secondary)' }}>{text}</p></article>)}
          </> : <>
            <div className="flex flex-col items-center gap-3 text-center"><img src="/images/aydin-telegram-qr.png" alt="QR تلگرام آیدین" className="w-52 h-auto rounded-2xl border" style={{ borderColor: 'var(--tg-border)' }} /><b className="text-base">آیدین — سازندهٔ پاسارگاد</b><span dir="ltr" style={{ color: 'var(--tg-text-secondary)' }}>@AYDIN_SAIDI_PYTHON</span></div>
            <ContactRow label="تلگرام سازنده" value={TELEGRAM_URL} copied={copied === 'telegram'} onCopy={() => void copy(TELEGRAM_URL, 'telegram')} onOpen={() => open(TELEGRAM_URL)} />
            <ContactRow label="لینک دعوت پاسارگاد آیدین" value={PASARGAD_INVITE} copied={copied === 'pasargad'} onCopy={() => void copy(PASARGAD_INVITE, 'pasargad')} onOpen={() => open(PASARGAD_INVITE)} />
            <p style={{ color: 'var(--tg-text-secondary)' }}>برای تماس سریع، QR بالا را با دوربین تلگرام اسکن کنید یا روی دکمهٔ بازکردن تلگرام بزنید.</p>
          </>}
        </div>
      </section>
    </div>
  );
};

function ContactRow({ label, value, copied, onCopy, onOpen }: { label: string; value: string; copied: boolean; onCopy: () => void; onOpen: () => void }) {
  return <div className="p-3 rounded-2xl border space-y-2" style={{ borderColor: 'var(--tg-border)' }}><b>{label}</b><div className="flex gap-2 items-center"><span dir="ltr" className="flex-1 min-w-0 break-all text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>{value}</span><button type="button" className="p-2 rounded-lg cursor-pointer hover:bg-[var(--tg-bg-hover)]" onClick={onCopy} aria-label="کپی">{copied ? <Check size={15} /> : <Copy size={15} />}</button><button type="button" className="p-2 rounded-lg cursor-pointer hover:bg-[var(--tg-bg-hover)]" onClick={onOpen} aria-label="باز کردن"><ExternalLink size={15} /></button></div></div>;
}
