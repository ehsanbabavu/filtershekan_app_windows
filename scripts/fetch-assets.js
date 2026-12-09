// scripts/fetch-assets.js
// دانلود لوگو و فونت‌های آریا از ریپوی موبایل برای کلون تازه (B19).
// مشکل: روش snapshot-push گیت‌هاب فایل باینری قبول نمی‌کند، پس
// assets/aria-logo.png و assets/icon.ico و assets/fonts/* در ریپوی
// ویندوز کامیت نمی‌شوند. این اسکریپت آن‌ها را هنگام نصب/build از
// ریپوی موبایل می‌گیرد و icon.ico را از لوگو می‌سازد.
// آدرس‌ها (تاییدشده در ehsanbabavu/app_filtershekan):
//   AndroidApp/assets/aria-logo.png
//   AndroidApp/assets/fonts/Vazirmatn-Variable.woff2
const fs = require('fs');
const path = require('path');
const https = require('https');

const BASE = 'https://raw.githubusercontent.com/ehsanbabavu/app_filtershekan/main/AndroidApp';
const ROOT = path.join(__dirname, '..');
const FORCE = process.argv.includes('--force');

const FILES = [
  { url: `${BASE}/assets/aria-logo.png`, dest: 'assets/aria-logo.png', required: true },
  { url: `${BASE}/assets/fonts/Vazirmatn-Variable.woff2`, dest: 'assets/fonts/Vazirmatn-Variable.woff2', required: true },
  // فونت Bold در موبایل مسیر جداگانه دارد؛ اگر پیدا نشد، woff2 کافی است.
  { url: `${BASE}/assets/fonts/Vazirmatn-Bold.ttf`, dest: 'assets/fonts/Vazirmatn-Bold.ttf', required: false },
  // رابط موبایل (src/mobile/): فایل‌های باینری آن در ریپو کامیت نمی‌شوند،
  // پس برای کلون تازه از ریپوی موبایل گرفته می‌شوند. فایل‌های متنی
  // (index.html / ui.css / ui.js / telegram-link.js / app-routing.js)
  // در ریپوی ویندوز کامیت می‌شوند و اینجا دانلود نمی‌شوند.
  { url: `${BASE}/assets/aria-logo.png`, dest: 'src/mobile/aria-logo.png', required: true },
  { url: `${BASE}/assets/telegram-icon.png`, dest: 'src/mobile/telegram-icon.png', required: true },
  { url: `${BASE}/assets/blu-guide.mp4`, dest: 'src/mobile/blu-guide.mp4', required: false },
  { url: `${BASE}/assets/blu-guide-poster.jpg`, dest: 'src/mobile/blu-guide-poster.jpg', required: false },
  { url: `${BASE}/assets/images/subscription-all-operators.jpg`, dest: 'src/mobile/images/subscription-all-operators.jpg', required: false },
  { url: `${BASE}/assets/images/subscription-hamrah-aval.jpg`, dest: 'src/mobile/images/subscription-hamrah-aval.jpg', required: false },
  { url: `${BASE}/assets/images/subscription-student.jpg`, dest: 'src/mobile/images/subscription-student.jpg', required: false },
  { url: `${BASE}/assets/fonts/Vazirmatn-Variable.woff2`, dest: 'src/mobile/fonts/Vazirmatn-Variable.woff2', required: true },
];

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const doGet = (u, hops) => {
      https.get(u, { headers: { 'User-Agent': 'Ariya-connect-windows-build' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (hops <= 0) return reject(new Error(`too many redirects for ${u}`));
          return doGet(res.headers.location, hops - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${u}`));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }).on('error', reject);
    };
    doGet(url, 5);
  });
}

// ساخت icon.ico با جاسازی PNG داخل ICO (معتبر در ویندوز ویستا به بعد).
function pngToIco(png) {
  // ابعاد را از هدر IHDR می‌خوانیم؛ بالای ۲۵۵ یعنی بایت ۰ در ICO.
  let w = 0, h = 0;
  if (png.length > 24 && png.readUInt32BE(12) === 0x49484452) {
    w = png.readUInt32BE(16);
    h = png.readUInt32BE(20);
  }
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count
  const entry = Buffer.alloc(16);
  entry[0] = w >= 256 ? 0 : w;
  entry[1] = h >= 256 ? 0 : h;
  entry[2] = 0; // colors
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bit count
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(6 + 16, 12); // offset
  return Buffer.concat([header, entry, png]);
}

async function main() {
  fs.mkdirSync(path.join(ROOT, 'assets', 'fonts'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'src', 'mobile', 'images'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'src', 'mobile', 'fonts'), { recursive: true });
  for (const f of FILES) {
    const dest = path.join(ROOT, f.dest);
    if (!FORCE && fs.existsSync(dest) && fs.statSync(dest).size > 1000) {
      console.log(`[assets] already present: ${f.dest}`);
      continue;
    }
    try {
      const data = await download(f.url, f.dest);
      fs.writeFileSync(dest, data);
      console.log(`[assets] downloaded ${f.dest} (${(data.length / 1024).toFixed(0)} KB)`);
    } catch (e) {
      if (f.required) {
        console.error(`[assets] FAILED (required): ${f.dest}: ${e.message}`);
        process.exit(1);
      }
      console.warn(`[assets] skipped (optional): ${f.dest}: ${e.message}`);
    }
  }
  // icon.ico از لوگو
  const icoDest = path.join(ROOT, 'assets', 'icon.ico');
  const logoPath = path.join(ROOT, 'assets', 'aria-logo.png');
  if ((!FORCE && fs.existsSync(icoDest) && fs.statSync(icoDest).size > 1000) || !fs.existsSync(logoPath)) {
    if (fs.existsSync(icoDest)) console.log('[assets] already present: assets/icon.ico');
    return;
  }
  try {
    const png = fs.readFileSync(logoPath);
    if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('logo is not a PNG file');
    fs.writeFileSync(icoDest, pngToIco(png));
    console.log('[assets] built assets/icon.ico from aria-logo.png');
  } catch (e) {
    console.error(`[assets] icon build failed: ${e.message}`);
    process.exit(1);
  }
}

main();
