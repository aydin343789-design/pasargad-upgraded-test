import { test, expect } from '@playwright/test';

const CLOUD = 'https://pasargad-relay.aydin34378.workers.dev';

test('Pasargad Shield engines, LML routes, Xray builder, and Bale/Rubika diagnostics', async ({ page, context }) => {
  const baleUrls = [];
  await context.routeWebSocket(/^wss:/, (route) => route.close());
  await context.route('https://api.github.com/**', (route) => route.abort());

  await context.route(`${CLOUD}/api/v1/health`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, version: '1.2.0-lml-shield', push: true }) }),
  );
  await context.route(`${CLOUD}/api/v1/connect/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/connect/status')) return json({ ok: true, status: { enabled: true, source: 'telegram-public-fallback' } });
    if (path.endsWith('/connect/channels')) return json({ ok: true, channels: [] });
    if (path.endsWith('/connect/routes')) {
      return json({
        ok: true,
        channel: 'telegram',
        routes: [
          { id: 'google-fronted', ok: true, latencyMs: 112 },
          { id: 'google-translate', ok: true, latencyMs: 145 },
          { id: 'direct-tme', ok: false, latencyMs: 420, error: 'direct-tme_http_403' },
        ],
      });
    }
    if (path.endsWith('/connect/configs')) {
      return json({
        ok: true,
        channel: 'v2raych',
        route: 'google-fronted',
        links: [{ raw: 'vless://11111111-1111-1111-1111-111111111111@104.16.0.1:443?encryption=none&security=tls&type=ws&host=example.com&path=%2Fws#TestLML', source: '@v2raych', publishedAt: Date.now() }],
      });
    }
    return json({ ok: false }, 404);
  });

  await context.route('https://cloudflare-dns.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ Answer: [{ type: 1, data: '149.154.167.99', TTL: 120 }] }),
    }),
  );

  // Bale: verify literal ':' in URL path and return bot info + update chat id
  await context.route('https://tapi.bale.ai/**', (route) => {
    const url = route.request().url();
    baleUrls.push(url);
    if (url.includes('/getMe')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result: { first_name: 'PasargadBale', username: 'pasargad_bot' } }) });
    }
    if (url.includes('/getUpdates')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result: [{ update_id: 1, message: { message_id: 2, date: 1760000000, text: 'سلام از بله', chat: { id: 8899 }, from: { first_name: 'آیدین' } } }] }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result: { message_id: 10 } }) });
  });

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await page.getByLabel('نام نمایشی').fill('آزمون');
  await page.getByRole('button', { name: 'ورود به پاسارگاد' }).click();

  // 1) Open Connect and test LML multi-route probe + 600-channel browser
  await page.getByRole('button', { name: 'Connect', exact: true }).first().click();
  await page.getByRole('button', { name: 'آزمون مسیرها' }).click();
  await expect(page.getByText('Google Fronted (t-me.translate.goog)').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('@APPXA')).toBeVisible();

  // 2) Open dedicated Pasargad Shield / VPN section
  await page.getByRole('button', { name: 'سپر / VPN' }).first().click();
  await expect(page.getByRole('heading', { name: 'سپر پاسارگاد و مسیرهای بدون فیلتر' })).toBeVisible();

  // Test power probe button (DoH + Relay)
  await page.getByRole('button', { name: 'آزمون و فعال‌سازی مسیر' }).click();
  await expect(page.getByText(/مسیر تأیید شد/)).toBeVisible({ timeout: 10_000 });

  // Switch engines: Tor torrc generation
  await page.getByRole('button', { name: /تور \(Tor\)/ }).click();
  await expect(page.locator('.shield-code')).toContainText('ClientTransportPlugin snowflake');

  // Switch engines: DoH live test
  await page.getByRole('button', { name: /DNS تمیز و فانوس/ }).click();
  await page.getByRole('button', { name: 'استعلام DoH' }).click();
  await expect(page.getByText('149.154.167.99')).toBeVisible({ timeout: 10_000 });

  // Open Routes tab and run live probe
  await page.getByRole('button', { name: 'مسیرهای تلگرام و رله' }).click();
  await page.getByRole('button', { name: 'آزمون زندهٔ مسیرها' }).click();
  await expect(page.getByText('112 ms')).toBeVisible({ timeout: 10_000 });

  // Open Configs tab, extract from LML channel and verify Xray JSON builds
  await page.getByRole('button', { name: 'کانفیگ و ۶۰۰ کانال' }).click();
  await page.getByRole('button', { name: 'استخراج' }).first().click();
  await expect(page.locator('.shield-code')).toContainText('"protocol": "vless"', { timeout: 10_000 });
  await expect(page.locator('.shield-code')).toContainText('"wsSettings"');

  // 3) Check Bale token verification preserves literal ':' and auto-detects Chat ID
  await page.getByRole('button', { name: 'گفتگوها', exact: true }).first().click();
  await page.getByRole('button', { name: 'منو', exact: true }).click();
  await page.getByRole('button', { name: 'تنظیمات', exact: true }).click();
  await page.getByRole('button', { name: 'ربات‌ها', exact: true }).click();
  await page.getByLabel('توکن ربات چت بات بله').fill('123456:BALE_SECRET_TOKEN');
  await page.getByRole('button', { name: 'بررسی توکن' }).nth(2).click();
  await expect(page.getByText(/توکن معتبر است: PasargadBale/)).toBeVisible({ timeout: 10_000 });
  expect(baleUrls.some((u) => u.includes('/bot123456:BALE_SECRET_TOKEN/getMe'))).toBe(true);
  await page.getByRole('button', { name: 'دریافت خودکار' }).nth(2).click();
  await expect(page.getByLabel('Chat ID چت بات بله')).toHaveValue('8899', { timeout: 10_000 });
});
