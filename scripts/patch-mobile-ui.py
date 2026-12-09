#!/usr/bin/env python3
"""Patch the copied mobile UI (src/mobile/ui.js + index.html) for Windows.

Only the Windows copy is patched; the mobile source is untouched.
Patches:
 1. API_BASE: Vercel panel -> filter.copilot-microsoft.ir (primary Windows panel).
    The Native.panelRequest fallback below reaches the Render panel too.
 2. panelFetch fallback: Android's synchronous Native.panelRequest cannot
    exist in Electron, so fall back to the async window.aria.panelRequest
    (main-process fetch, bypasses the system proxy).
"""
import pathlib
root = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'mobile'

ui = root / 'ui.js'
text = ui.read_text(encoding='utf-8')
assert "const API_BASE = 'https://panel-filtershekan1.vercel.app';" in text
text = text.replace(
    "const API_BASE = 'https://panel-filtershekan1.vercel.app';",
    "const API_BASE = 'https://filter.copilot-microsoft.ir'; // Windows: primary panel (Vercel in mobile)")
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
ui.write_text(text, encoding='utf-8')

html = root / 'index.html'
h = html.read_text(encoding='utf-8')
assert '<script src="telegram-link.js"></script>' in h
# windows-bridge.js must load BEFORE ui.js so window.Native exists.
h = h.replace(
    '<script src="telegram-link.js"></script>',
    '<script src="windows-bridge.js"></script><script src="telegram-link.js"></script>')
html.write_text(h, encoding='utf-8')
print('patched src/mobile/ui.js + index.html')
