import { test, expect } from '@playwright/test';

const CLOUD = 'https://pasargad-relay.aydin34378.workers.dev';
const makeChannel = (id, username, title) => ({
  id, username, title, status: 'active', postCount: 1,
});

test('Telegram channels open as normal chats and Connect only adds channels', async ({ page, context }) => {
  const channels = [
    makeChannel('ch-news', 'news_channel', 'کانال خبری'),
    makeChannel('ch-second', 'second_channel', 'کانال دوم'),
  ];
  const posts = {
    'ch-news': [{ id: 'post-1', channelId: 'ch-news', externalId: 'tg-1', text: 'پست آزمایشی اول', publishedAt: 1760000000000, media: [] }],
    'ch-second': [{ id: 'post-2', channelId: 'ch-second', externalId: 'tg-2', text: 'پست کانال دوم', publishedAt: 1760000001000, media: [] }],
  };

  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (body, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });

    if (path.endsWith('/connect/status')) {
      return json({ ok: true, status: { enabled: true, source: 'test' } });
    }
    if (path.endsWith('/connect/channels') && request.method() === 'GET') {
      return json({ ok: true, channels });
    }
    if (path.endsWith('/connect/channels') && request.method() === 'POST') {
      const { username } = request.postDataJSON();
      const channel = makeChannel(`ch-${username}`, username, 'کانال تازه');
      channels.push(channel);
      posts[channel.id] = [{ id: `post-${username}`, channelId: channel.id, externalId: `tg-${username}`, text: 'پست کانال تازه', publishedAt: 1760000002000, media: [] }];
      return json({ ok: true, channel });
    }
    const postMatch = path.match(/\/connect\/channels\/([^/]+)\/posts$/);
    if (postMatch) {
      const id = decodeURIComponent(postMatch[1]);
      return json({ ok: true, posts: posts[id] || [] });
    }
    return json({ ok: false, message: `Unexpected ${request.method()} ${path}` }, 404);
  });

  await page.goto('/');
  await page.getByLabel('نام نمایشی').fill('آزمون');
  await page.getByRole('button', { name: 'ورود به پاسارگاد' }).click();
  const sidebarChannel = (title) => page.locator('aside').getByText(title, { exact: true }).first();
  await expect(sidebarChannel('کانال خبری')).toBeVisible({ timeout: 15_000 });
  await sidebarChannel('کانال خبری').click();
  await expect(page.getByRole('main').getByText('پست آزمایشی اول', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'بازگشت به فهرست گفتگوها' }).click();
  await expect(sidebarChannel('کانال خبری')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'افزودن کانال عمومی تلگرام' })).toHaveCount(0);

  await sidebarChannel('کانال دوم').click();
  await expect(page.getByRole('main').getByText('پست کانال دوم', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'بازگشت به فهرست گفتگوها' }).click();
  await expect(sidebarChannel('کانال دوم')).toBeVisible();

  await page.getByRole('button', { name: 'Connect', exact: true }).last().click();
  await page.getByLabel('افزودن کانال عمومی').fill('@new_channel');
  await page.getByRole('button', { name: 'افزودن به پاسارگاد' }).click();

  await expect(page).not.toHaveURL(/#connect/);
  await expect(sidebarChannel('کانال تازه')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'افزودن کانال عمومی تلگرام' })).toHaveCount(0);
  await sidebarChannel('کانال تازه').click();
  await expect(page.getByRole('main').getByText('پست کانال تازه', { exact: true })).toBeVisible();
});
