import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const CLOUD = 'https://pasargad-relay.aydin34378.workers.dev';
const SAMPLE_MP4 = readFileSync('public/reels/persepolis.mp4');

test('cleans legacy 1.1.0 literal \\n/entities and falls back channel avatar immediately', async ({ page, context }) => {
  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());

  await context.route(`${CLOUD}/api/v1/health`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, version: '1.1.0-connect', push: false }) }),
  );
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/connect/status')) return json({ ok: true, status: { enabled: true, source: 'telegram-public-fallback' } });
    if (path.endsWith('/connect/channels')) {
      return json({ ok: true, channels: [{ id: 'tg_aimobix', username: 'aimobix', title: '@aimobix', status: 'active', postCount: 1 }] });
    }
    if (path.includes('/connect/avatar/')) return route.fulfill({ status: 404, body: '' });
    if (path.endsWith('/channels/tg_aimobix/posts')) {
      return json({
        ok: true,
        posts: [{
          id: 'p1',
          channelId: 'tg_aimobix',
          externalId: '1421',
          text: '&lrm;فروش بازی GTA6 ممنوع شد&#33;\\n\\n&rlm;زمان ما\\nn/n/n/پنجشنبه ها هم میرفتیم مدرسه',
          caption: '',
          publishedAt: 1760000000000,
          media: [{ kind: 'photo', url: '', name: '', mime: '' }],
        }],
      });
    }
    return json({ ok: false }, 404);
  });

  await page.goto('/');
  await page.getByLabel('نام نمایشی').fill('آزمون');
  await page.getByRole('button', { name: 'ورود به پاسارگاد' }).click();

  // Channel avatar uses direct t.me userpic when live worker is legacy 1.1.0-connect (no 404 broken avatar!)
  await expect(page.locator('aside img[src="https://t.me/i/userpic/320/aimobix.jpg"]').first()).toBeVisible({ timeout: 15_000 });

  await page.locator('aside').getByText('@aimobix', { exact: true }).first().click();
  const mainText = await page.getByRole('main').innerText();
  expect(mainText).toContain('فروش بازی GTA6 ممنوع شد!');
  expect(mainText).toContain('زمان ما');
  expect(mainText).toContain('پنجشنبه ها هم میرفتیم مدرسه');
  expect(mainText).not.toContain('\\n');
  expect(mainText).not.toContain('&#33;');
  expect(mainText).not.toContain('&lrm;');
  expect(mainText).not.toContain('n/n/n/');

  // Connect screen informs user clearly when live worker is still 1.1.0-connect
  await page.getByRole('button', { name: 'بازگشت به فهرست گفتگوها' }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).last().click();
  await expect(page.getByText(/نسخهٔ رلهٔ ابری قدیمی است/)).toBeVisible({ timeout: 10_000 });
});

test('renders v1.3.0 Telegram video poster/duration, APK card, audio, views, forwarded, and rich formatting', async ({ page, context }) => {
  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());

  await context.route(`${CLOUD}/api/v1/health`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, version: '1.3.0-lml-telegram-exact', push: true }) }),
  );
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/connect/media')) {
      const target = new URL(route.request().url()).searchParams.get('url') || '';
      if (target.endsWith('.jpg')) {
        return route.fulfill({ status: 200, contentType: 'image/jpeg', body: readFileSync('public/images/garden.jpg') });
      }
      return route.fulfill({ status: 200, contentType: 'video/mp4', body: SAMPLE_MP4 });
    }
    if (path.endsWith('/connect/status')) return json({ ok: true, status: { enabled: true, source: 'telegram-public-fallback' } });
    if (path.endsWith('/connect/channels')) {
      return json({
        ok: true,
        channels: [{ id: 'tg_iranintltv', username: 'iranintltv', title: 'Iran International', status: 'active', postCount: 2, subscribers: 1360000 }],
      });
    }
    if (path.endsWith('/channels/tg_iranintltv/posts')) {
      return json({
        ok: true,
        subscribers: 1360000,
        title: 'Iran International',
        posts: [
          {
            id: 'vid-1',
            channelId: 'tg_iranintltv',
            externalId: '372380',
            text: '**تیتر خبر:** متن با `کد` و [لینک اصلی](https://example.com)',
            publishedAt: 1760000001000,
            views: '14.2K',
            forwardedFrom: 'منبع رسمی',
            link: 'https://t.me/iranintltv/372380',
            media: [{
              kind: 'video',
              url: 'https://cdn4.telesco.pe/file/clip.mp4',
              poster: 'https://cdn4.telesco.pe/file/thumb.jpg',
              duration: '1:09',
              link: 'https://t.me/iranintltv/372380',
              mime: 'video/mp4',
            }],
          },
          {
            id: 'apk-1',
            channelId: 'tg_iranintltv',
            externalId: '372381',
            text: 'فایل نصبی جدید',
            publishedAt: 1760000002000,
            views: '5.1K',
            media: [{
              kind: 'file',
              name: 'Bridge-0.5.0-arm64-v8a.apk',
              size: 67213722,
              link: 'https://t.me/iranintltv/372381',
            }],
          },
        ],
      });
    }
    return json({ ok: false }, 404);
  });

  await page.goto('/');
  await page.getByLabel('نام نمایشی').fill('آزمون');
  await page.getByRole('button', { name: 'ورود به پاسارگاد' }).click();

  await page.locator('aside').getByText('Iran International', { exact: true }).first().click();
  await expect(page.locator('main video')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('main video')).toHaveAttribute('src', /\/api\/v1\/connect\/media\?url=/);
  await expect(page.locator('main video')).toHaveAttribute('poster', /\/api\/v1\/connect\/media\?url=/);
  await expect(page.getByRole('main').getByText('1:09', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('بازارسال از منبع رسمی')).toBeVisible();
  await expect(page.getByRole('main').getByText('14.2K', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').locator('strong', { hasText: 'تیتر خبر:' })).toBeVisible();
  await expect(page.getByRole('main').locator('code', { hasText: 'کد' })).toBeVisible();
  await expect(page.getByRole('main').locator('a', { hasText: 'لینک اصلی' })).toHaveAttribute('href', 'https://example.com');
  await expect(page.getByRole('main').getByText('Bridge-0.5.0-arm64-v8a.apk')).toBeVisible();
  await expect(page.getByRole('main').getByText('APK', { exact: true })).toBeVisible();
});
