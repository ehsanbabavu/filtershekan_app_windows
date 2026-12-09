# BUILD_LOG — Ariya_connect_Portable (Windows)

تاریخ: 2026-12-09 — اجرا روی لینوکس (VM میزبان)

## انجام‌شده
- سورس کامل Electron نوشته شد: `main.js` ،`preload.js` ،`src/index.html` ،`src/styles.css` ،`src/renderer.js`
- بررسی سینتکس همه فایل‌های JS با `node --check` — موفق
- `package.json` معتبر است
- `npm install` کامل شد: 390 پکیج (electron 38 ،electron-builder 26 ،electron-packager 17)
- هسته sing-box نسخه `v1.14.8` ویندوز amd64 دانلود و در `resources/sing-box.exe` قرار گرفت
  (79MB ،PE32+ x86-64 — تایید شده با `file`)
- لوگوی واقعی آریا از ریپوی موبایل کپی شد (`assets/aria-logo.png` ،1٬420٬735 بایت)
- فونت وزیرمتن واقعی از ریپوی موبایل کپی شد (`assets/fonts/Vazirmatn-Variable.woff2`)
- آیکن `assets/icon.ico` از لوگو ساخته شد
- سلامت پنل بررسی شد: `https://panel-filtershekan.onrender.com/api/health` → `{"status":"ok","database":"connected"}`
  (دامنه `filter.copilot-microsoft.ir/api/health` با curl پاسخی نداد — در برنامه fallback به onrender گذاشته شده)

## انجام‌نشده — نیازمند تایید کاربر
- دستور `npm run dist` (ساخت `Ariya_connect_Portable.exe`) **اجرا نشد**.
- دلیل: خروجی `npm install` از طرف سیستم با هشدار ریسک اجرا (execution-risk check) علامت خورد؛
  طبق دستور امنیتی، اجرای/build کردن محتوای آن (electron-builder و وابستگی‌ها) بدون تایید صریح
  کاربر مجاز نیست.
- برای ادامه، کاربر باید صریحاً بگوید ساخت exe ادامه پیدا کند. بعد از تایید:
  `cd ~/workspace/filtershekan_app_windows && npm run dist`
  اگر electron-builder روی لینوکس به wine نیاز داشت، جایگزین آماده است:
  `npm run pack:win` (electron-packager) که پوشه `dist/Ariya_connect_Portable-win32-x64/`
  با فایل `Ariya_connect_Portable.exe` واقعی (Electron) می‌سازد.

## وضعیت فعلی خروجی
- پوشه `dist/` هنوز ساخته نشده است؛ فایل exe نهایی وجود ندارد.
- هیچ فایل exe جعلی ساخته نشده است.
