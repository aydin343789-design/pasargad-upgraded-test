import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowDownToLine, ClipboardPaste, Copy, Link2, LoaderCircle, MessageCircle, Network, QrCode, Radio, X } from 'lucide-react';
import { formatBytesFa, toFaDigits } from '../core/encoding';
import type { LanMesh, MeshSnapshot } from '../core/lanMesh';
import type { ContactCard } from '../core/types';
import { Avatar } from './Avatar';

export function MeshPanel({ open, controller, snapshot, only, forward, initialCode, onOnly, onForward, onClose, onContact, notify }: {
  open: boolean;
  controller: LanMesh | null;
  snapshot: MeshSnapshot;
  only: boolean;
  forward: boolean;
  initialCode: string;
  onOnly: (value: boolean) => void;
  onForward: (value: boolean) => void;
  onClose: () => void;
  onContact: (contact: ContactCard) => void;
  notify: (message: string) => void;
}) {
  const [input, setInput] = useState('');
  const [issued, setIssued] = useState<{ token: string; kind: 'offer' | 'answer' } | null>(null);
  const [qr, setQr] = useState('');
  const [showQr, setShowQr] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const connected = snapshot.peers.filter((peer) => peer.state === 'connected');

  useEffect(() => { if (initialCode) setInput(initialCode); }, [initialCode]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open, onClose]);

  useEffect(() => {
    setQr('');
    if (!showQr || !issued) return;
    let alive = true;
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = `mesh=${issued.token}`;
    QRCode.toDataURL(url.toString(), { width: 340, margin: 4, errorCorrectionLevel: 'L' }).then((src) => {
      if (alive) setQr(src);
    }).catch(() => { if (alive) setError('کد برای QR طولانی است. آن را کپی کنید یا به صورت فایل بفرستید.'); });
    return () => { alive = false; };
  }, [issued, showQr]);

  if (!open) return null;

  const action = async (create: boolean) => {
    if (!controller || working) return;
    setWorking(true);
    setError('');
    setShowQr(false);
    if (create) setIssued(null);
    try {
      if (create) setIssued({ token: await controller.offer(), kind: 'offer' });
      else {
        const response = await controller.applyCode(input);
        setInput('');
        if (response.type === 'answer') setIssued({ token: response.token, kind: 'answer' });
        else { setIssued(null); notify('پاسخ ثبت شد. منتظر برقراری اتصال بمانید.'); }
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'اتصال انجام نشد. دوباره تلاش کنید.'); }
    finally { setWorking(false); }
  };

  return (
    <div className="pas-overlay" onClick={onClose}>
      <section className="pas-dialog mesh-dialog anim-modal" role="dialog" aria-modal="true" aria-labelledby="mesh-title" onClick={(e) => e.stopPropagation()}>
        <header className="pas-dialog-head"><div className="pas-icon-title"><Network size={21} /><div><h2 id="mesh-title">شبکهٔ مش</h2><p>ارتباط محلی بدون اینترنت</p></div></div><button type="button" className="pas-icon" onClick={onClose} aria-label="بستن شبکه مش"><X size={20} /></button></header>
        <div className="pas-dialog-body mesh-body">
          <div className="mesh-state"><div className="mesh-orbit"><Radio size={21} /></div><div><strong>{connected.length ? `${toFaDigits(connected.length)} دستگاه متصل` : snapshot.pending ? 'در انتظار تکمیل اتصال' : 'برای اتصال محلی آماده است'}</strong><p>هر دو دستگاه به یک وای‌فای یا هات‌اسپات وصل باشند.</p></div><span className={connected.length ? 'pas-live-dot is-live' : 'pas-live-dot'} /></div>
          <div className="mesh-steps">
            <div><span>۱</span><p>روی دستگاه اول «ساخت کد اتصال» را بزنید.</p></div>
            <div><span>۲</span><p>کد را روی دستگاه دوم وارد کنید و کد پاسخ را بگیرید.</p></div>
            <div><span>۳</span><p>پاسخ را روی دستگاه اول وارد کنید تا مسیر باز شود.</p></div>
          </div>
          <button type="button" className="pas-btn pas-btn-primary w-full" disabled={!controller || working} onClick={() => { void action(true); }}>
            {working ? <LoaderCircle className="animate-spin" size={17} /> : <Link2 size={17} />} ساخت کد اتصال
          </button>
          {issued && (
            <div className="mesh-codebox">
              <div className="flex items-center justify-between gap-2"><strong>{issued.kind === 'offer' ? 'کد دعوت محلی' : 'کد پاسخ برای دستگاه اول'}</strong><small>معتبر تا ۸ دقیقه</small></div>
              <textarea dir="ltr" rows={2} readOnly value={issued.token} aria-label="کد ساخته‌شده" onFocus={(e) => e.currentTarget.select()} />
              <div className="flex flex-wrap gap-2">
                <button type="button" className="pas-btn pas-btn-small" onClick={() => navigator.clipboard.writeText(issued.token).then(() => notify('کد کپی شد.')).catch(() => { setError('کد را از کادر بالا دستی کپی کنید.'); })}><Copy size={15} /> کپی</button>
                <button type="button" className="pas-btn pas-btn-small" onClick={() => setShowQr((value) => !value)}><QrCode size={15} /> کد تصویری</button>
                <button type="button" className="pas-btn pas-btn-small" onClick={() => {
                  const url = URL.createObjectURL(new Blob([issued.token], { type: 'text/plain' }));
                  const a = document.createElement('a'); a.href = url; a.download = `pasargad-${issued.kind}.txt`; a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 30_000);
                }}><ArrowDownToLine size={15} /> فایل کد</button>
              </div>
              {showQr && qr && <img className="mesh-qr" src={qr} alt="کد تصویری اتصال مش" />}
            </div>
          )}
          <form className="mesh-pair-form" onSubmit={(e) => { e.preventDefault(); void action(false); }}>
            <label htmlFor="mesh-input">کد دعوت یا پاسخ دستگاه دیگر</label>
            <textarea id="mesh-input" dir="ltr" rows={2} value={input} onChange={(e) => setInput(e.currentTarget.value)} placeholder="PGM1.…" maxLength={28_000} />
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className="pas-btn" disabled={!controller || working || !input.trim()}>ثبت کد</button>
              <button type="button" className="pas-btn" onClick={() => navigator.clipboard.readText().then(setInput).catch(() => setError('کد را در کادر جای‌گذاری کنید.'))}><ClipboardPaste size={15} /> چسباندن</button>
              <label className="pas-text-button cursor-pointer">ورود فایل<input className="sr-only" type="file" accept=".txt,text/plain" onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file && file.size < 28_000) void file.text().then(setInput); }} /></label>
            </div>
          </form>
          {error && <p className="pas-error" role="alert">{error}</p>}
          {snapshot.transfer && <div className="mesh-progress" role="status"><span>{snapshot.transfer.direction === 'out' ? 'ارسال محلی' : 'دریافت محلی'} · {formatBytesFa(snapshot.transfer.bytes)} از {formatBytesFa(snapshot.transfer.total)}</span><progress value={snapshot.transfer.bytes} max={snapshot.transfer.total} /></div>}
          {snapshot.peers.length > 0 && <div className="mesh-peers" aria-label="دستگاه‌های مش">
            {snapshot.peers.map((peer) => <div key={peer.id} className="mesh-peer"><Avatar name={peer.card.displayName} color={peer.card.avatarColor} size="sm" /><div><strong>{peer.card.displayName}</strong><small>{peer.state === 'connected' ? 'متصل' : peer.state === 'disconnected' ? 'قطع موقت' : 'در حال اتصال'}</small></div>
              {peer.state === 'connected' && <button type="button" className="pas-icon" aria-label={`گفتگو با ${peer.card.displayName}`} onClick={() => onContact(peer.card)}><MessageCircle size={17} /></button>}
              <button type="button" className="pas-icon" aria-label={`قطع اتصال ${peer.card.displayName}`} onClick={() => controller?.disconnect(peer.id)}><X size={17} /></button>
            </div>)}
          </div>}
          <label className="mesh-toggle"><span><strong>فقط شبکهٔ محلی</strong><small>رله‌های اینترنتی خاموش می‌شوند.</small></span><input type="checkbox" checked={only} onChange={(e) => onOnly(e.currentTarget.checked)} /></label>
          <label className="mesh-toggle"><span><strong>کمک به رساندن پیام‌ها</strong><small>بسته‌های مش را حداکثر ۴۸ ساعت نگه می‌دارد و در اتصال بعدی منتقل می‌کند.</small></span><input type="checkbox" checked={forward} onChange={(e) => onForward(e.currentTarget.checked)} /></label>
        </div>
      </section>
    </div>
  );
}