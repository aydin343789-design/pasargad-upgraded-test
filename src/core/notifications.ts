/** System (OS-level) notifications for messages/activity while the app runs. */

const ICON = `${import.meta.env.BASE_URL}images/icon-192.png`;
const SEEN_KEY = 'pasargad_notification_events_v1';
const MAX_SEEN = 800;

/** Atomically claims an event id on this device. Returns false for repeats. */
export function claimNotificationEvent(eventId: string) {
  if (!eventId.trim()) return true;
  try {
    const current = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') as unknown;
    const seen = Array.isArray(current) ? current.filter((value): value is string => typeof value === 'string') : [];
    if (seen.includes(eventId)) return false;
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, eventId].slice(-MAX_SEEN)));
  } catch { /* notification dedup must never block the app */ }
  return true;
}

export function notificationsAllowed() {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

export async function requestNotificationPermission() {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  try { return await Notification.requestPermission() === 'granted'; } catch { return false; }
}

export async function showSystemNotification(title: string, body: string, options: { tag?: string; chatId?: string; onClickChat?: string; eventId?: string } = {}) {
  if (!notificationsAllowed()) return false;
  if (options.eventId && !claimNotificationEvent(options.eventId)) return false;
  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready;
      await registration.showNotification(title, {
        body,
        icon: ICON,
        badge: ICON,
        tag: options.tag,
        dir: 'rtl',
        lang: 'fa',
        data: { chatId: options.onClickChat },
        vibrate: [80, 40, 80],
      } as NotificationOptions);
      return true;
    }
    const notification = new Notification(title, { body, icon: ICON, dir: 'rtl', lang: 'fa' } as NotificationOptions);
    notification.onclick = () => { window.focus(); notification.close(); };
    return true;
  } catch {
    return false;
  }
}

export async function setAppBadge(count: number) {
  try {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count > 0) await nav.setAppBadge?.(count);
    else await nav.clearAppBadge?.();
  } catch { /* unsupported */ }
}
