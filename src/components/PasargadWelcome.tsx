import { useState } from 'react';
import { ArrowLeft, LockKeyhole } from 'lucide-react';
import { generateIdentity } from '../core/crypto';
import type { LocalIdentity } from '../core/types';
import { BrandLogo } from './Brand';

export function Onboarding({ isolatedMode, onComplete }: { isolatedMode: boolean; onComplete: (identity: LocalIdentity) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const identity = generateIdentity(name.trim() || 'کاربر پاسارگاد');
      onComplete(identity);
    } catch (reason) {
      console.error('[Pasargad] onboarding failed', reason);
      setBusy(false);
      setError('ساخت هویت روی این دستگاه انجام نشد. لطفاً دوباره تلاش کنید؛ اگر مشکل ادامه داشت، Chrome را به‌روز و صفحه را دوباره باز کنید.');
    }
  };

  return (
    <main className="pas-welcome" dir="rtl">
      <header className="pas-welcome-header">
        <div className="pas-welcome-mark"><BrandLogo size={49} /><div><strong>پاسارگاد</strong><span dir="ltr">PASARGAD</span></div></div>
        <span className="pas-welcome-private"><LockKeyhole size={15} /> بدون شمارهٔ تلفن</span>
      </header>
      <div className="pas-welcome-body">
        <div className="pas-welcome-kicker"><span /> پیام‌رسان و رسانهٔ شخصی</div>
        <h1>پاسارگاد<span>.</span></h1>
        <p>{isolatedMode ? 'برای این دستگاه یک هویت مستقل بسازید.' : 'گفتگو، حتی بدون اینترنت. و جایی برای روایت‌های شما در کورش بزرگ.'}</p>
        <form className="pas-welcome-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <label htmlFor="pasargad-name">نام نمایشی</label>
          <div className="pas-welcome-entry">
            <input id="pasargad-name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={44} placeholder="نام خود را وارد کنید" autoComplete="nickname" />
            <button type="submit" disabled={busy}>{busy ? 'در حال ورود…' : 'ورود به پاسارگاد'}<ArrowLeft size={17} /></button>
          </div>
          {error && <p role="alert" className="pas-welcome-error">{error}</p>}
          <small>نام و هویت شما روی همین دستگاه نگه‌داری می‌شود.</small>
        </form>
      </div>
      <footer className="pas-welcome-foot"><span dir="ltr">PASARGAD MESSENGER</span><span>گفتگوهای نزدیک، روایت‌های تازه</span></footer>
    </main>
  );
}
