/**
 * Extracted & adapted from LML-VPN (GPL-3.0-or-later) for Pasargad.
 * Sources:
 *  - desktop/lib/config-source.cjs (Google Translate fronting routes for Telegram)
 *  - desktop/lib/clean-dns-proxy.cjs (DoH clean DNS resolvers)
 *  - desktop/lib/fast-scanner.cjs (Cloudflare clean-IP CIDR ranges & probing)
 *  - desktop/lib/config-links.cjs (VLESS/VMess/Trojan/SS parser & Xray builder)
 *  - desktop/lib/aether-options.cjs (Aether MASQUE/WARP allowlists & defaults)
 *  - desktop/lib/argo-protocol.cjs (ArgoVPN signed public mirror list)
 *  - desktop/lib/tor-engine.cjs (Tor pluggable transports & bridge validation)
 *  - desktop/resources/bin/psiphon-default.json (Shiro / Psiphon bootstrap spec)
 */

export interface GoogleMirrorRoute {
  id: string;
  label: string;
  hostname: string;
  servername: string;
  description: string;
}

export const GOOGLE_MIRROR_HOST = 't-me.translate.goog';
export const GOOGLE_MIRROR_QUERY = '?_x_tr_sl=auto&_x_tr_tl=en&_x_tr_hl=en&_x_tr_pto=wapp';

export const GOOGLE_MIRROR_ROUTES: readonly GoogleMirrorRoute[] = [
  { id: 'fronted', label: 'Google Fronted (اصلی)', hostname: 'www.google.com', servername: 'www.google.com', description: 'مسیر اصلی LML-VPN با Host: t-me.translate.goog' },
  { id: 'translate', label: 'Google Translate مستقیم', hostname: 't-me.translate.goog', servername: 't-me.translate.goog', description: 'اتصال مستقیم به پروکسی ترجمه گوگل' },
  { id: 'edge38', label: 'Google Edge 38', hostname: '216.239.38.120', servername: 'www.google.com', description: 'آی‌پی لبه گوگل بدون وابستگی به DNS محلی' },
  { id: 'edge32', label: 'Google Edge 32', hostname: '216.239.32.120', servername: 'www.google.com', description: 'لبه جایگزین گوگل (مسیر دوم)' },
  { id: 'edge34', label: 'Google Edge 34', hostname: '216.239.34.120', servername: 'www.google.com', description: 'لبه جایگزین گوگل (مسیر سوم)' },
  { id: 'edge36', label: 'Google Edge 36', hostname: '216.239.36.120', servername: 'www.google.com', description: 'لبه جایگزین گوگل (مسیر چهارم)' },
  { id: 'maps', label: 'Google Maps Front', hostname: 'maps.google.com', servername: 'maps.google.com', description: 'عبور از دامنه maps.google.com' },
  { id: 'edgeMaps', label: 'Edge + Maps SNI', hostname: '216.239.38.120', servername: 'maps.google.com', description: 'ترکیب آی‌پی لبه با SNI نقشه گوگل' },
  { id: 'mail', label: 'Google Mail Front', hostname: 'mail.google.com', servername: 'mail.google.com', description: 'عبور از دامنه mail.google.com' },
  { id: 'edgeMail', label: 'Edge + Mail SNI', hostname: '216.239.38.120', servername: 'mail.google.com', description: 'ترکیب آی‌پی لبه با SNI ایمیل گوگل' },
] as const;

export interface DohResolver {
  id: string;
  label: string;
  url: string;
  ip: string;
  servername: string;
}

export const DOH_RESOLVERS: readonly DohResolver[] = [
  { id: 'cf-1', label: 'Cloudflare 1.1.1.1', url: 'https://cloudflare-dns.com/dns-query', ip: '1.1.1.1', servername: 'cloudflare-dns.com' },
  { id: 'cf-2', label: 'Cloudflare 1.0.0.1', url: 'https://one.one.one.one/dns-query', ip: '1.0.0.1', servername: 'one.one.one.one' },
  { id: 'google', label: 'Google DNS 8.8.8.8', url: 'https://dns.google/resolve', ip: '8.8.8.8', servername: 'dns.google' },
  { id: 'quad9', label: 'Quad9 9.9.9.9', url: 'https://dns.quad9.net:5053/dns-query', ip: '9.9.9.9', servername: 'dns.quad9.net' },
] as const;

export interface DohAnswer {
  ok: boolean;
  domain: string;
  resolver: string;
  ips: string[];
  ttl?: number;
  latencyMs: number;
  error?: string;
}

const dohCache = new Map<string, { data: DohAnswer; at: number }>();
const DOH_CACHE_TTL = 60_000;

export async function resolveOverDoH(domain: string, resolverId?: string, timeoutMs = 4500): Promise<DohAnswer> {
  const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/\.$/, '');
  if (!clean || !/^[a-z0-9.-]+$/i.test(clean)) {
    return { ok: false, domain: clean, resolver: '', ips: [], latencyMs: 0, error: 'نام دامنه معتبر نیست.' };
  }
  const cacheKey = `${resolverId || 'auto'}:${clean}`;
  const hit = dohCache.get(cacheKey);
  if (hit && Date.now() - hit.at < DOH_CACHE_TTL) return hit.data;

  const list = resolverId ? DOH_RESOLVERS.filter((r) => r.id === resolverId) : DOH_RESOLVERS;
  let lastError = 'هیچ سرویس DoH پاسخ نداد.';
  for (const resolver of list) {
    const start = performance.now();
    try {
      const separator = resolver.url.includes('?') ? '&' : '?';
      const target = `${resolver.url}${separator}name=${encodeURIComponent(clean)}&type=A`;
      const response = await fetch(target, {
        headers: { Accept: 'application/dns-json' },
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      if (!response.ok) {
        lastError = `HTTP ${response.status} از ${resolver.label}`;
        continue;
      }
      const json = (await response.json()) as { Answer?: Array<{ type: number; data: string; TTL?: number }> };
      const aRecords = (json.Answer || []).filter((item) => item.type === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(item.data));
      const ips = [...new Set(aRecords.map((item) => item.data))];
      const data: DohAnswer = {
        ok: ips.length > 0,
        domain: clean,
        resolver: resolver.label,
        ips,
        ttl: aRecords[0]?.TTL,
        latencyMs,
        ...(ips.length ? {} : { error: 'رکورد IPv4 یافت نشد.' }),
      };
      if (data.ok) {
        dohCache.set(cacheKey, { data, at: Date.now() });
        return data;
      }
      lastError = data.error || lastError;
    } catch {
      lastError = `عدم دسترسی یا CORS روی ${resolver.label}`;
    }
  }
  return { ok: false, domain: clean, resolver: list[0]?.label || '', ips: [], latencyMs: 0, error: lastError };
}

// =====================================================
// Cloudflare Clean-IP Scanner ranges (from LML fast-scanner.cjs)
// =====================================================
export const CLOUDFLARE_EDGE_CIDRS: readonly string[] = [
  '104.16.0.0/12',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '162.158.0.0/15',
  '188.114.96.0/20',
  '190.93.240.0/20',
  '198.41.128.0/17',
  '162.159.0.0/16',
] as const;

export const DEFAULT_SCAN_DOMAINS: readonly string[] = [
  'www.cloudflare.com',
  'speed.cloudflare.com',
  'cdnjs.cloudflare.com',
  'api.cloudflare.com',
  'workers.dev',
  'pages.dev',
  'discord.com',
  'cdn.discordapp.com',
] as const;

export const CLEAN_IPS_STORAGE_KEY = 'pasargad_clean_ips_v1';

export interface CleanScanResult {
  host: string;
  ip?: string;
  latencyMs: number;
  colo?: string;
  source: 'doh-seed' | 'edge-trace' | 'custom-target';
  testedAt: number;
  ok: boolean;
}

export function loadSavedCleanIps(): CleanScanResult[] {
  try {
    const raw = localStorage.getItem(CLEAN_IPS_STORAGE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as CleanScanResult[];
    return Array.isArray(list) ? list.filter((r) => r && r.host && Number.isFinite(r.latencyMs)) : [];
  } catch {
    return [];
  }
}

export function saveCleanIps(results: CleanScanResult[]) {
  try {
    localStorage.setItem(CLEAN_IPS_STORAGE_KEY, JSON.stringify(results.slice(0, 200)));
  } catch { /* ignore storage limit */ }
}

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0);
}

function intToIp(num: number): string {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

export function isPublicIpv4(ip: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  const parts = ip.split('.').map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

export function expandCidrSample(input: string, maxSamples = 24): string[] {
  const out: string[] = [];
  const items = input.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    if (out.length >= maxSamples) break;
    if (item.includes('/')) {
      const [host, bitsStr] = item.split('/');
      const bits = Number(bitsStr);
      if (!isPublicIpv4(host) || !Number.isInteger(bits) || bits < 8 || bits > 32) continue;
      const size = Math.min(2 ** (32 - bits), 256);
      const base = (ipToInt(host) & (~(size - 1) >>> 0)) >>> 0;
      const step = Math.max(1, Math.floor(size / Math.min(6, maxSamples - out.length)));
      for (let i = 1; i < size && out.length < maxSamples; i += step) {
        const candidate = intToIp((base + i) >>> 0);
        if (isPublicIpv4(candidate)) out.push(candidate);
      }
    } else if (isPublicIpv4(item)) {
      out.push(item);
    }
  }
  return [...new Set(out)];
}

/**
 * Browser-safe clean edge probe: measures real HTTPS RTT via Cloudflare trace /
 * DoH resolution. Raw TCP/SNI spoofing to arbitrary IPs requires a native helper
 * (Android/Windows), which the exported profile handles cleanly.
 */
export async function probeEdgeHost(domain: string, signal?: AbortSignal): Promise<CleanScanResult> {
  const started = performance.now();
  try {
    const doh = await resolveOverDoH(domain, undefined, 3500);
    const ip = doh.ips[0];
    let latencyMs = doh.latencyMs;
    let colo = '';

    // Check Cloudflare trace if it's a CF-fronted host to measure real HTTPS RTT + COLO
    if (/cloudflare|workers\.dev|pages\.dev/i.test(domain)) {
      const t0 = performance.now();
      try {
        const res = await fetch(`https://${domain}/cdn-cgi/trace`, {
          credentials: 'omit',
          cache: 'no-store',
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3500)]) : AbortSignal.timeout(3500),
        });
        if (res.ok) {
          const text = await res.text();
          latencyMs = Math.max(1, Math.round(performance.now() - t0));
          const coloMatch = /^colo=([A-Z]{3})/m.exec(text);
          if (coloMatch) colo = coloMatch[1];
        }
      } catch {
        // Keep DoH result if trace is CORS-restricted
      }
    }

    return {
      host: domain,
      ip,
      latencyMs: latencyMs || Math.max(1, Math.round(performance.now() - started)),
      colo,
      source: 'edge-trace',
      testedAt: Date.now(),
      ok: Boolean(ip || colo),
    };
  } catch {
    return { host: domain, latencyMs: 0, source: 'edge-trace', testedAt: Date.now(), ok: false };
  }
}

// =====================================================
// ArgoVPN public mirror list (from LML argo-protocol.cjs)
// =====================================================
export const ARGO_CONFIG_URLS: readonly string[] = [
  'https://s3.amazonaws.com/argovpn/browse/data6.br',
  'https://akeptumbesnow.com/repo6',
  'https://api.github.com/repos/legend-wizard/browse/contents/data6.br?ref=main',
  'https://raw.githubusercontent.com/legend-wizard/browse/refs/heads/main/data6.br',
  'https://cdn.jsdelivr.net/gh/legend-wizard/browse@main/data6.br',
  'https://raw.githack.com/legend-wizard/browse/main/data6.br',
] as const;

// =====================================================
// Aether MASQUE / WireGuard options (from LML aether-options.cjs)
// =====================================================
export type AetherProtocol = 'auto' | 'masque' | 'wireguard' | 'gool' | 'mim';
export type AetherTransport = 'auto' | 'h2' | 'h3';
export type AetherMode = 'system' | 'proxy' | 'tun';
export type AetherScanMode = 'turbo' | 'balanced' | 'thorough' | 'stealth' | 'ironclad';
export type AetherNoise = 'auto' | 'off' | 'light' | 'firewall' | 'balanced' | 'gfw' | 'aggressive';
export type AetherPerformance = 'auto' | 'low' | 'medium' | 'high';
export type AetherIpMode = 'v4' | 'v6' | 'dual';

export interface AetherSettings {
  protocol: AetherProtocol;
  transport: AetherTransport;
  mode: AetherMode;
  scan: AetherScanMode;
  noise: AetherNoise;
  performance: AetherPerformance;
  ip: AetherIpMode;
  quickReconnect: boolean;
  fragment: boolean;
  quicV2: boolean;
  ech: boolean;
  shiroChain: boolean;
  mtu: number;
  peer: string;
  socksPort: number;
  httpPort: number;
}

export const DEFAULT_AETHER_SETTINGS: AetherSettings = {
  protocol: 'masque',
  transport: 'auto',
  mode: 'system',
  scan: 'turbo',
  noise: 'gfw',
  performance: 'auto',
  ip: 'dual',
  quickReconnect: true,
  fragment: false,
  quicV2: true,
  ech: false,
  shiroChain: false,
  mtu: 0,
  peer: '',
  socksPort: 0,
  httpPort: 0,
};

export const MASQUE_PORTS = new Set([443, 500, 1701, 4500, 4443, 8443, 8095]);
export const WG_PORTS = new Set([
  2408, 500, 1701, 4500, 854, 859, 864, 878, 880, 890, 891, 894, 903, 908, 928, 934, 939, 942, 943, 945,
  946, 955, 968, 987, 988, 1002, 1010, 1014, 1018, 1070, 1074, 1180, 1387, 1843, 2371, 2506, 3138, 3476,
  3581, 3854, 4177, 4198, 4233, 5279, 5956, 7103, 7152, 7156, 7281, 7559, 8319, 8742, 8854, 8886,
]);

export function validateAetherPeer(value: string, protocol: AetherProtocol): { valid: boolean; message: string } {
  if (!value.trim()) return { valid: true, message: 'خودکار' };
  if (protocol === 'auto') return { valid: false, message: 'در حالت هوشمند، دروازهٔ دستی باید خالی باشد.' };
  const match = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}):(\d{1,5})$/.exec(value.trim());
  if (!match) return { valid: false, message: 'قالب صحیح: IP:PORT مانند 162.159.192.1:2408' };
  const ip = match[1];
  const port = Number(match[2]);
  const [a, b, c] = ip.split('.').map(Number);
  const wg = protocol === 'wireguard' || protocol === 'gool';
  if (!(wg ? WG_PORTS : MASQUE_PORTS).has(port)) {
    return { valid: false, message: `پورت ${port} در محدودهٔ مجاز پروتکل ${protocol} نیست.` };
  }
  const okIp = wg
    ? (a === 162 && b === 159 && [192, 193, 195].includes(c)) || (a === 188 && b === 114 && [96, 97, 98, 99].includes(c))
    : (a === 162 && b === 159 && [36, 46, 192, 193, 195, 196, 197, 198, 204].includes(c)) || (a === 172 && b === 65 && c === 251) || (a === 188 && b === 114 && [96, 97, 98, 99].includes(c));
  return okIp
    ? { valid: true, message: 'دروازه در محدودهٔ مجاز Cloudflare WARP است.' }
    : { valid: false, message: 'آی‌پی در محدوده‌های مجاز MASQUE/WireGuard قرار ندارد.' };
}

// =====================================================
// Shiro / Psiphon bootstrap defaults (from psiphon-default.json)
// =====================================================
export type ShiroMode = 'normal' | 'strong' | 'fronted' | 'conduit';

export const SHIRO_BOOTSTRAP_CONFIG = {
  PropagationChannelId: '2C595532AC17D0E6',
  SponsorId: '1BC527D3D09985CF',
  ClientVersion: '158',
  ClientPlatform: 'Pasargad_Shield',
  UseIndistinguishableTLS: true,
  TunnelPoolSize: 1,
  EmitDiagnosticNotices: false,
  EmitServerAlerts: true,
  FrontedMeekCDNScanUseBuiltInSpec: true,
  RemoteServerListURL: 'https://s3.amazonaws.com/psiphon/web/jvnk-2cyd-mp4h/server_list_compressed',
  ObfuscatedServerListRootURL: 'https://s3.amazonaws.com/psiphon/web/jvnk-2cyd-mp4h/osl',
} as const;

// =====================================================
// Tor transports & bridge validation (from tor-engine.cjs)
// =====================================================
export type TorTransport = 'snowflake' | 'obfs4' | 'webtunnel' | 'meek_lite' | 'direct' | 'custom';

export function validateTorBridges(text: string): { ok: boolean; lines: string[]; error?: string } {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  if (!lines.length) return { ok: false, lines: [], error: 'حداقل یک خط پل Tor وارد کنید.' };
  if (lines.length > 12) return { ok: false, lines: [], error: 'حداکثر ۱۲ خط پل مجاز است.' };
  const allowed = new Set(['snowflake', 'obfs4', 'webtunnel', 'meek_lite']);
  for (const line of lines) {
    const clean = line.replace(/^Bridge\s+/i, '');
    const kind = clean.split(/\s+/)[0]?.toLowerCase() || '';
    if (!allowed.has(kind)) {
      return { ok: false, lines: [], error: `نوع پل «${kind || '?'}» پشتیبانی نمی‌شود (obfs4, snowflake, webtunnel, meek_lite).` };
    }
    if (/[^\x20-\x7e]/.test(clean) || clean.length > 1800) {
      return { ok: false, lines: [], error: 'نویسهٔ نامعتبر یا خط بیش از حد طولانی در پل Tor.' };
    }
  }
  return { ok: true, lines: lines.map((l) => (l.toLowerCase().startsWith('bridge ') ? l : `Bridge ${l}`)) };
}

export function buildTorrcSnippet(transport: TorTransport, customBridges = ''): string {
  const header = [
    '# Generated by Pasargad Shield (LML-VPN Tor profile)',
    'SocksPort 127.0.0.1:9050',
    'ClientOnly 1',
    'AvoidDiskWrites 1',
  ];
  if (transport === 'direct') return header.join('\n');
  if (transport === 'custom') {
    const check = validateTorBridges(customBridges);
    return [...header, 'UseBridges 1', 'ClientTransportPlugin obfs4,snowflake,webtunnel,meek_lite exec lyrebird', ...(check.ok ? check.lines : ['# (خطای اعتبارسنجی پل‌ها)'])].join('\n');
  }
  const map: Record<Exclude<TorTransport, 'direct' | 'custom'>, string> = {
    snowflake: 'ClientTransportPlugin snowflake exec lyrebird -url https://snowflake-broker.torproject.net/ -front cdn.sstatic.net -ice stun:stun.l.google.com:19302',
    obfs4: 'ClientTransportPlugin obfs4 exec lyrebird',
    webtunnel: 'ClientTransportPlugin webtunnel exec lyrebird',
    meek_lite: 'ClientTransportPlugin meek_lite exec lyrebird',
  };
  return [...header, 'UseBridges 1', map[transport], '# پل فعال را از @GetBridgesBot یا bridges.torproject.org اضافه کنید.'].join('\n');
}

// =====================================================
// Share-link parser & Xray JSON builder (from LML config-links.cjs)
// =====================================================
export type ShareScheme = 'vless' | 'vmess' | 'trojan' | 'ss';

export interface ParsedShareConfig {
  id: string;
  scheme: ShareScheme;
  address: string;
  port: number;
  user: string;
  secret: string;
  remark: string;
  network: string;
  security: 'none' | 'tls' | 'reality';
  host: string;
  path: string;
  service: string;
  authority: string;
  mode: string;
  header: string;
  sni: string;
  fp: string;
  alpn: string;
  pbk: string;
  sid: string;
  spx: string;
  insecure: boolean;
  flow: string;
  alterId: number;
  vmessSecurity: string;
  vlessEncryption: string;
  raw: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SS_CIPHERS = new Set([
  'aes-128-gcm', 'aes-256-gcm', 'chacha20-poly1305', 'xchacha20-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'none', 'plain',
]);

function safeDecode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function decodeBase64Utf8(input: string): string {
  const clean = input.replace(/-/g, '+').replace(/_/g, '/').trim();
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function quickId(raw: string): string {
  let h1 = 0xdeadbeef ^ raw.length;
  let h2 = 0x41c6ce57 ^ raw.length;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function qv(q: URLSearchParams, ...keys: string[]) {
  for (const k of keys) {
    const v = q.get(k);
    if (v !== null && v !== '') return v.trim().slice(0, 1024);
  }
  return '';
}

function safeHostBrowser(host: string): string {
  const clean = host.replace(/^\[|\]$/g, '').trim();
  if (!clean || clean.length > 253 || /[\s/\\@?#]/.test(clean)) throw new Error('آدرس سرور نامعتبر است.');
  const lower = clean.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.localhost')) {
    throw new Error('آدرس محلی مجاز نیست.');
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean) && !isPublicIpv4(clean)) {
    throw new Error('آدرس IP خصوصی مجاز نیست.');
  }
  return clean;
}

export function parseShareLink(rawInput: string): ParsedShareConfig {
  const raw = rawInput.trim();
  if (!raw || raw.length > 8192) throw new Error('لینک بسیار طولانی یا خالی است.');
  const scheme = raw.split('://')[0]?.toLowerCase() as ShareScheme;
  if (!['vless', 'vmess', 'trojan', 'ss'].includes(scheme)) throw new Error('پروتکل پشتیبانی نمی‌شود (vless / vmess / trojan / ss).');

  let address = '';
  let port = 443;
  let user = '';
  let secret = '';
  let remark = '';
  let q = new URLSearchParams();
  let vm: Record<string, any> = {};

  if (scheme === 'vmess' && !raw.slice(8).includes('@')) {
    const body = raw.slice(8).split('#')[0];
    try { vm = JSON.parse(decodeBase64Utf8(body)); } catch { throw new Error('لینک VMess معتبر نیست.'); }
    address = safeHostBrowser(String(vm.add || ''));
    port = Number(vm.port || 443);
    user = String(vm.id || '');
    remark = String(vm.ps || safeDecode(raw.split('#')[1] || '')).slice(0, 120);
    for (const [k, v] of Object.entries(vm)) {
      if (typeof v === 'string' || typeof v === 'number') q.set(k, String(v));
    }
  } else if (scheme === 'ss') {
    let rest = raw.slice(5);
    const hashIdx = rest.indexOf('#');
    if (hashIdx >= 0) {
      remark = safeDecode(rest.slice(hashIdx + 1)).slice(0, 120);
      rest = rest.slice(0, hashIdx);
    }
    const qIdx = rest.indexOf('?');
    if (qIdx >= 0) {
      q = new URLSearchParams(rest.slice(qIdx + 1));
      rest = rest.slice(0, qIdx);
    }
    if (!rest.includes('@')) rest = decodeBase64Utf8(rest);
    const at = rest.lastIndexOf('@');
    if (at < 0) throw new Error('لینک Shadowsocks معتبر نیست.');
    let creds = safeDecode(rest.slice(0, at));
    if (!creds.includes(':')) creds = decodeBase64Utf8(creds);
    const cut = creds.indexOf(':');
    if (cut <= 0) throw new Error('رمز Shadowsocks معتبر نیست.');
    user = creds.slice(0, cut).toLowerCase();
    secret = creds.slice(cut + 1);
    const u = new URL(`https://x@${rest.slice(at + 1)}`);
    address = safeHostBrowser(u.hostname);
    port = Number(u.port || 443);
    if (!SS_CIPHERS.has(user) || !secret) throw new Error('رمزنگاری Shadowsocks پشتیبانی نمی‌شود.');
  } else {
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error('ساختار لینک معتبر نیست.'); }
    address = safeHostBrowser(u.hostname);
    port = Number(u.port || 443);
    user = safeDecode(u.username);
    secret = safeDecode(u.password);
    remark = safeDecode(u.hash.slice(1)).slice(0, 120);
    q = u.searchParams;
    if (secret) user += `:${secret}`;
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('پورت نامعتبر است.');
  if (['vless', 'vmess'].includes(scheme) && !UUID_RE.test(user)) throw new Error('شناسهٔ UUID معتبر نیست.');

  const network = (scheme === 'vmess' && vm.net ? String(vm.net) : (qv(q, 'type', 'net') || 'tcp'))
    .toLowerCase()
    .replace('websocket', 'ws')
    .replace('splithttp', 'xhttp');
  let securityRaw = ((scheme === 'vmess' && Object.keys(vm).length ? String(vm.tls || 'none') : qv(q, 'security', 'tls')) || (scheme === 'trojan' ? 'tls' : 'none')).toLowerCase();
  if (securityRaw === '' || securityRaw === 'false' || securityRaw === '0') securityRaw = 'none';
  if (!['none', 'tls', 'reality'].includes(securityRaw)) throw new Error('نوع امنیت پشتیبانی نمی‌شود.');
  const security = securityRaw as 'none' | 'tls' | 'reality';
  if (security === 'reality' && !qv(q, 'pbk', 'publicKey')) throw new Error('کلید عمومی Reality موجود نیست.');

  return {
    id: quickId(raw),
    scheme,
    address,
    port,
    user,
    secret,
    remark,
    network,
    security,
    host: qv(q, 'host'),
    path: qv(q, 'path') || '/',
    service: qv(q, 'serviceName', 'service', 'path'),
    authority: qv(q, 'authority'),
    mode: qv(q, 'mode'),
    header: qv(q, 'headerType', 'header'),
    sni: qv(q, 'sni', 'serverName') || qv(q, 'host') || address,
    fp: qv(q, 'fp', 'fingerprint'),
    alpn: qv(q, 'alpn'),
    pbk: qv(q, 'pbk', 'publicKey'),
    sid: qv(q, 'sid', 'shortId'),
    spx: qv(q, 'spx', 'spiderX'),
    insecure: ['1', 'true'].includes(qv(q, 'allowInsecure', 'insecure').toLowerCase()),
    flow: qv(q, 'flow'),
    alterId: Number(qv(q, 'aid', 'alterId') || 0),
    vmessSecurity: qv(q, 'scy', 'encryption') || 'auto',
    vlessEncryption: qv(q, 'encryption') || 'none',
    raw,
  };
}

export function extractShareLinks(text: string): ParsedShareConfig[] {
  const matches = text.match(/(?:vless|vmess|trojan|ss):\/\/[^\s<>"'`\\]+/gi) || [];
  const seen = new Set<string>();
  const out: ParsedShareConfig[] = [];
  for (let raw of matches.slice(0, 300)) {
    raw = raw.replace(/[),;]+$/, '');
    try {
      const parsed = parseShareLink(raw);
      if (!seen.has(parsed.id)) {
        seen.add(parsed.id);
        out.push(parsed);
      }
    } catch { /* skip malformed candidates */ }
  }
  return out;
}

export function buildXrayJson(
  config: ParsedShareConfig,
  options: { httpPort?: number; socksPort?: number; upstreamSocksPort?: number } = {},
) {
  const httpPort = options.httpPort || 10809;
  const socksPort = options.socksPort || 10808;
  let settings: Record<string, unknown>;
  if (config.scheme === 'vless') {
    settings = { vnext: [{ address: config.address, port: config.port, users: [{ id: config.user, encryption: config.vlessEncryption, ...(config.flow ? { flow: config.flow } : {}) }] }] };
  } else if (config.scheme === 'vmess') {
    settings = { vnext: [{ address: config.address, port: config.port, users: [{ id: config.user, alterId: config.alterId, security: config.vmessSecurity }] }] };
  } else if (config.scheme === 'trojan') {
    settings = { servers: [{ address: config.address, port: config.port, password: config.user }] };
  } else {
    settings = { servers: [{ address: config.address, port: config.port, method: config.user, password: config.secret }] };
  }

  const stream: Record<string, any> = { network: config.network, security: config.security };
  if (['tcp', 'raw'].includes(config.network) && config.header === 'http') {
    stream[config.network === 'raw' ? 'rawSettings' : 'tcpSettings'] = {
      header: { type: 'http', request: { path: [config.path], headers: config.host ? { Host: [config.host] } : {} } },
    };
  }
  if (config.network === 'ws') {
    stream.wsSettings = { path: config.path, ...(config.host ? { host: config.host, headers: { Host: config.host } } : {}) };
  }
  if (config.network === 'httpupgrade') {
    stream.httpupgradeSettings = { path: config.path, ...(config.host ? { host: config.host } : {}) };
  }
  if (config.network === 'xhttp') {
    stream.xhttpSettings = { path: config.path, mode: config.mode || 'auto', ...(config.host ? { host: config.host } : {}) };
  }
  if (config.network === 'grpc') {
    stream.grpcSettings = { serviceName: config.service, multiMode: config.mode === 'multi', ...(config.authority || config.host ? { authority: config.authority || config.host } : {}) };
  }
  if (config.security === 'tls') {
    stream.tlsSettings = {
      serverName: config.sni,
      ...(config.fp ? { fingerprint: config.fp } : {}),
      ...(config.alpn ? { alpn: config.alpn.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    };
  }
  if (config.security === 'reality') {
    stream.realitySettings = {
      serverName: config.sni,
      fingerprint: config.fp || 'chrome',
      publicKey: config.pbk,
      ...(config.sid ? { shortId: config.sid } : {}),
      ...(config.spx ? { spiderX: config.spx } : {}),
    };
  }

  const outbounds: Record<string, unknown>[] = [
    { tag: 'proxy', protocol: config.scheme === 'ss' ? 'shadowsocks' : config.scheme, settings, streamSettings: stream },
  ];
  if (options.upstreamSocksPort) {
    stream.sockopt = { dialerProxy: 'pasargad-upstream' };
    outbounds.push({ tag: 'pasargad-upstream', protocol: 'socks', settings: { servers: [{ address: '127.0.0.1', port: options.upstreamSocksPort }] } });
  }
  outbounds.push({ tag: 'direct', protocol: 'freedom', settings: {} });
  outbounds.push({ tag: 'block', protocol: 'blackhole', settings: {} });

  return {
    log: { loglevel: 'warning' },
    inbounds: [
      { tag: 'pasargad-http', listen: '127.0.0.1', port: httpPort, protocol: 'http', settings: {} },
      { tag: 'pasargad-socks', listen: '127.0.0.1', port: socksPort, protocol: 'socks', settings: { auth: 'noauth', udp: true } },
    ],
    outbounds,
  };
}
