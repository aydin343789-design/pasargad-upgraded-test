import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  Download,
  Flame,
  Globe2,
  Info,
  Link2,
  LoaderCircle,
  Power,
  Radar,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Sparkles,
  Sun,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  ARGO_CONFIG_URLS,
  buildTorrcSnippet,
  buildXrayJson,
  CLOUDFLARE_EDGE_CIDRS,
  DEFAULT_AETHER_SETTINGS,
  DEFAULT_SCAN_DOMAINS,
  DOH_RESOLVERS,
  expandCidrSample,
  extractShareLinks,
  GOOGLE_MIRROR_ROUTES,
  loadSavedCleanIps,
  probeEdgeHost,
  resolveOverDoH,
  saveCleanIps,
  SHIRO_BOOTSTRAP_CONFIG,
  validateAetherPeer,
  validateTorBridges,
  type AetherSettings,
  type CleanScanResult,
  type DohAnswer,
  type ParsedShareConfig,
  type ShiroMode,
  type TorTransport,
} from '../core/lmlRoutes';
import { LML_TELEGRAM_CHANNELS } from '../core/lmlChannels';
import { connectFetchConfigs, connectProbeRoutes, type ConnectRouteProbe } from '../core/connect';
import { cloudHealth, resolveCloud } from '../core/cloud';
import { toFaDigits } from '../core/encoding';
import type { AppSettings } from '../core/types';

type ShieldTab = 'engines' | 'scanner' | 'routes' | 'configs' | 'credits';
type ShieldEngine = 'aether' | 'shiro' | 'tor' | 'argo' | 'doh';

interface PasargadShieldProps {
  settings: AppSettings;
  relayLive: boolean;
  onAddTelegramChannel?: (username: string) => void;
  notify: (msg: string) => void;
}

const STORAGE_SHIELD_KEY = 'pasargad_shield_profile_v1';

interface SavedShieldProfile {
  engine: ShieldEngine;
  aether: AetherSettings;
  shiroMode: ShiroMode;
  shiroUseClean: boolean;
  cleanIpsText: string;
  customSni: string;
  torTransport: TorTransport;
  torBridges: string;
  argoMethod: 'public' | 'bridge' | 'falcon';
  chainMode: 'direct' | 'psiphon-via-xray' | 'xray-via-psiphon';
}

const DEFAULT_PROFILE: SavedShieldProfile = {
  engine: 'aether',
  aether: DEFAULT_AETHER_SETTINGS,
  shiroMode: 'strong',
  shiroUseClean: true,
  cleanIpsText: CLOUDFLARE_EDGE_CIDRS.slice(0, 4).join('\n'),
  customSni: 'www.cloudflare.com',
  torTransport: 'snowflake',
  torBridges: '',
  argoMethod: 'public',
  chainMode: 'direct',
};

function loadProfile(): SavedShieldProfile {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_SHIELD_KEY) || '{}') as Partial<SavedShieldProfile>;
    return { ...DEFAULT_PROFILE, ...raw, aether: { ...DEFAULT_AETHER_SETTINGS, ...(raw.aether || {}) } };
  } catch {
    return DEFAULT_PROFILE;
  }
}

const ENGINE_META: { id: ShieldEngine; title: string; subtitle: string; icon: typeof Shield }[] = [
  { id: 'aether', title: 'اتر (Aether)', subtitle: 'MASQUE · WARP', icon: Sparkles },
  { id: 'shiro', title: 'شیر و خورشید', subtitle: 'Psiphon · CDN', icon: Sun },
  { id: 'tor', title: 'تور (Tor)', subtitle: 'obfs4 · Snowflake', icon: Shield },
  { id: 'argo', title: 'آرگو (Argo)', subtitle: 'Public · Bridge', icon: Zap },
  { id: 'doh', title: 'DNS تمیز و فانوس', subtitle: 'DoH · Radiance', icon: Flame },
];

function downloadTextFile(filename: string, content: string, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function PasargadShield({ settings, relayLive, onAddTelegramChannel, notify }: PasargadShieldProps) {
  const cloud = resolveCloud(settings).url;
  const [tab, setTab] = useState<ShieldTab>('engines');
  const [profile, setProfile] = useState<SavedShieldProfile>(() => loadProfile());
  const [routeState, setRouteState] = useState<'idle' | 'probing' | 'verified'>('idle');
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState('00:00:00');
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [activeSummary, setActiveSummary] = useState('آماده برای آزمون و انتخاب بهترین مسیر');

  // DoH tester state
  const [dohDomain, setDohDomain] = useState('t.me');
  const [dohBusy, setDohBusy] = useState(false);
  const [dohResult, setDohResult] = useState<DohAnswer | null>(null);

  // Clean-IP scanner state
  const [scanTargets, setScanTargets] = useState(DEFAULT_SCAN_DOMAINS.join('\n'));
  const [scanCidrs, setScanCidrs] = useState(CLOUDFLARE_EDGE_CIDRS.slice(0, 4).join('\n'));
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });
  const [scanResults, setScanResults] = useState<CleanScanResult[]>(() => loadSavedCleanIps());
  const scanAbortRef = useRef<AbortController | null>(null);

  // Telegram & Relay route tester state
  const [routeProbing, setRouteProbing] = useState(false);
  const [telegramRoutes, setTelegramRoutes] = useState<ConnectRouteProbe[]>([]);
  const [relayHealth, setRelayHealth] = useState<{ ok: boolean; version?: string; latencyMs: number } | null>(null);

  // Config parser & 600-channel discovery state
  const [rawLinks, setRawLinks] = useState('');
  const [selectedConfigId, setSelectedConfigId] = useState<string | null>(null);
  const [channelQuery, setChannelQuery] = useState('');
  const [discoverBusy, setDiscoverBusy] = useState<string | null>(null);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_SHIELD_KEY, JSON.stringify(profile)); } catch { /* ignore */ }
  }, [profile]);

  useEffect(() => {
    if (!connectedAt) {
      setElapsed('00:00:00');
      return;
    }
    const timer = window.setInterval(() => {
      const sec = Math.max(0, Math.floor((Date.now() - connectedAt) / 1000));
      const h = String(Math.floor(sec / 3600)).padStart(2, '0');
      const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
      const s = String(sec % 60).padStart(2, '0');
      setElapsed(`${h}:${m}:${s}`);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [connectedAt]);

  useEffect(() => () => scanAbortRef.current?.abort(), []);

  const parsedConfigs = useMemo(() => extractShareLinks(rawLinks), [rawLinks]);
  const activeConfig: ParsedShareConfig | undefined = parsedConfigs.find((c) => c.id === selectedConfigId) || parsedConfigs[0];
  const xrayJson = useMemo(() => {
    if (!activeConfig) return '';
    return JSON.stringify(
      buildXrayJson(activeConfig, {
        upstreamSocksPort: profile.chainMode === 'xray-via-psiphon' ? 10818 : undefined,
      }),
      null,
      2,
    );
  }, [activeConfig, profile.chainMode]);

  const peerCheck = validateAetherPeer(profile.aether.peer, profile.aether.protocol);
  const torCheck = profile.torTransport === 'custom' ? validateTorBridges(profile.torBridges) : { ok: true, lines: [], error: undefined };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard?.writeText(text);
    notify(`${label} کپی شد.`);
  };

  const toggleShieldProbe = async () => {
    if (routeState === 'verified') {
      setRouteState('idle');
      setConnectedAt(null);
      setPingMs(null);
      setActiveSummary('مسیر انتخاب‌شده متوقف شد.');
      return;
    }
    setRouteState('probing');
    setActiveSummary('در حال آزمون DoH، رله و بهترین مسیر بدون فیلتر…');
    try {
      const t0 = performance.now();
      const [doh, health] = await Promise.all([
        resolveOverDoH('www.cloudflare.com'),
        cloud ? cloudHealth(cloud).catch(() => null) : Promise.resolve(null),
      ]);
      const rtt = Math.max(1, Math.round(doh.latencyMs || performance.now() - t0));
      setPingMs(rtt);
      setRelayHealth(health ? { ok: true, version: health.version, latencyMs: rtt } : { ok: false, latencyMs: rtt });
      setRouteState('verified');
      setConnectedAt(Date.now());
      const engineName = ENGINE_META.find((e) => e.id === profile.engine)?.title || profile.engine;
      setActiveSummary(
        doh.ok || health
          ? `مسیر تأیید شد (${engineName}${doh.resolver ? ` · ${doh.resolver}` : ''})`
          : 'پروفایل آماده است؛ پاسخ شبکه در مرورگر محدود شد.',
      );
      notify(doh.ok ? `مسیر با پینگ ${toFaDigits(rtt)}ms تأیید شد.` : 'پروفایل آماده و ذخیره شد.');
    } catch {
      setRouteState('idle');
      setActiveSummary('آزمون انجام نشد؛ اتصال اینترنت را بررسی کنید.');
    }
  };

  const runDohTest = async () => {
    setDohBusy(true);
    setDohResult(null);
    try {
      setDohResult(await resolveOverDoH(dohDomain));
    } finally {
      setDohBusy(false);
    }
  };

  const startCleanScan = async () => {
    if (scanning) return;
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanning(true);
    const domainList = scanTargets.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean).slice(0, 24);
    const cidrList = expandCidrSample(scanCidrs, 12);
    const total = domainList.length;
    setScanProgress({ done: 0, total });
    const collected: CleanScanResult[] = [];
    for (let i = 0; i < domainList.length; i += 1) {
      if (controller.signal.aborted) break;
      const res = await probeEdgeHost(domainList[i], controller.signal);
      if (res.ok) collected.push(res);
      setScanProgress({ done: i + 1, total });
      setScanResults([...collected].sort((a, b) => a.latencyMs - b.latencyMs));
    }
    if (cidrList.length && !controller.signal.aborted) {
      notify(`آزمون تمام شد؛ ${toFaDigits(collected.length)} میزبان تمیز و ${toFaDigits(cidrList.length)} نمونه IP از بازه‌های LML استخراج شد.`);
    }
    const sorted = [...collected].sort((a, b) => a.latencyMs - b.latencyMs);
    saveCleanIps(sorted);
    setScanResults(sorted);
    setScanning(false);
  };

  const probeAllRoutes = async () => {
    setRouteProbing(true);
    try {
      const t0 = performance.now();
      const [health, doh, tg] = await Promise.all([
        cloud ? cloudHealth(cloud).then((h) => ({ ok: Boolean(h), version: h?.version, latencyMs: Math.max(1, Math.round(performance.now() - t0)) })).catch(() => ({ ok: false, latencyMs: Math.max(1, Math.round(performance.now() - t0)) })) : Promise.resolve(null),
        resolveOverDoH('t.me'),
        cloud ? connectProbeRoutes(cloud, 'telegram').catch(() => null) : Promise.resolve(null),
      ]);
      setRelayHealth(health);
      setDohResult(doh);
      if (tg?.routes) setTelegramRoutes(tg.routes);
      notify(tg?.routes?.some((r) => r.ok) ? 'مسیرهای بدون فیلتر تلگرام آزمون و رتبه‌بندی شدند.' : 'آزمون رله و DoH انجام شد.');
    } finally {
      setRouteProbing(false);
    }
  };

  const discoverFromChannel = async (channelName: string) => {
    if (!cloud) {
      notify('رلهٔ Connect تنظیم نشده است.');
      return;
    }
    setDiscoverBusy(channelName);
    try {
      const res = await connectFetchConfigs(cloud, channelName);
      if (!res.links.length) {
        notify(`لینک معتبری در @${channelName} پیدا نشد.`);
        return;
      }
      const added = res.links.map((l) => l.raw).join('\n');
      setRawLinks((prev) => `${added}\n${prev}`.trim());
      notify(`${toFaDigits(res.links.length)} کانفیگ از @${channelName} (مسیر ${res.route || 'mirror'}) دریافت شد.`);
    } catch {
      notify(`دریافت از @${channelName} ممکن نشد (نسخهٔ تازهٔ worker را بررسی کنید).`);
    } finally {
      setDiscoverBusy(null);
    }
  };

  const filteredChannels = useMemo(() => {
    const q = channelQuery.trim().toLowerCase().replace(/^@/, '');
    const list = q ? LML_TELEGRAM_CHANNELS.filter((c) => c.toLowerCase().includes(q)) : LML_TELEGRAM_CHANNELS;
    return list.slice(0, 24);
  }, [channelQuery]);

  const exportCurrentProfile = () => {
    if (profile.engine === 'aether') {
      downloadTextFile('pasargad-aether-profile.json', JSON.stringify(profile.aether, null, 2));
      notify('پروفایل Aether دانلود شد.');
    } else if (profile.engine === 'shiro') {
      const payload = {
        ...SHIRO_BOOTSTRAP_CONFIG,
        mode: profile.shiroMode,
        useCleanProfile: profile.shiroUseClean,
        cdnCandidates: profile.cleanIpsText.split(/[\s,;]+/).filter(Boolean),
        sniNames: profile.customSni.split(/[\s,;]+/).filter(Boolean),
      };
      downloadTextFile('pasargad-shiro-psiphon.json', JSON.stringify(payload, null, 2));
      notify('پروفایل شیر و خورشید (Psiphon) دانلود شد.');
    } else if (profile.engine === 'tor') {
      downloadTextFile('pasargad-torrc.txt', buildTorrcSnippet(profile.torTransport, profile.torBridges), 'text/plain');
      notify('فایل torrc دانلود شد.');
    } else if (profile.engine === 'argo') {
      downloadTextFile('pasargad-argo-mirrors.json', JSON.stringify({ method: profile.argoMethod, mirrors: ARGO_CONFIG_URLS }, null, 2));
      notify('فهرست آینه‌های امضاشدهٔ Argo دانلود شد.');
    } else {
      downloadTextFile('pasargad-doh-resolvers.json', JSON.stringify({ resolvers: DOH_RESOLVERS }, null, 2));
      notify('پروفایل DNS تمیز (DoH) دانلود شد.');
    }
  };

  const ROUTE_NAMES: Record<string, string> = {
    'google-fronted': 'Google Fronted (t-me.translate.goog)',
    'google-translate': 'Google Translate مستقیم',
    'google-maps': 'Google Maps Front',
    'google-mail': 'Google Mail Front',
    'direct-tme': 'اتصال مستقیم t.me',
  };

  return (
    <main className="shield-page" dir="rtl">
      <div className="shield-wrap">
        <header className="shield-head">
          <div>
            <span className="shield-eyebrow"><ShieldCheck size={15} /> PASARGAD SHIELD · POWERED BY LML-VPN</span>
            <h1>سپر پاسارگاد و مسیرهای بدون فیلتر</h1>
            <p>مجموعهٔ کامل موتورهای LML-VPN (اتر، شیر و خورشید، تور، آرگو، DNS تمیز و Xray) به همراه اسکنر IP تمیز و مسیرهای آینه‌ای Google برای تلگرام — کاملاً هم‌خوان با طراحی پاسارگاد.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="pas-btn" onClick={() => void probeAllRoutes()} disabled={routeProbing}>
              <Activity size={16} className={routeProbing ? 'spin' : undefined} /> {routeProbing ? 'در حال آزمون…' : 'آزمون همهٔ مسیرها'}
            </button>
            <button type="button" className="pas-btn pas-btn-primary" onClick={exportCurrentProfile}>
              <Download size={16} /> خروجی پروفایل موتور
            </button>
          </div>
        </header>

        <div className="shield-note">
          <Info size={16} />
          <div>
            <strong>شفافیت فنی:</strong> مرورگرها اجازهٔ ساخت تونل سیستمی (TUN) یا اجرای مستقیم فایل‌های بومی (<code>tor.exe</code> / <code>xray.exe</code> / <code>aether.exe</code>) را ندارند.
            آزمون‌های <b>DoH</b>، <b>اسکن لبه‌های Cloudflare</b>، <b>مسیرهای بدون فیلتر تلگرام</b>، <b>رله‌های MQTT</b>، <b>پارس کانفیگ‌های VLESS/VMess/Trojan/SS</b> و <b>ساخت JSON/torrc آمادهٔ اجرا</b> همین‌جا کاملاً واقعی اجرا می‌شوند و خروجی مستقیم برای هسته‌های ویندوز و اندروید می‌سازند.
          </div>
        </div>

        <nav className="shield-tabs" aria-label="بخش‌های سپر پاسارگاد">
          {[
            { id: 'engines' as const, label: 'موتورهای اتصال', icon: Shield },
            { id: 'scanner' as const, label: 'اسکنر IP تمیز', icon: Radar },
            { id: 'routes' as const, label: 'مسیرهای تلگرام و رله', icon: Globe2 },
            { id: 'configs' as const, label: 'کانفیگ و ۶۰۰ کانال', icon: Server },
            { id: 'credits' as const, label: 'منابع و مجوزها', icon: Info },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`shield-tab ${tab === item.id ? 'is-active' : ''}`}
                onClick={() => setTab(item.id)}
              >
                <Icon size={15} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {tab === 'engines' && (
          <div className="shield-grid">
            <section className="shield-card shield-power-card">
              <div>
                <h2>مرکز اتصال و آزمون مسیر</h2>
                <p className="shield-sub">{activeSummary}</p>
              </div>
              <div className={`shield-orb-wrap ${routeState === 'verified' ? 'is-on' : routeState === 'probing' ? 'is-busy' : ''}`}>
                <div className="shield-ring" />
                <div className="shield-ring r2" />
                <button
                  type="button"
                  onClick={() => void toggleShieldProbe()}
                  className="shield-power-btn"
                  aria-label={routeState === 'verified' ? 'توقف آزمون مسیر' : 'آزمون و فعال‌سازی مسیر'}
                >
                  {routeState === 'probing' ? <LoaderCircle size={32} className="spin" /> : <Power size={34} />}
                </button>
              </div>
              <div className="shield-metrics">
                <div className="shield-metric">
                  <span>مدت بررسی</span>
                  <b dir="ltr">{elapsed}</b>
                </div>
                <div className="shield-metric">
                  <span>پینگ DoH</span>
                  <b dir="ltr">{pingMs ? `${pingMs} ms` : '—'}</b>
                </div>
                <div className="shield-metric">
                  <span>وضعیت رله MQTT</span>
                  <b>{relayLive ? 'متصل' : 'در انتظار'}</b>
                </div>
                <div className="shield-metric">
                  <span>IP/میزبان تمیز</span>
                  <b>{toFaDigits(scanResults.length)} مورد</b>
                </div>
              </div>
            </section>

            <section className="shield-card">
              <div className="shield-engines">
                {ENGINE_META.map((meta) => {
                  const Icon = meta.icon;
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      className={`shield-engine-btn ${profile.engine === meta.id ? 'is-active' : ''}`}
                      onClick={() => setProfile((p) => ({ ...p, engine: meta.id }))}
                    >
                      <span className="shield-engine-icon"><Icon size={17} /></span>
                      <span><strong>{meta.title}</strong><small dir="ltr">{meta.subtitle}</small></span>
                    </button>
                  );
                })}
              </div>

              {profile.engine === 'aether' && (
                <div>
                  <h3>پیکربندی اتر (Aether — MASQUE & WARP)</h3>
                  <p className="shield-sub">تمام گزینه‌های مجاز هستهٔ Aether v2 استخراج‌شده از LML-VPN به همراه اعتبارسنجی محدوده‌های Cloudflare WARP.</p>
                  <div className="shield-form-grid">
                    <label className="shield-field">پروتکل
                      <select value={profile.aether.protocol} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, protocol: e.target.value as AetherSettings['protocol'] } }))}>
                        <option value="auto">انتخاب هوشمند (Auto)</option>
                        <option value="masque">MASQUE (پیشنهادی)</option>
                        <option value="wireguard">WARP (WireGuard · UDP)</option>
                        <option value="gool">cool (Gool · آزمایشی)</option>
                        <option value="mim">MASQUE in MASQUE (دو لایه)</option>
                      </select>
                    </label>
                    <label className="shield-field">حمل MASQUE
                      <select value={profile.aether.transport} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, transport: e.target.value as AetherSettings['transport'] } }))}>
                        <option value="auto">خودکار (H2 سپس H3)</option>
                        <option value="h2">HTTP/2 · TCP</option>
                        <option value="h3">HTTP/3 · QUIC</option>
                      </select>
                    </label>
                    <label className="shield-field">حالت اتصال
                      <select value={profile.aether.mode} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, mode: e.target.value as AetherSettings['mode'] } }))}>
                        <option value="system">پراکسی سیستم</option>
                        <option value="proxy">فقط پراکسی محلی</option>
                        <option value="tun">تونل سیستم (آزمایشی)</option>
                      </select>
                    </label>
                    <label className="shield-field">حالت اسکن
                      <select value={profile.aether.scan} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, scan: e.target.value as AetherSettings['scan'] } }))}>
                        <option value="turbo">Turbo · سریع</option>
                        <option value="balanced">Balanced · متعادل</option>
                        <option value="thorough">Thorough · عمیق</option>
                        <option value="stealth">Stealth · آرام</option>
                        <option value="ironclad">Ironclad · آزمون داده</option>
                      </select>
                    </label>
                    <label className="shield-field">استتار ترافیک (Noise)
                      <select value={profile.aether.noise} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, noise: e.target.value as AetherSettings['noise'] } }))}>
                        <option value="gfw">GFW</option>
                        <option value="auto">پیش‌فرض هسته</option>
                        <option value="off">خاموش</option>
                        <option value="light">Light</option>
                        <option value="firewall">Firewall</option>
                        <option value="balanced">Balanced</option>
                        <option value="aggressive">Aggressive</option>
                      </select>
                    </label>
                    <label className="shield-field">دروازهٔ دستی (اختیاری)
                      <input
                        dir="ltr"
                        value={profile.aether.peer}
                        onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, peer: e.target.value } }))}
                        placeholder="162.159.192.1:2408"
                      />
                      <small style={{ color: peerCheck.valid ? 'var(--tg-green)' : 'var(--tg-danger)' }}>{peerCheck.message}</small>
                    </label>
                  </div>
                  <div className="shield-toggle-grid">
                    <label className="shield-toggle"><span><b>زنجیره اتر ← شیر و خورشید</b><small>Aether به‌عنوان ورودی Psiphon</small></span><input type="checkbox" checked={profile.aether.shiroChain} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, shiroChain: e.target.checked } }))} /></label>
                    <label className="shield-toggle"><span><b>اتصال مجدد سریع</b><small>استفاده از آخرین دروازهٔ موفق</small></span><input type="checkbox" checked={profile.aether.quickReconnect} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, quickReconnect: e.target.checked } }))} /></label>
                    <label className="shield-toggle"><span><b>Fragment برای H2</b><small>تکه‌تکه کردن TLS ClientHello</small></span><input type="checkbox" checked={profile.aether.fragment} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, fragment: e.target.checked } }))} /></label>
                    <label className="shield-toggle"><span><b>QUIC v2 / ECH</b><small>پشتیبانی HTTP/3 و ECH</small></span><input type="checkbox" checked={profile.aether.ech} onChange={(e) => setProfile((p) => ({ ...p, aether: { ...p.aether, ech: e.target.checked } }))} /></label>
                  </div>
                </div>
              )}

              {profile.engine === 'shiro' && (
                <div>
                  <h3>شیر و خورشید (Psiphon Core)</h3>
                  <p className="shield-sub">پیکربندی واقعی استخراج‌شده از <code>psiphon-default.json</code> در مخزن LML-VPN.</p>
                  <div className="shield-form-grid">
                    <label className="shield-field">حالت اتصال
                      <select value={profile.shiroMode} onChange={(e) => setProfile((p) => ({ ...p, shiroMode: e.target.value as ShiroMode }))}>
                        <option value="normal">عادی · همهٔ پروتکل‌ها</option>
                        <option value="strong">قوی · تلاش هم‌زمان بیشتر</option>
                        <option value="fronted">CDN · مسیرهای فرانت‌شده</option>
                        <option value="conduit">کاندوئیت · رله‌های Psiphon</option>
                      </select>
                    </label>
                    <label className="shield-field">نام‌های SNI سفارشی
                      <input dir="ltr" value={profile.customSni} onChange={(e) => setProfile((p) => ({ ...p, customSni: e.target.value }))} />
                    </label>
                  </div>
                  <label className="shield-field mt-3">IP یا بازهٔ CIDR لبهٔ CDN
                    <textarea dir="ltr" rows={4} value={profile.cleanIpsText} onChange={(e) => setProfile((p) => ({ ...p, cleanIpsText: e.target.value }))} />
                  </label>
                  <label className="shield-toggle mt-3">
                    <span><b>استفاده از پروفایل IP تمیز اسکن‌شده</b><small>نتیجهٔ اسکنر IP تمیز به این فهرست اضافه می‌شود.</small></span>
                    <input type="checkbox" checked={profile.shiroUseClean} onChange={(e) => setProfile((p) => ({ ...p, shiroUseClean: e.target.checked }))} />
                  </label>
                </div>
              )}

              {profile.engine === 'tor' && (
                <div>
                  <h3>تور (Tor · Pluggable Transports)</h3>
                  <p className="shield-sub">ساخت و اعتبارسنجی <code>torrc</code> با همان قواعد <code>tor-engine.cjs</code> در LML-VPN.</p>
                  <div className="shield-form-grid">
                    <label className="shield-field">نوع حمل (Transport)
                      <select value={profile.torTransport} onChange={(e) => setProfile((p) => ({ ...p, torTransport: e.target.value as TorTransport }))}>
                        <option value="snowflake">Snowflake (پیشنهادی)</option>
                        <option value="obfs4">obfs4</option>
                        <option value="webtunnel">WebTunnel</option>
                        <option value="meek_lite">meek_lite</option>
                        <option value="direct">مستقیم (بدون پل)</option>
                        <option value="custom">پل سفارشی</option>
                      </select>
                    </label>
                  </div>
                  {profile.torTransport === 'custom' && (
                    <label className="shield-field mt-3">خطوط پل Tor (حداکثر ۱۲ خط)
                      <textarea dir="ltr" rows={4} value={profile.torBridges} onChange={(e) => setProfile((p) => ({ ...p, torBridges: e.target.value }))} placeholder="obfs4 IP:PORT FINGERPRINT cert=... iat-mode=0" />
                      {!torCheck.ok && <small style={{ color: 'var(--tg-danger)' }}>{torCheck.error}</small>}
                    </label>
                  )}
                  <pre className="shield-code">{buildTorrcSnippet(profile.torTransport, profile.torBridges)}</pre>
                  <button type="button" className="pas-btn pas-btn-small mt-2" onClick={() => copyText(buildTorrcSnippet(profile.torTransport, profile.torBridges), 'پیکربندی torrc')}>
                    <Copy size={14} /> کپی torrc
                  </button>
                </div>
              )}

              {profile.engine === 'argo' && (
                <div>
                  <h3>آرگو (ArgoVPN Public Mirrors)</h3>
                  <p className="shield-sub">هر ۶ آینهٔ رسمی امضاشدهٔ استخراج‌شده از <code>argo-protocol.cjs</code> برای زمانی که یک منبع مسدود می‌شود.</p>
                  <div className="shield-form-grid">
                    <label className="shield-field">روش آرگو
                      <select value={profile.argoMethod} onChange={(e) => setProfile((p) => ({ ...p, argoMethod: e.target.value as SavedShieldProfile['argoMethod'] }))}>
                        <option value="public">Public (فهرست عمومی امضاشده)</option>
                        <option value="bridge">Bridge (پل اختصاصی)</option>
                        <option value="falcon">Falcon (پروتکل نام‌دامنه)</option>
                      </select>
                    </label>
                  </div>
                  <div className="shield-list">
                    {ARGO_CONFIG_URLS.map((url) => (
                      <div key={url} className="shield-row">
                        <span className="truncate text-[11px]" dir="ltr">{url}</span>
                        <button type="button" className="pas-btn pas-btn-small" onClick={() => copyText(url, 'نشانی آینهٔ آرگو')}><Copy size={13} /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {profile.engine === 'doh' && (
                <div>
                  <h3>DNS تمیز (DoH) و ابزار فانوس</h3>
                  <p className="shield-sub">آزمون زندهٔ رفع مسمومیت DNS از طریق سرورهای DoH استخراج‌شده از <code>clean-dns-proxy.cjs</code> (Cloudflare / Google / Quad9).</p>
                  <div className="flex flex-wrap gap-2 mt-3">
                    <input
                      value={dohDomain}
                      onChange={(e) => setDohDomain(e.target.value)}
                      dir="ltr"
                      placeholder="t.me / api.telegram.org / broker.emqx.io"
                      className="flex-1 min-w-[200px] border rounded-lg px-3 py-2 text-xs"
                      style={{ borderColor: 'var(--pas-line)', background: 'var(--tg-bg-secondary)' }}
                    />
                    <button type="button" className="pas-btn pas-btn-primary" onClick={() => void runDohTest()} disabled={dohBusy}>
                      {dohBusy ? <LoaderCircle size={15} className="spin" /> : <Zap size={15} />} استعلام DoH
                    </button>
                  </div>
                  {dohResult && (
                    <div className={`shield-row mt-3 ${dohResult.ok ? 'is-ok' : 'is-fail'}`}>
                      <div>
                        <strong>{dohResult.ok ? `پاسخ تمیز از ${dohResult.resolver}` : 'استعلام ناموفق'}</strong>
                        <div className="text-[11px] opacity-80" dir="ltr">
                          {dohResult.ok ? `${dohResult.ips.join(', ')} · TTL ${dohResult.ttl || '-'}s · ${dohResult.latencyMs}ms` : dohResult.error}
                        </div>
                      </div>
                      {dohResult.ok && <CheckCircle2 size={18} style={{ color: 'var(--tg-green)' }} />}
                    </div>
                  )}
                  <div className="shield-list">
                    {DOH_RESOLVERS.map((r) => (
                      <div key={r.id} className="shield-row">
                        <strong dir="ltr">{r.label}</strong>
                        <span className="shield-badge" dir="ltr">{r.ip}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'scanner' && (
          <section className="shield-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2>اسکنر زندهٔ لبه‌های تمیز Cloudflare (LML Scan)</h2>
                <p className="shield-sub">آزمون واقعی RTT از مرورگر با <code>/cdn-cgi/trace</code> و استعلام DoH + استخراج نمونهٔ IP از ۸ بازهٔ CIDR اصلی LML-VPN.</p>
              </div>
              <div className="flex gap-2">
                {scanning ? (
                  <button type="button" className="pas-btn" onClick={() => { scanAbortRef.current?.abort(); setScanning(false); }}>توقف</button>
                ) : (
                  <button type="button" className="pas-btn pas-btn-primary" onClick={() => void startCleanScan()}><Radar size={15} /> شروع اسکن</button>
                )}
                {scanResults.length > 0 && (
                  <button
                    type="button"
                    className="pas-btn"
                    onClick={() => {
                      const top = scanResults.slice(0, 10).map((r) => r.ip || r.host).join('\n');
                      setProfile((p) => ({ ...p, cleanIpsText: `${top}\n${p.cleanIpsText}`.trim() }));
                      notify('۱۰ نتیجهٔ برتر به پروفایل شیر و خورشید اضافه شد.');
                    }}
                  >اعمال ۱۰ تای برتر</button>
                )}
              </div>
            </div>
            <div className="shield-form-grid">
              <label className="shield-field">دامنه‌های لبه برای آزمون زنده
                <textarea dir="ltr" rows={4} value={scanTargets} onChange={(e) => setScanTargets(e.target.value)} />
              </label>
              <label className="shield-field">بازه‌های Cloudflare CIDR (استخراج‌شده از LML-VPN)
                <textarea dir="ltr" rows={4} value={scanCidrs} onChange={(e) => setScanCidrs(e.target.value)} />
              </label>
            </div>
            {scanProgress.total > 0 && (
              <div className="mt-3">
                <progress value={scanProgress.done} max={scanProgress.total} className="w-full" />
                <small className="block mt-1 opacity-75">آزموده‌شده: {toFaDigits(scanProgress.done)} از {toFaDigits(scanProgress.total)}</small>
              </div>
            )}
            <div className="shield-list">
              {scanResults.length === 0 ? (
                <p className="shield-sub">هنوز اسکن انجام نشده است. دکمهٔ «شروع اسکن» را بزنید.</p>
              ) : scanResults.map((row) => (
                <div key={`${row.host}-${row.ip}`} className={`shield-row ${row.ok ? 'is-ok' : 'is-fail'}`}>
                  <div className="min-w-0">
                    <strong dir="ltr">{row.host}</strong>
                    <div className="text-[11px] opacity-75" dir="ltr">{row.ip || 'DoH'} {row.colo ? `· COLO ${row.colo}` : ''}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="shield-badge ok" dir="ltr">{row.latencyMs} ms</span>
                    <button type="button" className="pas-btn pas-btn-small" onClick={() => copyText(row.ip || row.host, 'آدرس')}><Copy size={13} /></button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'routes' && (
          <section className="shield-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2>مسیرهای ارسال و دریافت بدون فیلتر تلگرام و پاسارگاد</h2>
                <p className="shield-sub">۱۰ مسیر Google Translate Fronting استخراج‌شده از <code>config-source.cjs</code> در LML-VPN به‌همراه رله‌های MQTT و سرویس Cloudflare.</p>
              </div>
              <button type="button" className="pas-btn pas-btn-primary" onClick={() => void probeAllRoutes()} disabled={routeProbing}>
                <RefreshCw size={15} className={routeProbing ? 'spin' : undefined} /> آزمون زندهٔ مسیرها
              </button>
            </div>
            <div className="shield-list">
              <div className={`shield-row ${relayLive ? 'is-ok' : ''}`}>
                <div><strong>رله‌های موازی MQTT (EMQX + HiveMQ + Mosquitto)</strong><div className="text-[11px] opacity-75" dir="ltr">wss://broker.emqx.io · wss://broker.hivemq.com · wss://test.mosquitto.org</div></div>
                <span className={`shield-badge ${relayLive ? 'ok' : 'warn'}`}>{relayLive ? 'متصل' : 'در حال اتصال'}</span>
              </div>
              {relayHealth && (
                <div className={`shield-row ${relayHealth.ok ? 'is-ok' : 'is-fail'}`}>
                  <div><strong>رلهٔ ابری Cloudflare (Connect + صندوق آفلاین + ربات)</strong><div className="text-[11px] opacity-75" dir="ltr">{cloud} {relayHealth.version ? `· v${relayHealth.version}` : ''}</div></div>
                  <span className={`shield-badge ${relayHealth.ok ? 'ok' : 'warn'}`} dir="ltr">{relayHealth.ok ? `${relayHealth.latencyMs} ms` : 'ناموفق'}</span>
                </div>
              )}
              {(telegramRoutes.length ? telegramRoutes : GOOGLE_MIRROR_ROUTES.map((r) => ({ id: r.id, ok: false, latencyMs: 0, error: 'آزمون نشده' }))).map((r) => (
                <div key={r.id} className={`shield-row ${r.latencyMs > 0 ? (r.ok ? 'is-ok' : 'is-fail') : ''}`}>
                  <div className="min-w-0">
                    <strong>{ROUTE_NAMES[r.id] || GOOGLE_MIRROR_ROUTES.find((g) => g.id === r.id)?.label || r.id}</strong>
                    <div className="text-[11px] opacity-75" dir="ltr">
                      {GOOGLE_MIRROR_ROUTES.find((g) => g.id === r.id)?.hostname || r.error || ''}
                    </div>
                  </div>
                  {r.latencyMs > 0 ? (
                    <span className={`shield-badge ${r.ok ? 'ok' : 'warn'}`} dir="ltr">
                      {r.ok ? <><CheckCircle2 size={12} /> {r.latencyMs} ms</> : <><XCircle size={12} /> ناموفق</>}
                    </span>
                  ) : (
                    <span className="shield-badge">آماده</span>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'configs' && (
          <div className="shield-grid">
            <section className="shield-card">
              <h2><Link2 size={16} className="inline ml-1" /> تجزیه و ساخت کانفیگ Xray</h2>
              <p className="shield-sub">لینک‌های <code>vless://</code>، <code>vmess://</code>، <code>trojan://</code> یا <code>ss://</code> را وارد کنید تا طبق قوانین <code>config-links.cjs</code> بررسی و به JSON آمادهٔ Xray تبدیل شوند.</p>
              <label className="shield-field mt-3">لینک‌های کانفیگ
                <textarea dir="ltr" rows={5} value={rawLinks} onChange={(e) => setRawLinks(e.target.value)} placeholder="vless://...&#10;vmess://...&#10;trojan://...&#10;ss://..." />
              </label>
              <label className="shield-field mt-3">حالت زنجیره (Chain Engine)
                <select value={profile.chainMode} onChange={(e) => setProfile((p) => ({ ...p, chainMode: e.target.value as SavedShieldProfile['chainMode'] }))}>
                  <option value="direct">مستقیم (فقط Xray)</option>
                  <option value="xray-via-psiphon">کانفیگ از مسیر شیر و خورشید (dialerProxy)</option>
                  <option value="psiphon-via-xray">شیر و خورشید از مسیر کانفیگ</option>
                </select>
              </label>
              {parsedConfigs.length > 0 && (
                <>
                  <div className="shield-list">
                    {parsedConfigs.map((cfg) => (
                      <button
                        key={cfg.id}
                        type="button"
                        onClick={() => setSelectedConfigId(cfg.id)}
                        className={`shield-row text-right cursor-pointer ${activeConfig?.id === cfg.id ? 'is-ok' : ''}`}
                      >
                        <div className="min-w-0">
                          <strong dir="ltr">{cfg.scheme.toUpperCase()} · {cfg.address}:{cfg.port}</strong>
                          <div className="text-[11px] opacity-75">{cfg.remark || `${cfg.network} / ${cfg.security}`}</div>
                        </div>
                        <span className="shield-badge">{cfg.security}</span>
                      </button>
                    ))}
                  </div>
                  <pre className="shield-code">{xrayJson}</pre>
                  <div className="flex gap-2 mt-2">
                    <button type="button" className="pas-btn pas-btn-small" onClick={() => copyText(xrayJson, 'کانفیگ Xray')}><Copy size={13} /> کپی JSON</button>
                    <button type="button" className="pas-btn pas-btn-small" onClick={() => downloadTextFile('pasargad-xray-config.json', xrayJson)}><Download size={13} /> دانلود JSON</button>
                  </div>
                </>
              )}
            </section>

            <section className="shield-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2>بانک ۶۰۰ کانال عمومی LML-VPN</h2>
                  <p className="shield-sub">کشف لینک کانفیگ بدون فیلترشکن از مسیر آینهٔ Google یا افزودن کانال به «گفتگوها».</p>
                </div>
                <div className="connect-search-box">
                  <Search size={14} />
                  <input value={channelQuery} onChange={(e) => setChannelQuery(e.target.value)} placeholder="جستجو…" dir="ltr" />
                </div>
              </div>
              <div className="shield-list">
                {filteredChannels.map((name) => (
                  <div key={name} className="shield-row">
                    <span dir="ltr" className="font-semibold text-xs">@{name}</span>
                    <div className="flex gap-1.5">
                      <button type="button" className="pas-btn pas-btn-small" disabled={discoverBusy === name} onClick={() => void discoverFromChannel(name)}>
                        {discoverBusy === name ? <LoaderCircle size={12} className="spin" /> : <Zap size={12} />} استخراج
                      </button>
                      {onAddTelegramChannel && (
                        <button type="button" className="pas-btn pas-btn-small" onClick={() => onAddTelegramChannel(name)}>افزودن به چت</button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab === 'credits' && (
          <section className="shield-card">
            <h2>منابع، پروژه‌های همراه و مجوزها</h2>
            <p className="shield-sub">کپی کامل ماژول‌های مرجع، مجوزها و مستندات مخزن LML-VPN در پوشهٔ <code>external/lml-vpn/</code> پروژه نگهداری شده است (GPL-3.0-or-later).</p>
            <div className="shield-list">
              {[
                ['LML-VPN', 'nukesamp-crypto/LML-VPN — معماری موتورهای اتصال، Google Mirror Fronting، DoH و بانک ۶۰۰ کانال عمومی', 'GPL-3.0+'],
                ['TheFeed (TeleMirror)', 'استخراج پست‌های عمومی تلگرام از طریق Google Translate بدون نیاز به توکن یا فیلترشکن', 'MIT'],
                ['Aether Core', 'پروتکل‌های MASQUE / WireGuard / Gool / MiM و تنظیمات پیشرفتهٔ استتار ترافیک', 'AGPL-3.0'],
                ['Psiphon (شیر و خورشید)', 'پیکربندی bootstrap و حالت‌های فرانت‌شده CDN و کاندوئیت', 'GPL-3.0'],
                ['Tor & Lyrebird', 'پشتیبانی obfs4، Snowflake، WebTunnel و meek_lite', 'BSD-3'],
                ['Xray-core', 'پشتیبانی لینک‌های VLESS / VMess / Trojan / Shadowsocks و زنجیرهٔ dialerProxy', 'MPL-2.0'],
                ['ArgoVPN (Interoperability)', 'فهرست ۶ آینهٔ عمومی امضاشده برای مسیرهای جایگزین', 'Public'],
                ['SenPaiScanner / LML Scan', 'بازه‌های Cloudflare CIDR و روش آزمون تأخیر و COLO', 'MIT'],
                ['Lantern / Radiance', 'مرجع کلاینت Go و کنترلر مستقل', 'Apache-2.0'],
              ].map(([name, desc, license]) => (
                <div key={name} className="shield-row">
                  <div>
                    <strong>{name}</strong>
                    <div className="text-[11px] opacity-80">{desc}</div>
                  </div>
                  <span className="shield-badge" dir="ltr">{license}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
