// scripts/download-singbox.js
// دانلود هسته sing-box ویندوز (amd64) در صورت نبودن فایل resources/sing-box.exe
// نسخه پین‌شده: v1.14.8 — https://github.com/SagerNet/sing-box/releases
// این فایل عمداً در .gitignore است تا ریپو سبک بماند؛ هنگام build دوباره دانلود می‌شود.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const VERSION = '1.14.8';
const ZIP_URL = `https://github.com/SagerNet/sing-box/releases/download/v${VERSION}/sing-box-${VERSION}-windows-amd64.zip`;
const DEST = path.join(__dirname, '..', 'resources', 'sing-box.exe');

if (fs.existsSync(DEST) && fs.statSync(DEST).size > 1_000_000) {
  console.log(`[sing-box] already present: ${DEST} (${(fs.statSync(DEST).size / 1048576).toFixed(1)} MB)`);
  process.exit(0);
}

const tmpZip = path.join(__dirname, '..', 'resources', `sing-box-${VERSION}-windows-amd64.zip`);
console.log(`[sing-box] downloading ${ZIP_URL} ...`);
const file = fs.createWriteStream(tmpZip);
https.get(ZIP_URL, { headers: { 'User-Agent': 'Ariya-connect-windows-build' } }, (res) => {
  if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
    https.get(res.headers.location, (r2) => r2.pipe(file).on('finish', () => file.close(extract)));
    return;
  }
  if (res.statusCode !== 200) {
    console.error(`[sing-box] download failed: HTTP ${res.statusCode}`);
    process.exit(1);
  }
  res.pipe(file).on('finish', () => file.close(extract));
}).on('error', (e) => { console.error('[sing-box] download error:', e.message); process.exit(1); });

function extract() {
  console.log('[sing-box] extracting...');
  try {
    if (process.platform === 'win32') {
      execFileSync('powershell', ['-NoProfile', '-Command',
        `Expand-Archive -Force '${tmpZip}' -DestinationPath '${path.join(__dirname, '..', 'resources', 'singbox-tmp')}'`], { stdio: 'inherit' });
      const found = findExe(path.join(__dirname, '..', 'resources', 'singbox-tmp'));
      fs.copyFileSync(found, DEST);
      fs.rmSync(path.join(__dirname, '..', 'resources', 'singbox-tmp'), { recursive: true, force: true });
    } else {
      execFileSync('unzip', ['-o', '-q', tmpZip, '-d', path.join(__dirname, '..', 'resources', 'singbox-tmp')], { stdio: 'inherit' });
      const found = findExe(path.join(__dirname, '..', 'resources', 'singbox-tmp'));
      fs.copyFileSync(found, DEST);
      fs.rmSync(path.join(__dirname, '..', 'resources', 'singbox-tmp'), { recursive: true, force: true });
    }
    fs.unlinkSync(tmpZip);
    console.log(`[sing-box] ready: ${DEST} (${(fs.statSync(DEST).size / 1048576).toFixed(1)} MB)`);
  } catch (e) {
    console.error('[sing-box] extract failed:', e.message);
    process.exit(1);
  }
}

function findExe(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findExe(p); if (r) return r; }
    else if (e.name.toLowerCase() === 'sing-box.exe') return p;
  }
  return null;
}
