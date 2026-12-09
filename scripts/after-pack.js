// scripts/after-pack.js — afterPack hook for electron-builder.
// Trims files Electron ships that this app never uses, so the installer
// stays small enough to upload to GitHub (browser file inputs reject
// files above ~120 MB; the full build was 148 MB).
//  - locales: keep only en-US (Chromium fallback) and fa (app language);
//    the other 53 language packs are never used by this Persian app.
//  - LICENSES.chromium.html: documentation only, not needed at runtime.
// Safe: if a locale is missing, Chromium falls back to en-US; the app's
// own UI is HTML and does not depend on these files.
const fs = require('fs');
const path = require('path');

module.exports = async function (context) {
  const outDir = context.appOutDir;
  const localesDir = path.join(outDir, 'locales');
  const keep = new Set(['en-US.pak', 'fa.pak']);
  let removed = 0;
  if (fs.existsSync(localesDir)) {
    for (const name of fs.readdirSync(localesDir)) {
      if (!keep.has(name)) {
        fs.unlinkSync(path.join(localesDir, name));
        removed++;
      }
    }
  }
  const licenses = path.join(outDir, 'LICENSES.chromium.html');
  if (fs.existsSync(licenses)) {
    fs.unlinkSync(licenses);
    removed++;
  }
  console.log(`[after-pack] trimmed ${removed} unused files (locales, licenses)`);
};
