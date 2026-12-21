import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, CheckCircle2, Globe2, LoaderCircle, Plus, Radio, RefreshCw, Search, ShieldCheck, XCircle } from 'lucide-react';
import {
  connectAddChannel,
  connectListSnapshot,
  connectProbeRoutes,
  type ConnectChannel,
  type ConnectPostsByChannel,
  type ConnectRouteProbe,
  type ConnectStatus,
} from '../core/connect';
import { resolveCloud } from '../core/cloud';
import { LML_TELEGRAM_CHANNELS } from '../core/lmlChannels';
import { GOOGLE_MIRROR_ROUTES } from '../core/lmlRoutes';
import { toFaDigits } from '../core/encoding';
import type { AppSettings, LocalIdentity } from '../core/types';

interface ConnectPanelProps {
  identity: LocalIdentity;
  settings: AppSettings;
  notify: (message: string) => void;
  onSnapshot: (channels: ConnectChannel[], posts: ConnectPostsByChannel) => void;
  onAdded: () => void;
}

const ROUTE_LABELS: Record<string, string> = {
  'google-fronted': 'Google Fronted (t-me.translate.goog)',
  'google-translate': 'Google Translate مستقیم',
  'google-maps': 'Google Maps Front',
  'google-mail': 'Google Mail Front',
  'direct-tme': 'اتصال مستقیم t.me',
  'configured-ingest': 'سرویس MTProto / Ingest',
  'telegram-public-fallback': 'آینهٔ چندمسیره LML-VPN',
};

export function ConnectPanel({ identity, settings, notify, onSnapshot, onAdded }: ConnectPanelProps) {
  const cloud = resolveCloud(settings).url;
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [workerOutdated, setWorkerOutdated] = useState(false);
  const [workerVersion, setWorkerVersion] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [routes, setRoutes] = useState<ConnectRouteProbe[]>([]);
  const [channelQuery, setChannelQuery] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!cloud) return;
    setLoading(true);
    setError('');
    try {
      const snapshot = await connectListSnapshot(cloud);
      setStatus(snapshot.status);
      setWorkerOutdated(Boolean(snapshot.workerOutdated));
      setWorkerVersion(snapshot.workerVersion || '');
      onSnapshot(snapshot.channels, snapshot.posts);
    } catch (e) {
      setError((e as Error).message || 'اتصال به Connect ممکن نشد.');
    } finally {
      setLoading(false);
    }
  }, [cloud, onSnapshot]);

  useEffect(() => { void refresh(); }, [refresh]);

  const probeRoutes = async () => {
    if (!cloud || probing) return;
    setProbing(true);
    setError('');
    try {
      const res = await connectProbeRoutes(cloud, username.trim().replace(/^@/, '') || 'telegram');
      setRoutes(res.routes || []);
      const best = res.routes.find((r) => r.ok);
      notify(best ? `بهترین مسیر بدون فیلتر: ${ROUTE_LABELS[best.id] || best.id} (${toFaDigits(best.latencyMs)}ms)` : 'فعلاً هیچ مسیری پاسخ نداد.');
    } catch {
      setError('آزمون مسیرهای چندگانه در رلهٔ فعلی در دسترس نیست (نسخهٔ تازهٔ worker را منتشر کنید).');
    } finally {
      setProbing(false);
    }
  };

  const submitUsername = async (raw: string) => {
    const value = raw.trim().replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{4,64}$/.test(value)) {
      setError('شناسهٔ عمومی کانال را مانند @example_channel وارد کنید.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await connectAddChannel(cloud, identity, value);
      setUsername('');
      await refresh();
      notify(`کانال @${value} به پاسارگاد اضافه شد و در صفحهٔ گفتگوها قرار گرفت.`);
      onAdded();
    } catch (e) {
      setError((e as Error).message || 'افزودن کانال انجام نشد.');
    } finally {
      setBusy(false);
    }
  };

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    void submitUsername(username);
  };

  const suggestedChannels = useMemo(() => {
    const q = channelQuery.trim().toLowerCase().replace(/^@/, '');
    const list = q
      ? LML_TELEGRAM_CHANNELS.filter((name) => name.toLowerCase().includes(q))
      : LML_TELEGRAM_CHANNELS;
    return list.slice(0, 18);
  }, [channelQuery]);

  const bestRoute = routes.find((r) => r.ok);

  return (
    <main className="connect-page" dir="rtl">
      <header className="connect-hero">
        <div>
          <span className="connect-eyebrow"><Radio size={15} /> PASARGAD CONNECT · LML-VPN MULTI-ROUTE</span>
          <h1>افزودن کانال عمومی تلگرام</h1>
          <p>شناسهٔ کانال را وارد کنید. دریافت پست‌ها، عکس‌ها، آلبوم‌ها، ویدئوها و مشخصات فایل بدون نیاز به فیلترشکن از مسیرهای Google Translate Fronting و رله انجام می‌شود و کانال مستقیم در صفحهٔ «گفتگوها» باز می‌شود.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="pas-btn" type="button" onClick={() => void probeRoutes()} disabled={probing || !cloud}>
            <Activity size={16} className={probing ? 'spin' : undefined} /> {probing ? 'در حال آزمون…' : 'آزمون مسیرها'}
          </button>
          <button className="pas-btn" type="button" onClick={() => void refresh()} disabled={loading || busy}>
            <RefreshCw size={16} className={loading ? 'spin' : undefined} /> تازه‌سازی
          </button>
        </div>
      </header>

      <section className={`connect-status ${status?.enabled ? 'is-ready' : 'is-off'}`}>
        <strong>
          <ShieldCheck size={15} className="inline ml-1" />
          {status?.enabled ? `دریافت چندمسیره فعال است (${ROUTE_LABELS[status.source] || status.source})` : 'منبع دریافت هنوز تنظیم نشده است'}
        </strong>
        <span>
          {bestRoute
            ? `سریع‌ترین مسیر آزمایش‌شده: ${ROUTE_LABELS[bestRoute.id] || bestRoute.id} — تأخیر ${toFaDigits(bestRoute.latencyMs)} میلی‌ثانیه`
            : `${toFaDigits(GOOGLE_MIRROR_ROUTES.length)} مسیر آینهٔ Google استخراج‌شده از LML-VPN آمادهٔ جایگزینی خودکار در رله هستند.`}
        </span>
      </section>

      <form className="connect-add" onSubmit={add}>
        <div className="flex-1">
          <label htmlFor="connect-channel">افزودن کانال عمومی</label>
          <input
            id="connect-channel"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="@channel_username"
            dir="ltr"
            autoComplete="off"
          />
        </div>
        <button className="pas-btn pas-btn-primary" type="submit" disabled={busy || !cloud}>
          {busy ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />} افزودن به پاسارگاد
        </button>
      </form>

      {workerOutdated && (
        <section className="connect-status" role="status">
          <strong>نسخهٔ رلهٔ ابری قدیمی است ({workerVersion || '1.1.0-connect'})</strong>
          <span>
            اصلاح متن‌ها (حذف <code dir="ltr">\n\n</code> و کاراکترهای خراب) و نمایش عکس پروفایل‌ها هم‌اکنون در اپ فعال است،
            اما برای استخراج کامل ویدئوها با تصویر بندانگشتی، مدت زمان، پخش بدون فیلترشکن (<code dir="ltr">/api/v1/connect/media</code>)
            و آزمون مسیرهای LML-VPN، نسخهٔ جدید <code dir="ltr">cloudflare/worker/index.js</code> (نسخهٔ <code dir="ltr">1.3.0</code>) را با
            دستور <code dir="ltr">cd cloudflare &amp;&amp; npx wrangler deploy</code> منتشر کنید.
          </span>
        </section>
      )}
      {error && <p className="connect-error" role="alert">{error}</p>}
      {loading && <p className="connect-error" role="status"><LoaderCircle className="spin inline ml-1" size={15} /> در حال به‌روزرسانی اطلاعات…</p>}

      {routes.length > 0 && (
        <section className="connect-channel" aria-label="نتیجه آزمون مسیرهای بدون فیلتر">
          <div className="connect-channel-head">
            <div>
              <h2>وضعیت زندهٔ مسیرهای بدون فیلتر (LML-VPN)</h2>
              <small>مرتب‌شده بر اساس کمترین تأخیر — خودکار بهترین مسیر انتخاب می‌شود.</small>
            </div>
          </div>
          <div className="connect-routes-grid">
            {routes.map((route) => (
              <div key={route.id} className={`connect-route-chip ${route.ok ? 'is-ok' : 'is-fail'}`}>
                {route.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                <div className="min-w-0 flex-1">
                  <strong>{ROUTE_LABELS[route.id] || route.id}</strong>
                  <small dir="ltr">{route.ok ? `${route.latencyMs} ms` : route.error || 'ناموفق'}</small>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="connect-channel" aria-label="بانک ۶۰۰ کانال عمومی LML-VPN">
        <div className="connect-channel-head">
          <div>
            <h2><Globe2 size={16} className="inline ml-1" /> بانک {toFaDigits(LML_TELEGRAM_CHANNELS.length)} کانال عمومی (استخراج‌شده از LML-VPN)</h2>
            <small>با زدن روی هر کانال، مستقیم به صفحهٔ «گفتگوها» اضافه می‌شود.</small>
          </div>
          <div className="connect-search-box">
            <Search size={14} />
            <input
              value={channelQuery}
              onChange={(e) => setChannelQuery(e.target.value)}
              placeholder="جستجو در ۶۰۰ کانال…"
              dir="ltr"
            />
          </div>
        </div>
        <div className="connect-suggest-grid">
          {suggestedChannels.map((name) => (
            <button
              key={name}
              type="button"
              disabled={busy}
              onClick={() => void submitUsername(name)}
              className="connect-suggest-chip"
            >
              <span dir="ltr">@{name}</span>
              <Plus size={13} />
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}
