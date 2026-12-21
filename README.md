# Pasargad Upgraded Test

نسخهٔ مستقل و آزمایشی اپلیکیشن ارتقایافتهٔ پاسارگاد. این پروژه عمداً از اپلیکیشن اصلی پاسارگاد جدا نگه داشته شده و wrapper اندروید آن با Capacitor ساخته می‌شود.

## اجرا و build وب

```bash
npm ci
npm run build
```

## ساخت APK اندروید

```bash
npm ci
npm run build
npx cap add android
npx cap copy android
cd android
./gradlew assembleDebug
```

خروجی debug در مسیر `android/app/build/outputs/apk/debug/app-debug.apk` قرار می‌گیرد.

## دریافت کانال‌های Telegram

اپلیکیشن مسیرهای عمومی relay/Cloudflare Worker را در خود دارد و مجوز `INTERNET` نیز در Android فعال است. برای دریافت کامل پست‌ها و فایل‌های کانال، مخصوصاً فایل‌های بزرگ، سرویس مستقل MTProto در `bridge/` باید روی یک سرور دارای دسترسی شبکه به Telegram اجرا شود و به Worker متصل شود:

```bash
cd bridge
pip install -r requirements.txt
export TG_API_ID=123456
export TG_API_HASH="..."
export TG_SESSION="..."
export CONNECT_INGEST_TOKEN="..."
export PUBLIC_BASE_URL="https://ingest.example.com"
uvicorn mtproto_ingest:app --host 0.0.0.0 --port 8080
```

سپس متغیرهای `CONNECT_INGEST_URL` و `CONNECT_INGEST_TOKEN` را در Cloudflare Worker تنظیم کنید. APK به‌تنهایی credentialهای Telegram یا سرویس relay را در خود ذخیره نمی‌کند و کیفیت اتصال به endpointهای deployشده و وضعیت شبکه وابسته است.

## وضعیت این نسخه

- پروژهٔ Android مستقل با application id برابر `com.pasargad.upgraded.test`
- web build موفق
- APK debug قابل نصب برای تست
- بدون اتصال یا merge با مخزن اپلیکیشن اصلی پاسارگاد
