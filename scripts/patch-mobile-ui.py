#!/usr/bin/env python3
"""Patch the copied mobile UI (src/mobile/ui.js + index.html) for Windows.

Only the Windows copy is patched; the mobile source is untouched.
Patches:
 1. API_BASE is left as the Vercel panel (same as mobile). All parts
    of the app use only the Vercel panel; there is no Render fallback.
 2. panelFetch fallback: Android's synchronous Native.panelRequest cannot
    exist in Electron, so fall back to the async window.aria.panelRequest
    (main-process fetch, bypasses the system proxy).
 3. Registration device id: the bridge returns a stable per-PC id; the
    bound device string is prefixed "windows:" instead of "android:".
 4. index.html: load windows-bridge.js first; hide the app-routing card
    and the Android APK update box/button for good (system proxy cannot
    be limited to specific apps; no APK update on Windows).
"""
import pathlib
root = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'mobile'

ui = root / 'ui.js'
text = ui.read_text(encoding='utf-8')
assert "const API_BASE = 'https://panel-filtershekan1.vercel.app';" in text
# API_BASE stays Vercel (same as mobile); no change needed.
old_fallback = """    let result;
    try {
      result = JSON.parse(Native.panelRequest(JSON.stringify({
        method: rest.method || 'GET',
        path: parsed.pathname + parsed.search,
        headers,
        body: typeof rest.body === 'string' ? rest.body : null
      })));
    } catch (_) { throw error; }"""
new_fallback = """    let result;
    try {
      // Windows: no synchronous Native.panelRequest in Electron; use the
      // async main-process panel request (bypasses the system proxy).
      if (!window.aria || typeof window.aria.panelRequest !== 'function') throw error;
      result = await window.aria.panelRequest({
        method: rest.method || 'GET',
        path: parsed.pathname + parsed.search,
        headers,
        body: typeof rest.body === 'string' ? rest.body : null
      });
    } catch (_) { throw error; }"""
assert old_fallback in text, 'panelFetch fallback block not found'
text = text.replace(old_fallback, new_fallback)
assert "return `android:${androidId}`;" in text, 'device id prefix not found'
text = text.replace("return `android:${androidId}`;", "return `windows:${androidId}`;")
ui.write_text(text, encoding='utf-8')

html = root / 'index.html'
h = html.read_text(encoding='utf-8')
assert '<script src="telegram-link.js"></script>' in h
# windows-bridge.js must load BEFORE ui.js so window.Native exists.
h = h.replace(
    '<script src="telegram-link.js"></script>',
    '<script src="windows-bridge.js"></script><script src="telegram-link.js"></script>')
# Windows: hide the app-routing card for good (ui.js re-shows it, and the
# bridge's one-time hide loses that race); system proxy cannot be limited
# to specific Windows apps.
if '#appRoutingCard{display:none !important}' not in h:
    h = h.replace(
        '<link rel="stylesheet" href="ui.css">',
        '<link rel="stylesheet" href="ui.css">\n<style>/* Windows: مدیریت برنامه‌های مجاز و آپدیت APK اندروید در ویندوز نیست. */\n#appRoutingCard,#appUpdateButton,#appUpdateBox{display:none !important}</style>')
html.write_text(h, encoding='utf-8')
print('patched src/mobile/ui.js + index.html')
