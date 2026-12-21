# Pasargad MTProto Ingest Service

این سرویس برای دریافت **۱۰۰٪ کامل همهٔ فایل‌های تلگرام** (`.apk`، `.pdf`، `.zip`، `.mp3`، ویدئوهای بالای ۲۰ مگابایت، ویس، استیکر و آلبوم) ساخته شده است.

> دلیل فنی: صفحهٔ عمومی `t.me/s/<channel>` فایل‌های باینری (`APK/PDF/ZIP/Audio`) را در وب ارائه نمی‌دهد؛ فقط نام، حجم و لینک پست را نمایش می‌دهد. با اتصال این سرویس به `CONNECT_INGEST_URL` در ورکر کلودفلر، تمام فایل‌ها مستقیم داخل پاسارگاد قابل دانلود و پخش می‌شوند.

## نصب و اجرا (VPS یا سرور دارای دسترسی به تلگرام)

```bash
cd bridge
pip install -r requirements.txt
export TG_API_ID=123456
export TG_API_HASH="your_api_hash"
export TG_SESSION="your_telethon_string_session"
export CONNECT_INGEST_TOKEN="a-very-strong-random-secret"
export PUBLIC_BASE_URL="https://ingest.yourdomain.com"
uvicorn mtproto_ingest:app --host 0.0.0.0 --port 8080
```

## اتصال به Cloudflare Worker

```bash
cd cloudflare
npx wrangler secret put CONNECT_INGEST_URL    # https://ingest.yourdomain.com/ingest
npx wrangler secret put CONNECT_INGEST_TOKEN  # همان secret بالا
npx wrangler deploy
```
