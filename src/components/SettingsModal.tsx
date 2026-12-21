import React, { useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Cloud,
  Database,
  Download,
  Flag,
  Lock,
  Moon,
  Palette,
  RefreshCw,
  Send,
  Shield,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AppSettings, LocalIdentity, ThemeMode, WallpaperStyle } from '../core/types';
import type { CyrusReport, ModerationKind } from '../core/cyrusNet';
import type { ModerationState } from '../core/moderation';
import { enableWebPush, cloudHealth, disableWebPush, pushSupported, resolveCloud } from '../core/cloud';
import { requestNotificationPermission } from '../core/notifications';
import { BOT_API_HOST, detectBotChatId, resolveBotConfig, sendBotMessage, verifyBotToken, type BotPlatform } from '../core/bots';
import { BOT_PLATFORMS } from '../core/botChat';
import { BrandArtwork } from './Brand';

interface SettingsModalProps {
  open: boolean;
  identity: LocalIdentity;
  settings: AppSettings;
  blocked: string[];
  moderation?: ModerationState;
  reports: CyrusReport[];
  owner: boolean;
  onBlock: (pub: string, blocked: boolean) => void;
  onModerate: (kind: ModerationKind, params: { author?: string; target?: { author: string; postId: string }; reason?: string }) => void;
  onDismissReport: (sig: string) => void;
  theme: ThemeMode;
  passcodeEnabled: boolean;
  vaultBytes: number;
  relayLive: boolean;
  phoneBookCount: number;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onToggleTheme: () => void;
  onSetPasscode: (passcode: string | null) => void;
  onSyncNow: () => void;
  onExportBackup: (passphrase: string) => void;
  onImportBackup: (file: File, passphrase: string) => void;
  onWipeAll: () => void;
  onNotify: (message: string) => void;
  onOpenBotChat?: (platform: BotPlatform) => void;
}

type SettingsTab = 'general' | 'privacy' | 'notifications' | 'bots' | 'cyrus' | 'data';

function shortKey(pub: string) {
  return pub.length > 12 ? `${pub.slice(0, 6)}…${pub.slice(-4)}` : pub;
}

const WALLPAPERS: { id: WallpaperStyle; label: string; preview: string }[] = [
  { id: 'pasargad', label: 'پاسارگاد', preview: 'var(--pas-wallpaper) center 44% / cover' },
  { id: 'classic', label: 'کلاسیک', preview: 'linear-gradient(135deg,#d5e6c8,#b9d9b4)' },
  { id: 'plain', label: 'ساده', preview: 'linear-gradient(135deg,#e9eef2,#f7f9fa)' },
  { id: 'dusk', label: 'غروب', preview: 'linear-gradient(135deg,#c7d7e8,#9fb9d4)' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  identity,
  settings,
  blocked,
  moderation,
  reports,
  owner,
  onBlock,
  onModerate,
  onDismissReport,
  theme,
  passcodeEnabled,
  vaultBytes,
  relayLive,
  phoneBookCount,
  onClose,
  onUpdateSettings,
  onToggleTheme,
  onSetPasscode,
  onSyncNow,
  onExportBackup,
  onImportBackup,
  onWipeAll,
  onNotify,
  onOpenBotChat,
}) => {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [passInput, setPassInput] = useState('');
  const [backupPass, setBackupPass] = useState('');
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [banInput, setBanInput] = useState('');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState('');
  const [cloudMsg, setCloudMsg] = useState('');
  const [botMsg, setBotMsg] = useState('');
  const [botBusy, setBotBusy] = useState<string | false>(false);
  const importRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;
  const cloud = resolveCloud(settings);
  const bans = Object.entries(moderation?.bans || {});
  const takedowns = Object.entries(moderation?.takedowns || {});

  const fmtBytes = (bytes: number) =>
    bytes > 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(2)} مگابایت`
      : `${Math.max(1, Math.round(bytes / 1024))} کیلوبایت`;

  const moderate = (kind: ModerationKind, params: Parameters<typeof onModerate>[1]) => {
    try { onModerate(kind, params); onNotify('در فید کورش اعمال شد.'); }
    catch (error) { onNotify((error as Error).message || 'انجام نشد.'); }
  };

  const enablePush = async () => {
    setPushBusy(true);
    setPushMsg('');
    try {
      await requestNotificationPermission();
      const result = await enableWebPush(cloud.url, cloud.vapid, identity);
      setPushMsg(result.message);
      if (result.ok) onUpdateSettings({ systemNotifications: true });
    } finally { setPushBusy(false); }
  };

  const checkCloud = async () => {
    setCloudMsg('در حال بررسی…');
    const health = await cloudHealth(cloud.url);
    setCloudMsg(health?.ok ? `رله ابری در دسترس است (نسخه ${health.version})${health.push ? ' · اعلان پس‌زمینه فعال' : ' · کلیدهای VAPID روی Worker تنظیم نشده'}` : 'رله ابری در دسترس نیست. نشانی را بررسی کنید.');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--tg-overlay)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-3xl shadow-2xl border overflow-hidden anim-modal max-h-[92vh] flex flex-col"
        style={{ backgroundColor: 'var(--tg-modal-bg)', borderColor: 'var(--tg-border)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 flex items-center justify-between border-b"
          style={{ borderColor: 'var(--tg-border)' }}
        >
          <div className="flex items-center gap-2 font-bold text-sm">
            <SlidersHorizontal size={17} style={{ color: 'var(--tg-accent)' }} />
            <span>تنظیمات پاسارگاد</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleTheme}
              className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer hover:bg-[var(--tg-bg-hover)]"
              style={{ color: 'var(--tg-text-secondary)' }}
              title="تغییر تم"
            >
              {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="بستن تنظیمات"
              className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer hover:bg-[var(--tg-bg-hover)]"
              style={{ color: 'var(--tg-text-secondary)' }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-6 gap-1 p-1.5 mx-4 mt-3 rounded-2xl" style={{ backgroundColor: 'var(--tg-search-bg)' }}>
          {[
            { id: 'general' as const, label: 'عمومی', icon: Palette },
            { id: 'privacy' as const, label: 'حریم خصوصی', icon: Shield },
            { id: 'notifications' as const, label: 'اعلان‌ها', icon: Bell },
            { id: 'bots' as const, label: 'ربات‌ها', icon: Send },
            { id: 'cyrus' as const, label: 'کورش', icon: ShieldAlert },
            { id: 'data' as const, label: 'داده', icon: Database },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className="py-2 rounded-xl text-[11px] font-bold inline-flex flex-col sm:flex-row items-center justify-center gap-1 cursor-pointer"
                style={{
                  backgroundColor: tab === item.id ? 'var(--tg-modal-bg)' : 'transparent',
                  color: tab === item.id ? 'var(--tg-accent)' : 'var(--tg-text-secondary)',
                }}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="p-5 overflow-y-auto tg-scroll space-y-3.5 text-xs">
          {tab === 'general' && (
            <>
              <Section title="ظاهر برنامه">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => theme !== 'light' && onToggleTheme()}
                    className="p-2.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      borderColor: theme === 'light' ? 'var(--tg-accent)' : 'var(--tg-border)',
                      color: theme === 'light' ? 'var(--tg-accent)' : 'var(--tg-text)',
                    }}
                  >
                    <Sun size={14} /> روشن
                  </button>
                  <button
                    type="button"
                    onClick={() => theme !== 'dark' && onToggleTheme()}
                    className="p-2.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      borderColor: theme === 'dark' ? 'var(--tg-accent)' : 'var(--tg-border)',
                      color: theme === 'dark' ? 'var(--tg-accent)' : 'var(--tg-text)',
                    }}
                  >
                    <Moon size={14} /> تاریک
                  </button>
                </div>

                <div className="pt-2">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold">اندازه متن پیام‌ها</span>
                    <span className="tabular-nums" style={{ color: 'var(--tg-accent)' }}>
                      {settings.textSize}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={20}
                    step={1}
                    value={settings.textSize}
                    onChange={(e) => onUpdateSettings({ textSize: Number(e.target.value) })}
                    className="w-full accent-[var(--tg-accent)]"
                  />
                  <div
                    className="mt-1.5 rounded-xl px-3 py-2"
                    style={{ backgroundColor: 'var(--tg-bubble-in)', fontSize: settings.textSize }}
                  >
                    نمونه متن پیام برای پیش‌نمایش اندازه فونت.
                  </div>
                </div>

                <div className="pt-2">
                  <div className="font-semibold mb-1.5">تصویر پس‌زمینه گفتگو</div>
                  <div className="grid grid-cols-4 gap-2">
                    {WALLPAPERS.map((wall) => (
                      <button
                        key={wall.id}
                        type="button"
                        onClick={() => onUpdateSettings({ wallpaper: wall.id })}
                        className="rounded-xl overflow-hidden border-2 cursor-pointer"
                        style={{
                          borderColor: settings.wallpaper === wall.id ? 'var(--tg-accent)' : 'var(--tg-border)',
                        }}
                      >
                        <span className="block h-10" style={{ background: wall.preview }} />
                        <span className="block py-1 text-[10.5px] font-semibold">{wall.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </Section>

              <Section title="تصاویر پاسارگاد">
                <BrandArtwork artwork={settings.artwork} onChange={(artwork) => onUpdateSettings({ artwork,
                  ...(artwork?.wallpaper && artwork.wallpaper !== settings.artwork?.wallpaper ? { wallpaper: 'pasargad' as const } : {}),
                })} onNotify={onNotify} />
              </Section>

              <ToggleRow
                title="فهرست گفتگوهای فشرده"
                subtitle="نمایش ردیف‌های کوتاه‌تر و تعداد بیشتر در صفحه"
                checked={settings.compactChats}
                onChange={(v) => onUpdateSettings({ compactChats: v })}
              />
              
            </>
          )}

          {tab === 'privacy' && (
            <>
              <div
                className="p-3.5 rounded-2xl border space-y-2.5"
                style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold inline-flex items-center gap-1.5">
                    <Lock size={14} style={{ color: 'var(--tg-accent)' }} /> قفل برنامه
                  </span>
                  <span
                    className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                    style={{
                      backgroundColor: passcodeEnabled ? 'var(--tg-green-soft)' : 'var(--tg-search-bg)',
                      color: passcodeEnabled ? 'var(--tg-green)' : 'var(--tg-text-secondary)',
                    }}
                  >
                    {passcodeEnabled ? 'فعال' : 'غیرفعال'}
                  </span>
                </div>
                {passcodeEnabled ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSetPasscode(null);
                      onNotify('قفل برنامه برداشته شد.');
                    }}
                    className="w-full py-2 rounded-xl text-xs font-bold border cursor-pointer"
                    style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-danger)' }}
                  >
                    برداشتن رمز عبور
                  </button>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (passInput.trim().length < 4) {
                        onNotify('رمز باید حداقل ۴ کاراکتر باشد.');
                        return;
                      }
                      onSetPasscode(passInput.trim());
                      setPassInput('');
                      onNotify('قفل برنامه فعال شد.');
                    }}
                    className="flex gap-2"
                  >
                    <input
                      type="password"
                      value={passInput}
                      onChange={(e) => setPassInput(e.target.value)}
                      placeholder="رمز حداقل ۴ کاراکتری"
                      className="flex-1 px-3 py-2 rounded-xl border outline-none text-xs"
                      style={{ backgroundColor: 'var(--tg-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                    />
                    <button
                      type="submit"
                      className="px-3 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
                      style={{ backgroundColor: 'var(--tg-accent)' }}
                    >
                      فعال‌سازی
                    </button>
                  </form>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--tg-text-secondary)' }}>قفل خودکار پس از بی‌کاری</span>
                  <select
                    value={settings.autoLockMinutes}
                    onChange={(e) => onUpdateSettings({ autoLockMinutes: Number(e.target.value) })}
                    className="px-2 py-1 rounded-lg border text-xs outline-none"
                    style={{ backgroundColor: 'var(--tg-bg)', borderColor: 'var(--tg-border)' }}
                  >
                    <option value={0}>غیرفعال</option>
                    <option value={1}>۱ دقیقه</option>
                    <option value={5}>۵ دقیقه</option>
                    <option value={15}>۱۵ دقیقه</option>
                  </select>
                </div>
              </div>

              <ToggleRow
                title="دریافت پیام از افراد جدید"
                subtitle="هر کسی که لینک دعوت شما را دارد بتواند مستقیم اولین پیام را بفرستد"
                checked={settings.acceptNewChats !== false}
                onChange={(v) => onUpdateSettings({ acceptNewChats: v })}
              />
              <ToggleRow
                title="رسید خواندن (دو تیک)"
                subtitle="نمایش وضعیت خوانده‌شدن پیام توسط مخاطب"
                checked={settings.readReceipts}
                onChange={(v) => onUpdateSettings({ readReceipts: v })}
              />
              <ToggleRow
                title="نمایش «در حال نوشتن»"
                subtitle="ارسال وضعیت تایپ رمزنگاری‌شده به مخاطب"
                checked={settings.typingIndicator}
                onChange={(v) => onUpdateSettings({ typingIndicator: v })}
              />
              <ToggleRow
                title="کشف افراد نزدیک"
                subtitle="امکان پیدا شدن هنگام وارد کردن کد اتصال نزدیک"
                checked={settings.nearbyDiscovery}
                onChange={(v) => onUpdateSettings({ nearbyDiscovery: v })}
              />
              <ToggleRow
                title="ذخیره خودکار رسانه‌ها"
                subtitle="نگه‌داری عکس‌ها و فایل‌های دریافتی روی همین دستگاه"
                checked={settings.archiveKeepMedia}
                onChange={(v) => onUpdateSettings({ archiveKeepMedia: v })}
              />

              <div
                className="p-3 rounded-2xl text-[11px] leading-relaxed flex items-start gap-2"
                style={{ backgroundColor: 'var(--tg-green-soft)', color: 'var(--tg-green)' }}
              >
                <Shield size={14} className="shrink-0 mt-0.5" />
                <span>گفتگوهای خصوصی رمزنگاری می‌شوند. محتوایی که در فضای عمومی منتشر می‌کنید برای مخاطبان آن قابل مشاهده است.</span>
              </div>
            </>
          )}

          {tab === 'notifications' && (
            <>
              <ToggleRow
                title="اعلان پیام‌های جدید"
                subtitle="نمایش اعلان درون‌برنامه‌ای هنگام رسیدن پیام"
                checked={settings.notifications}
                onChange={(v) => onUpdateSettings({ notifications: v })}
              />
              <ToggleRow
                title="پیش‌نمایش متن پیام"
                subtitle="در صورت خاموش بودن، فقط «پیام جدید» نمایش داده می‌شود"
                checked={settings.notificationPreview}
                onChange={(v) => onUpdateSettings({ notificationPreview: v })}
              />
              <ToggleRow
                title="اعلان سیستمی روی گوشی"
                subtitle="هنگام باز بودن برنامه در پس‌زمینه، پیام‌ها و کامنت‌ها روی صفحهٔ قفل و نوار اعلان نمایش داده می‌شوند"
                checked={settings.systemNotifications !== false}
                onChange={(v) => onUpdateSettings({ systemNotifications: v })}
              />
              <ToggleRow
                title="دانلود خودکار عکس"
                subtitle="رمزگشایی و نمایش خودکار تصاویر دریافتی"
                checked={settings.mediaAutoDownload}
                onChange={(v) => onUpdateSettings({ mediaAutoDownload: v })}
              />

              <Section title="رله ابری پاسارگاد (Cloudflare) — اختیاری">
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
                  با راه‌اندازی Worker (پوشهٔ cloudflare/ در مخزن) پیام‌های مخاطب آفلاین نگه داشته می‌شود و به‌محض آنلاین شدن به او تحویل داده می‌شود.
                  همچنین اعلان «پیام جدید» حتی وقتی برنامه بسته است ارسال می‌شود. محتوای پیام‌ها همیشه رمزشده و برای Worker ناخواناست.
                </p>
                <input
                  value={settings.cloudUrl || ''}
                  onChange={(e) => onUpdateSettings({ cloudUrl: e.target.value.trim() })}
                  placeholder="https://pasargad-relay.<name>.workers.dev"
                  dir="ltr"
                  className="w-full px-3 py-2 rounded-xl border outline-none text-xs"
                  style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                />
                <input
                  value={settings.vapidKey || ''}
                  onChange={(e) => onUpdateSettings({ vapidKey: e.target.value.trim() })}
                  placeholder="کلید عمومی VAPID اعلان‌ها (Base64url)"
                  dir="ltr"
                  className="w-full px-3 py-2 rounded-xl border outline-none text-xs"
                  style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                />
                <div className="flex gap-2">
                  <button type="button" onClick={() => { void enablePush(); }} disabled={pushBusy || !pushSupported()}
                    className="flex-1 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    style={{ backgroundColor: 'var(--tg-accent)' }}>
                    <BellRing size={14} /> {pushBusy ? 'در حال فعال‌سازی…' : 'فعال‌سازی اعلان پس‌زمینه'}
                  </button>
                  <button type="button" onClick={() => { void checkCloud(); }}
                    className="px-3 py-2 rounded-xl text-xs font-bold border inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}>
                    <Cloud size={14} /> بررسی رله
                  </button>
                  <button type="button" onClick={() => { void disableWebPush(cloud.url, identity); setPushMsg('اعلان پس‌زمینه غیرفعال شد.'); }}
                    className="px-3 py-2 rounded-xl text-xs font-bold border cursor-pointer"
                    style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text-secondary)' }}>
                    خاموش
                  </button>
                </div>
                {(pushMsg || cloudMsg) && <p className="text-[11px] leading-relaxed" role="status" style={{ color: 'var(--tg-accent)' }}>{pushMsg || cloudMsg}</p>}
                {!pushSupported() && <p className="text-[11px]" style={{ color: 'var(--tg-warn)' }}>
                  در مرورگر فعلی (یا WebView داخل APK) اعلان پس‌زمینهٔ وب پشتیبانی نمی‌شود؛ اعلان‌های درون‌برنامه‌ای همچنان کار می‌کنند. برای اعلان کامل، نسخهٔ وب را در Chrome نصب کنید.
                </p>}
              </Section>
              <div
                className="p-3 rounded-2xl text-[11px] leading-relaxed flex items-start gap-2"
                style={{ backgroundColor: 'var(--tg-code-bg)', color: 'var(--tg-text-secondary)' }}
              >
                <Bell size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--tg-accent)' }} />
                <span>اعلان‌های درون‌برنامه‌ای روی همین دستگاه تولید می‌شوند. در صورت فعال‌سازی رله ابری، فقط یک پیام خالی «پیام جدید» بدون هیچ متن یا نامی ارسال می‌شود.</span>
              </div>
            </>
          )}

          {tab === 'bots' && (
            <>
              <div className="p-3 rounded-2xl text-[11px] leading-relaxed" style={{ backgroundColor: 'var(--tg-accent-soft)', color: 'var(--tg-text)' }}>
                اتصال هوشمند ۳ لایه (مستقیم → پل اختیاری داخلی → رلهٔ ابری بی‌حالت). هر پلتفرم چت جداگانه در صفحهٔ گفتگوها دارد و توکن‌ها فقط داخل vault رمزگذاری‌شدهٔ همین دستگاه می‌مانند.
                <br />
                <span className="opacity-85">نکته دربارهٔ بله و روبیکا: سرورهای بله/روبیکا در مرورگر محدودیت CORS دارند و گاهی به سرورهای خارج از ایران پاسخ نمی‌دهند؛ روی APK اندروید مستقیم کار می‌کنند و در نسخهٔ وب می‌توانید یک نشانی پل اختیاری داخل ایران هم وارد کنید.</span>
              </div>
              {BOT_PLATFORMS.map((meta) => {
                const config = resolveBotConfig(settings, meta.id);
                const setConfig = (patch: { token?: string; chatId?: string; bridgeUrl?: string }) => onUpdateSettings({
                  botConfigs: { ...(settings.botConfigs || {}), [meta.id]: { ...(settings.botConfigs?.[meta.id] || {}), ...patch } },
                });
                const isIranBot = meta.id === 'bale' || meta.id === 'rubika';
                return (
                  <Section key={meta.id} title={meta.title}>
                    <p className="text-[10.5px] leading-relaxed" dir="ltr" style={{ color: 'var(--tg-text-muted)' }}>
                      {BOT_API_HOST[meta.id]} · {meta.id === 'rubika' ? 'Bot API v3 (JSON + offset_id)' : 'Bot API (form-urlencoded + JSON)'}
                    </p>
                    <input
                      type="password"
                      value={config.token}
                      onChange={(e) => setConfig({ token: e.target.value })}
                      placeholder="توکن ربات"
                      dir="ltr"
                      autoComplete="off"
                      aria-label={`توکن ربات ${meta.title}`}
                      className="w-full px-3 py-2 rounded-xl border outline-none text-xs"
                      style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                    />
                    <div className="flex gap-1.5">
                      <input
                        value={config.chatId}
                        onChange={(e) => setConfig({ chatId: e.target.value.trim() })}
                        placeholder="Chat ID مقصد"
                        dir="ltr"
                        aria-label={`Chat ID ${meta.title}`}
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl border outline-none text-xs"
                        style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                      />
                      <button
                        type="button"
                        disabled={Boolean(botBusy) || !config.token}
                        onClick={() => {
                          setBotBusy(`id-${meta.id}`); setBotMsg('در حال دریافت Chat ID از آخرین پیام…');
                          void detectBotChatId(settings, meta.id).then((res) => {
                            if (res.ok && res.chatId) {
                              setConfig({ chatId: res.chatId });
                              setBotMsg(`Chat ID شناسایی شد: ${res.chatId}${res.senderName ? ` (${res.senderName})` : ''}`);
                            } else {
                              setBotMsg(res.error || 'Chat ID پیدا نشد.');
                            }
                          }).finally(() => setBotBusy(false));
                        }}
                        className="px-2.5 py-2 rounded-xl text-[10.5px] font-bold border shrink-0 cursor-pointer disabled:opacity-50"
                        style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-accent)' }}
                      >دریافت خودکار</button>
                    </div>
                    {isIranBot && (
                      <input
                        value={settings.botConfigs?.[meta.id]?.bridgeUrl || ''}
                        onChange={(e) => setConfig({ bridgeUrl: e.target.value.trim() })}
                        placeholder="نشانی پل داخلی اختیاری (مثال: http://127.0.0.1:8000)"
                        dir="ltr"
                        autoComplete="off"
                        aria-label={`پل اختیاری ${meta.title}`}
                        className="w-full px-3 py-2 rounded-xl border outline-none text-[11px]"
                        style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                      />
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={Boolean(botBusy)}
                        onClick={() => {
                          setBotBusy(`verify-${meta.id}`); setBotMsg('در حال بررسی توکن…');
                          void verifyBotToken(settings, meta.id).then((result) => {
                            setBotMsg(result.ok
                              ? `توکن معتبر است: ${result.botName || meta.title}${result.username ? ` (@${result.username})` : ''} · مسیر: ${result.via}`
                              : (result.error || 'بررسی توکن انجام نشد.'));
                          }).finally(() => setBotBusy(false));
                        }}
                        className="px-3 py-2 rounded-xl text-xs font-bold border cursor-pointer disabled:opacity-60"
                        style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                      >{botBusy === `verify-${meta.id}` ? 'بررسی…' : 'بررسی توکن'}</button>
                      <button
                        type="button"
                        disabled={Boolean(botBusy)}
                        onClick={() => {
                          setBotBusy(meta.id); setBotMsg('');
                          void sendBotMessage(settings, meta.id, 'پیام آزمایشی پاسارگاد').then((result) => {
                            setBotMsg(result.ok ? `پیام آزمایشی از ${meta.title} ارسال شد (${result.via}).` : (result.error || 'ارسال انجام نشد.'));
                          }).finally(() => setBotBusy(false));
                        }}
                        className="flex-1 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                        style={{ backgroundColor: 'var(--tg-accent)' }}
                      ><Send size={14} /> {botBusy === meta.id ? 'در حال ارسال…' : 'تست ارسال'}</button>
                      <button type="button" onClick={() => onOpenBotChat?.(meta.id)}
                        className="px-3 py-2 rounded-xl text-xs font-bold border cursor-pointer"
                        style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-accent)' }}>باز کردن چت</button>
                    </div>
                    <button type="button" onClick={() => { setConfig({ token: '', chatId: '', bridgeUrl: '' }); setBotMsg(`اطلاعات ${meta.title} حذف شد.`); }}
                      className="self-start text-[11px] cursor-pointer" style={{ color: 'var(--tg-danger)' }}>حذف اطلاعات این پلتفرم</button>
                  </Section>
                );
              })}
              {botMsg && <p className="text-[11px] px-1" role="status" style={{ color: 'var(--tg-accent)' }}>{botMsg}</p>}
              <div className="p-3 rounded-2xl text-[11px] leading-relaxed" style={{ backgroundColor: 'var(--tg-code-bg)', color: 'var(--tg-text-secondary)' }}>
                پیامهای دریافتی ربات بهصورت خودکار در چت همان پلتفرم ظاهر میشوند. ارسال پیام فقط با اقدام صریح کاربر انجام میشود.
              </div>
            </>
          )}

          {tab === 'cyrus' && (
            <>
              <div className="p-3 rounded-2xl text-[11px] leading-relaxed flex items-start gap-2"
                style={{ backgroundColor: owner ? 'var(--tg-green-soft)' : 'var(--tg-code-bg)', color: owner ? 'var(--tg-green)' : 'var(--tg-text-secondary)' }}>
                <ShieldAlert size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--tg-accent)' }} />
                <span>هر کاربر می‌تواند پیج‌های نامناسب را شخصاً مسدود یا گزارش کند. مالک برنامه می‌تواند کاربر متخلف را برای همهٔ نصب‌کننده‌های پاسارگاد مسدود کند و ریلز خارج از عرف را حذف کند. تصمیمات مالک با امضای دیجیتال او روی رله‌ها منتشر می‌شوند.</span>
              </div>

              {owner ? <>
                <Section title={`گزارش‌های دریافتی (${reports.length})`}>
                  {reports.length === 0 && <p className="text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>هنوز گزارشی ثبت نشده است.</p>}
                  {reports.map((report) => {
                    const target = report.target;
                    return <div key={report.sig} className="p-2.5 rounded-xl border space-y-1.5" style={{ borderColor: 'var(--tg-border)' }}>
                      <div className="flex items-center gap-1.5 font-bold"><Flag size={13} style={{ color: 'var(--tg-warn)' }} /> {report.reason || 'بدون توضیح'}</div>
                      <div className="text-[10.5px]" dir="ltr" style={{ color: 'var(--tg-text-secondary)' }}>
                        author {shortKey(target.author)} · post {target.postId.slice(0, 8)} · reporter {shortKey(report.by)}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" className="px-2 py-1 rounded-lg text-[11px] font-bold text-white cursor-pointer" style={{ backgroundColor: 'var(--tg-danger)' }}
                          onClick={() => moderate('takedown', { target, reason: report.reason || 'گزارش کاربران' })}>حذف ریلز</button>
                        <button type="button" className="px-2 py-1 rounded-lg text-[11px] font-bold text-white cursor-pointer" style={{ backgroundColor: 'var(--tg-danger)' }}
                          onClick={() => moderate('ban', { author: target.author, reason: report.reason || 'گزارش کاربران' })}>مسدودسازی کاربر</button>
                        <button type="button" className="px-2 py-1 rounded-lg text-[11px] font-bold border cursor-pointer" style={{ borderColor: 'var(--tg-border)' }}
                          onClick={() => onDismissReport(report.sig)}>رد گزارش</button>
                      </div>
                    </div>;
                  })}
                </Section>

                <Section title="مسدودسازی با شناسهٔ کاربر">
                  <p className="text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>کد عمومی ۴۳ کاراکتری کاربر را وارد کنید (از صفحهٔ پیج یا لینک دعوت).</p>
                  <div className="flex gap-2">
                    <input value={banInput} onChange={(e) => setBanInput(e.target.value.trim())} dir="ltr" placeholder="Ed25519 public key"
                      className="flex-1 px-3 py-2 rounded-xl border outline-none text-[11px]"
                      style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }} />
                    <button type="button" disabled={!/^[A-Za-z0-9_-]{43}$/.test(banInput)}
                      onClick={() => { moderate('ban', { author: banInput, reason: 'تصمیم مالک برنامه' }); setBanInput(''); }}
                      className="px-3 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50" style={{ backgroundColor: 'var(--tg-danger)' }}>
                      مسدودسازی برای همه
                    </button>
                  </div>
                </Section>

                <Section title={`کاربران مسدودشده (${bans.length})`}>
                  {bans.length === 0 && <p className="text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>کاربر مسدودی وجود ندارد.</p>}
                  {bans.map(([pub, entry]) => <div key={pub} className="flex items-center justify-between gap-2 text-[11px]">
                    <span dir="ltr">{shortKey(pub)} <small style={{ color: 'var(--tg-text-secondary)' }}>{entry.reason}</small></span>
                    <button type="button" className="px-2 py-1 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--tg-border)' }}
                      onClick={() => moderate('unban', { author: pub, reason: 'رفع مسدودی توسط مالک' })}><ShieldCheck size={12} /> رفع</button>
                  </div>)}
                </Section>

                <Section title={`انتشارهای حذف‌شده (${takedowns.length})`}>
                  {takedowns.length === 0 && <p className="text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>انتشار حذف‌شده‌ای وجود ندارد.</p>}
                  {takedowns.map(([key, entry]) => <div key={key} className="flex items-center justify-between gap-2 text-[11px]">
                    <span dir="ltr">{shortKey(key)} <small style={{ color: 'var(--tg-text-secondary)' }}>{entry.reason}</small></span>
                    <button type="button" className="px-2 py-1 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--tg-border)' }}
                      onClick={() => { const [author, postId] = key.split(':'); moderate('untakedown', { target: { author, postId }, reason: 'بازگردانی توسط مالک' }); }}>بازگردانی</button>
                  </div>)}
                </Section>

                <div className="p-3 rounded-2xl text-[11px] leading-relaxed" style={{ backgroundColor: 'var(--tg-code-bg)', color: 'var(--tg-text-secondary)' }}>
                  <div className="font-bold mb-1" style={{ color: 'var(--tg-text)' }}>کلید مالک برنامه</div>
                  <div dir="ltr" className="select-all break-all text-[10.5px] mb-1.5">{identity.ed25519Public}</div>
                  این کلید مالک رسمیِ تعبیه‌شده در برنامه است. اقدامات فقط پس از امضای دیجیتال و انتشار موفق روی رله‌ها برای نسخه‌های دیگر اعمال می‌شوند؛ در صورت قطع رله، پیام خطا نمایش داده می‌شود.
                </div>
              </> : <>
                <Section title="مدیریت سراسری کورش">
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
                    این پنل فقط برای هویت مالک رسمیِ مورد اعتمادِ داخل نسخهٔ برنامه فعال است. واردکردن کلید عمومی یا ثبت حساب شخصی، مالکیت ایجاد نمی‌کند؛ برای گزارش یا پنهان‌کردن پیج‌ها از ابزارهای شخصی استفاده کنید.
                  </p>
                </Section>
                <Section title={`پیج‌های مسدودشدهٔ من (${blocked.length})`}>
                  {blocked.length === 0 && <p className="text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>پیجی را مسدود نکرده‌اید.</p>}
                  {blocked.map((pub) => <div key={pub} className="flex items-center justify-between gap-2 text-[11px]" dir="ltr">
                    <span>{shortKey(pub)}</span>
                    <button type="button" className="px-2 py-1 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--tg-border)' }} onClick={() => onBlock(pub, false)}>رفع مسدودی</button>
                  </div>)}
                </Section>
                {bans.length > 0 && <Section title="مسدودشده توسط مالک برنامه">
                  {bans.map(([pub, entry]) => <div key={pub} className="text-[11px]" dir="ltr"><ShieldBan size={12} /> {shortKey(pub)} · {entry.reason}</div>)}
                </Section>}
              </>}
            </>
          )}

          {tab === 'data' && (
            <>
              <div className="grid grid-cols-2 gap-2.5">
                <InfoTile label="حجم انبار رمزشده" value={fmtBytes(vaultBytes)} />
                <InfoTile
                  label="وضعیت برنامه"
                  value={relayLive ? 'فعال' : 'محدود'}
                  color={relayLive ? 'var(--tg-green)' : 'var(--tg-warn)'}
                />
                <InfoTile label="مخاطبان دفتر تلفن" value={`${phoneBookCount} نفر`} />
                <InfoTile label="امنیت" value="سرتاسری" />
              </div>

              <Section title="پشتیبان‌گیری رمزشده">
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
                  یک فایل پشتیبان امن با رمز عبور خود بسازید یا فایل قبلی را بازیابی کنید. بدون رمز صحیح، فایل قابل خواندن نیست.
                </p>
                <input
                  type="password"
                  value={backupPass}
                  onChange={(e) => setBackupPass(e.target.value)}
                  placeholder="رمز فایل پشتیبان (حداقل ۶ کاراکتر)"
                  className="w-full px-3 py-2 rounded-xl border outline-none text-xs"
                  style={{ backgroundColor: 'var(--tg-search-bg)', borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (backupPass.trim().length < 6) {
                        onNotify('رمز پشتیبان باید حداقل ۶ کاراکتر باشد.');
                        return;
                      }
                      onExportBackup(backupPass.trim());
                      setBackupPass('');
                    }}
                    className="flex-1 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ backgroundColor: 'var(--tg-accent)' }}
                  >
                    <Download size={14} /> ساخت فایل پشتیبان
                  </button>
                  <button
                    type="button"
                    onClick={() => importRef.current?.click()}
                    className="flex-1 py-2 rounded-xl text-xs font-bold border inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
                  >
                    <Upload size={14} /> بازیابی فایل
                  </button>
                  <input
                    ref={importRef}
                    type="file"
                    accept=".gereh,.json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      onImportBackup(file, backupPass.trim());
                      setBackupPass('');
                    }}
                  />
                </div>
              </Section>

              <button
                type="button"
                onClick={() => {
                  onSyncNow();
                  onNotify('پیام‌های جدید بررسی شدند.');
                }}
                className="w-full py-2.5 rounded-2xl border text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
              >
                <RefreshCw size={14} /> پاکسازی کش و همگام‌سازی دوباره
              </button>

              <div
                className="p-3.5 rounded-2xl border space-y-2"
                style={{ borderColor: 'var(--tg-danger-soft)', backgroundColor: 'var(--tg-danger-soft)' }}
              >
                <div className="font-bold" style={{ color: 'var(--tg-danger)' }}>
                  حذف کامل داده‌ها
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
                  کلیدها، مخاطبان، گروه‌ها، کانال‌ها، پیام‌ها و عکس‌های پروفایل از این دستگاه حذف می‌شوند و بازگشتی ندارند.
                </p>
                {!confirmWipe ? (
                  <button
                    type="button"
                    onClick={() => setConfirmWipe(true)}
                    className="w-full py-2 rounded-xl text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ backgroundColor: 'var(--tg-danger)' }}
                  >
                    <Trash2 size={14} /> حذف همه داده‌ها
                  </button>
                ) : (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={onWipeAll}
                      className="flex-1 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
                      style={{ backgroundColor: 'var(--tg-danger)' }}
                    >
                      تأیید نهایی حذف
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmWipe(false)}
                      className="px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--tg-modal-bg)', color: 'var(--tg-text)' }}
                    >
                      انصراف
                    </button>
                  </div>
                )}
              </div>

              <div
                className="p-3 rounded-2xl text-[11px] flex items-center gap-2"
                style={{ backgroundColor: 'var(--tg-code-bg)', color: 'var(--tg-text-secondary)' }}
              >
                <Shield size={14} style={{ color: 'var(--tg-green)' }} />
                پیام‌ها سرتاسر رمزنگاری می‌شوند و کلیدها فقط روی دستگاه شما هستند.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div
    className="p-3.5 rounded-2xl border space-y-2.5"
    style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
  >
    <div className="font-bold">{title}</div>
    {children}
  </div>
);

const ToggleRow: React.FC<{
  title: string;
  subtitle: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}> = ({ title, subtitle, checked, onChange }) => (
  <label
    className="flex items-center gap-3 p-3.5 rounded-2xl border cursor-pointer hover:bg-[var(--tg-bg-hover)]"
    style={{ borderColor: 'var(--tg-border)', backgroundColor: 'var(--tg-code-bg)' }}
  >
    <div className="flex-1 min-w-0">
      <div className="font-bold">{title}</div>
      <div className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--tg-text-secondary)' }}>
        {subtitle}
      </div>
    </div>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="w-4 h-4 accent-[var(--tg-accent)] cursor-pointer shrink-0"
    />
  </label>
);

const InfoTile: React.FC<{ label: string; value: string; color?: string }> = ({ label, value, color }) => (
  <div className="rounded-2xl p-3 border" style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}>
    <div className="text-[10.5px]" style={{ color: 'var(--tg-text-secondary)' }}>
      {label}
    </div>
    <div className="font-bold mt-1 text-sm" style={{ color: color || 'var(--tg-text)' }}>
      {value}
    </div>
  </div>
);
