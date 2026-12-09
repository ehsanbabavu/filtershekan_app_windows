// download-prereqs.js — پیش‌نیازهای نصب‌کننده ویندوز را دانلود می‌کند.
// - VC++ Redistributable x64 از مایکروسافت (برای sing-box / Electron روی ویندوز تمیز)
// - wintun.dll نسخه amd64 از wintun.net (برای حالت TUN در آینده؛ فعلاً فقط کنار sing-box می‌نشیند)
// اگر دانلود ناموفق باشد، با هشدار رد می‌شود تا بیلد متوقف نشود؛ نصب‌کننده
// بدون آن‌ها هم کار می‌کند، چون sing-box باینری Go است و Electron ران‌تایم خودش را دارد.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const resourcesDir = path.join(__dirname, '..', 'resources');
fs.mkdirSync(resourcesDir, { recursive: true });

function download(url, dest) {
  return new Promise((resolve) => {
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100000) {
      console.log(`[prereqs] already present: ${dest}`);
      return resolve(true);
    }
    console.log(`[prereqs] downloading ${url}`);
    const file = fs.createWriteStream(dest);
    const req = https.get(url, { headers: { 'User-Agent': 'Ariya-Connect-Builder/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        try { fs.unlinkSync(dest); } catch {}
        return download(res.headers.location, dest).then(resolve);
      }
      if (res.statusCode !== 200) {
        file.close();
        try { fs.unlinkSync(dest); } catch {}
        console.log(`[prereqs] WARNING: ${url} -> HTTP ${res.statusCode}, skipped`);
        return resolve(false);
      }
      res.pipe(file);
      file.on('finish', () => { file.close(); console.log(`[prereqs] saved ${dest}`); resolve(true); });
    });
    req.on('error', (e) => {
      try { file.close(); fs.unlinkSync(dest); } catch {}
      console.log(`[prereqs] WARNING: download failed (${e.message}), skipped`);
      resolve(false);
    });
    req.setTimeout(60000, () => { req.destroy(new Error('timeout')); });
  });
}

(async () => {
  // 1) VC++ Redistributable x64 (Microsoft, ~24 MB)
  await download(
    'https://aka.ms/vs/17/release/vc_redist.x64.exe',
    path.join(resourcesDir, 'vc_redist.x64.exe')
  );
  // 2) Wintun 0.14.1 — zip رسمی؛ فقط wintun.dll نسخه amd64 را بیرون می‌کشیم.
  const zipPath = path.join(resourcesDir, 'wintun-0.14.1.zip');
  const ok = await download('https://www.wintun.net/builds/wintun-0.14.1.zip', zipPath);
  const dllPath = path.join(resourcesDir, 'wintun.dll');
  if (ok && !fs.existsSync(dllPath)) {
    try {
      // unzip با powershell روی لینوکس نیست؛ با python zipfile بیرون می‌کشیم.
      execFileSync('python3', ['-c',
        `import zipfile; z=zipfile.ZipFile(${JSON.stringify(zipPath)}); z.extract('wintun/bin/amd64/wintun.dll', '/tmp'); ` +
        `import shutil; shutil.copy('/tmp/wintun/bin/amd64/wintun.dll', ${JSON.stringify(dllPath)})`],
        { stdio: 'inherit' });
      console.log(`[prereqs] saved ${dllPath}`);
    } catch (e) {
      console.log(`[prereqs] WARNING: could not extract wintun.dll (${e.message}), skipped`);
    }
  } else if (fs.existsSync(dllPath)) {
    console.log(`[prereqs] already present: ${dllPath}`);
  }
  try { fs.unlinkSync(zipPath); } catch {}
  console.log('[prereqs] done');
})();
