import { test, expect } from '@playwright/test';

const CLOUD = 'https://pasargad-relay.aydin34378.workers.dev';
const channel = { id: 'tg_news_channel', username: 'news_channel', title: 'کانال خبری', status: 'active', postCount: 1 };
const albumPost = {
  id: 'post-1', channelId: channel.id, externalId: 'tg-1', text: 'آلبوم آزمایشی', publishedAt: 1760000000000,
  media: [
    { kind: 'photo', url: 'https://cdn1.telesco.pe/photo.jpg', link: 'https://t.me/news_channel/1', mime: 'image/jpeg' },
    { kind: 'video', url: 'https://cdn1.telesco.pe/clip.mp4', link: 'https://t.me/news_channel/1', mime: 'video/mp4' },
    { kind: 'file', name: 'report.pdf', size: 2048, link: 'https://t.me/news_channel/1' },
  ],
};

test('album with video and file, one-step back, and Rubika bot updates', async ({ page, context }) => {
  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/connect/status')) return json({ ok: true, status: { enabled: true, source: 'test' } });
    if (path.endsWith('/connect/channels')) return json({ ok: true, channels: [channel] });
    if (path.endsWith(`/channels/${channel.id}/posts`)) return json({ ok: true, subscribers: 1234, posts: [albumPost] });
    if (path.endsWith(`/channels/${channel.id}/sync`)) return json({ ok: true, imported: 0 });
    if (path.includes('/connect/avatar/')) return route.fulfill({ status: 404, body: '' });
    return json({ ok: false }, 404);
  });
  await context.route('https://botapi.rubika.ir/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/getUpdates')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        status: 'OK',
        data: {
          updates: [{ type: 'NewMessage', chat_id: 'rub-1', new_message: { message_id: '9', text: 'پیام از روبیکا', time: String(Math.floor(Date.now() / 1000)) } }],
          next_offset_id: '10',
        },
      }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'OK', data: { message_id: '1' } }) });
  });

  await page.goto('/');
  await page.getByLabel('نام نمایشی').fill('آزمون');
  await page.getByRole('button', { name: 'ورود به پاسارگاد' }).click();

  const item = page.locator('aside').getByText('کانال خبری', { exact: true }).first();
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.click();

  await expect(page.getByRole('main').getByText('آلبوم آزمایشی', { exact: true })).toBeVisible();
  await expect(page.locator('main video[src="https://cdn1.telesco.pe/clip.mp4"]')).toBeVisible();
  await expect(page.locator('main img[src="https://cdn1.telesco.pe/photo.jpg"]')).toBeVisible();
  await expect(page.locator('main').getByRole('button', { name: /report.pdf/ })).toBeVisible();
  await expect(page.getByRole('main').getByText(/مشترک/)).toBeVisible();

  // Browser/Android back closes the chat first and stays in the app.
  await page.goBack();
  await expect(page.getByRole('button', { name: 'بازگشت به فهرست گفتگوها' })).toHaveCount(0);
  await expect(page.locator('aside').getByText('کانال خبری', { exact: true }).first()).toBeVisible();

  // Rubika: token in settings, then inbound update appears in its own chat.
  await page.getByRole('button', { name: 'تنظیمات', exact: true }).last().click();
  await page.getByRole('button', { name: 'ربات‌ها', exact: true }).click();
  await page.getByLabel('توکن ربات چت بات روبیکا').fill('rubika_test_token_123');
  await page.getByLabel('Chat ID چت بات روبیکا').fill('rub-1');
  await page.getByRole('button', { name: 'باز کردن چت' }).nth(1).click();
  await expect(page.getByRole('main').getByText('پیام از روبیکا', { exact: true })).toBeVisible({ timeout: 20_000 });
});
