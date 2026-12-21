import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const CLOUD = 'https://pasargad-relay.aydin34378.workers.dev';

async function onboard(page) {
  await page.goto('/');
  await page.getByLabel('نام نمایشی').fill('آزمون موبایل');
  await page.getByRole('button', { name: 'ورود به پاسارگاد' }).click();
}

test('mobile lightbox stays inside viewport and Back closes layers without leaving app', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());
  await context.route(`${CLOUD}/api/v1/health`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, version: '1.3.0-lml-telegram-exact' }) }));
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/connect/status')) return json({ ok: true, status: { enabled: true, source: 'test' } });
    if (path.endsWith('/connect/channels')) return json({ ok: true, channels: [{ id: 'tg_demo', username: 'demo', title: 'کانال تست', status: 'active', postCount: 1 }] });
    if (path.endsWith('/channels/tg_demo/posts')) return json({ ok: true, posts: [{ id: 'p1', channelId: 'tg_demo', externalId: '1', text: 'عکس تست', publishedAt: Date.now(), media: [{ kind: 'photo', url: 'https://cdn1.telesco.pe/photo.jpg', mime: 'image/jpeg' }] }] });
    return json({ ok: false }, 404);
  });
  // A tiny valid image is enough for layout and close-button assertions.
  await context.route('https://cdn1.telesco.pe/photo.jpg', (route) => route.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR/0AAAAASUVORK5CYII=', 'base64') }));

  await onboard(page);
  await expect(page.locator('aside').getByText('کانال تست', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await page.locator('aside').getByText('کانال تست', { exact: true }).first().click();
  await page.locator('main img[alt="عکس 1"]').click();
  const dialog = page.getByRole('dialog', { name: 'نمایش تصویر' });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box.width).toBeLessThanOrEqual(360);
  expect(box.height).toBeLessThanOrEqual(640);
  await expect(page.getByRole('button', { name: 'بستن نمایش تصویر' })).toBeVisible();
  await page.getByRole('button', { name: 'بستن نمایش تصویر' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'بازگشت به فهرست گفتگوها' }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).last().click();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'افزودن کانال عمومی تلگرام' })).toHaveCount(0);
  await expect(page.locator('aside').getByText('کانال تست', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'سپر VPN', exact: true }).click();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'سپر پاسارگاد و مسیرهای بدون فیلتر' })).toHaveCount(0);
  await expect(page.locator('aside').getByText('کانال تست', { exact: true }).first()).toBeVisible();
});

test('legacy video thumbnail metadata is rendered as video, not as a photo', async ({ page, context }) => {
  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());
  await context.route(`${CLOUD}/api/v1/health`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, version: '1.3.0-lml-telegram-exact' }) }));
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/connect/status')) return json({ ok: true, status: { enabled: true, source: 'test' } });
    if (path.endsWith('/connect/channels')) return json({ ok: true, channels: [{ id: 'tg_video', username: 'video', title: 'کانال ویدئو', status: 'active', postCount: 1 }] });
    if (path.endsWith('/channels/tg_video/posts')) return json({ ok: true, posts: [{ id: 'v1', channelId: 'tg_video', externalId: '2', text: 'ویدئوی تست', publishedAt: Date.now(), media: [{ kind: 'photo', url: 'https://cdn1.telesco.pe/movie.mp4', mime: 'video/mp4', poster: 'https://cdn1.telesco.pe/poster.jpg', duration: '0:12' }] }] });
    return json({ ok: false }, 404);
  });
  await context.route('https://cdn1.telesco.pe/**', (route) => {
    const isPoster = route.request().url().includes('poster');
    return route.fulfill({
      status: 200,
      contentType: isPoster ? 'image/jpeg' : 'video/mp4',
      body: isPoster ? readFileSync('public/images/garden.jpg') : readFileSync('public/reels/persepolis.mp4'),
    });
  });

  await onboard(page);
  await page.locator('aside').getByText('کانال ویدئو', { exact: true }).first().click();
  await expect(page.locator('main video')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('main video')).toHaveAttribute('src', /movie\.mp4/);
  await expect(page.getByRole('main').getByText('0:12', { exact: true })).toBeVisible();
  await expect(page.locator('main img[alt="ویدئو 1.mp4"]')).toHaveCount(0);
});
