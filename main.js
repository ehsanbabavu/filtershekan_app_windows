// main.js — پردازش اصلی Ariya_connect_Portable
// پنجره عمودی موبایل‌مانند + ارتباط با پنل + مدیریت هسته sing-box
const { app, BrowserWindow, ipcMain, shell, session: electronSession, net: electronNet } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');

const APP_VERSION = '1.0.4';
const PANEL_PRIMARY = 'https://filter.copilot-microsoft.ir';
const PANEL_FALLBACK = 'https://panel-filtershekan.onrender.com';
const SINGBOX_VERSION = '1.14.8';
const LOCAL_PORT = 10808; // درگاه mixed inbound محلی sing-box
const CLASH_PORT = 20123; // درگاه Clash API محلی sing-box برای آمار ترافیک (GET /connections)

const userDataDir = app.getPath('userData');
const storePath = path.join(userDataDir, 'aria-store.json');
const singboxConfigPath = path.join(userDataDir, 'sing-box-config.json');

// ---------- ذخیره‌سازی محلی (توکن و تنظیمات؛ هرگز در ریپو کامیت نمی‌شود) ----------
function loadStore() {
  try { return JSON.parse(fs.readFileSync(storePath, 'utf8')); }
  catch { return { deviceId: crypto.randomUUID(), settings: { autoConnect: false, runAtStartup: false } }; }
}
let store = loadStore();
if (!store.deviceId) store.deviceId = crypto.randomUUID();
if (!store.settings) store.settings = { autoConnect: false, runAtStartup: false };
// B5: شماره گزارش presence باید بین اتصال‌ها ماندگار باشد (موبایل آن را در
// localStorage نگه می‌دارد)؛ پنل sequence کمتر از ۱ را رد می‌کند.
if (!Number.isSafeInteger(store.presenceSequence) || store.presenceSequence < 0) store.presenceSequence = 0;
function saveStore() {
  try { fs.mkdirSync(userDataDir, { recursive: true }); fs.writeFileSync(storePath, JSON.stringify(store, null, 2)); } catch (e) { console.error('store save failed', e); }
}
saveStore();

function singboxExePath() {
  const packaged = path.join(process.resourcesPath, 'sing-box.exe');
  if (fs.existsSync(packaged)) return packaged;
  const dev = path.join(__dirname, 'resources', 'sing-box.exe');
  if (fs.existsSync(dev)) return dev;
  return packaged; // مسیر مورد انتظار؛ نبودنش در connect گزارش می‌شود
}

// ---------- کلاینت پنل (با fallback به دامنه دوم) ----------
// API واقعی پنل (بررسی‌شده از server/mobile.ts در ehsanbabavu/panel-filtershekan1):
//   POST /api/mobile?action=login    {identity, password, deviceId} -> {token, id, name, username}
//   POST /api/mobile?action=register {name, identity, password, deviceId} -> توکن + اشتراک آزمایشی
//   GET  /api/mobile?action=me       (Bearer) -> {id, name, username, createdAt}
//   GET  /api/mobile?action=usage    (Bearer) -> {plan, subscriptionQuotaBytes, subscriptionUsedBytes,
//        subscriptionExpiresAt, canConnect, ...}
//   GET  /api/mobile?action=plans    (Bearer) -> [{id, name, description, priceToman, quotaBytes,
//        durationDays, simultaneousDevices, features}]
//   GET  /api/mobile?action=proxy    (Bearer) -> {proxyId, name, host, port, username, password, type:'socks5'}
//   POST /api/mobile?action=connect  (Bearer) -> {success, reserved, ...subscription}
//   POST /api/mobile?action=presence (Bearer) {connected, sequence, cumulativeBytes?}
//   POST /api/mobile?action=payment-create {planId} -> {paymentId, paymentUrl, ...}
//   GET  /api/mobile?action=devices  (Bearer)
//   GET  /api/health -> {status:'ok', database:'connected'}
async function panelFetch(action, { method = 'GET', body = null, auth = false, query = null } = {}) {
  const bases = [PANEL_PRIMARY, PANEL_FALLBACK]
    .filter((b, i, a) => a.indexOf(b) === i);
  let lastError = null;
  for (const base of bases) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const qs = query
        ? '&' + new URLSearchParams(query).toString()
        : '';
      const res = await electronNet.fetch(`${base}/api/mobile?action=${encodeURIComponent(action)}${qs}`, {
        method,
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(auth && store.token ? { Authorization: `Bearer ${store.token}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      clearTimeout(timer);
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = { message: text || `خطای سرور (${res.status})` }; }
      // B7: مثل موبایل (clearAccount) با 401 باید به صفحه ورود برگردیم؛
      // فقط پاک‌کردن توکن کافی نیست، رندرر را هم خبر می‌کنیم.
      if (res.status === 401) { store.token = null; store.user = null; saveStore(); broadcastAuthExpired(); }
      return { ok: res.ok, status: res.status, data, base };
    } catch (e) {
      lastError = e; // دامنه بعدی را امتحان کن
    }
  }
  throw new Error(lastError ? `ارتباط با پنل برقرار نشد: ${lastError.message}` : 'ارتباط با پنل برقرار نشد.');
}

// B21: سلامت پنل تا ۶۰ ثانیه کش می‌شود تا settings:get در هر فراخوانی
// تا ۲۰ ثانیه معطل نماند و راه‌اندازی کند نشود.
let healthCache = null;
let healthCacheAt = 0;
async function panelHealth() {
  if (healthCache && Date.now() - healthCacheAt < 60000) return healthCache;
  for (const base of [PANEL_PRIMARY, PANEL_FALLBACK]) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await electronNet.fetch(`${base}/api/health`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        healthCache = { ok: true, base, data: await res.json().catch(() => ({})) };
        healthCacheAt = Date.now();
        return healthCache;
      }
    } catch { /* بعدی */ }
  }
  healthCache = { ok: false };
  healthCacheAt = Date.now();
  return healthCache;
}

// ---------- پروکسی سیستم ویندوز (فقط win32) ----------
// اتصال واقعی از نوع TUN در این نسخه نیست؛ sing-box روی 127.0.0.1:10808 گوش می‌دهد
// و پروکسی سیستم ویندوز به آن اشاره می‌کند تا مرورگر و برنامه‌ها از تونل رد شوند.
function runPowershell(script) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'فقط در ویندوز پشتیبانی می‌شود.' });
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, error: stderr || err.message });
      resolve({ ok: true, stdout });
    });
  });
}
const PROXY_REFRESH_PS = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class WinInet { [DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }
"@;
[WinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null;
[WinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null;
`;
async function setSystemProxy(enable) {
  if (process.platform !== 'win32') return { ok: false, error: 'تنظیم پروکسی سیستم فقط در ویندوز انجام می‌شود.' };
  const key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  const script = enable
    ? `Set-ItemProperty -Path '${key}' -Name ProxyEnable -Value 1; Set-ItemProperty -Path '${key}' -Name ProxyServer -Value '127.0.0.1:${LOCAL_PORT}'; ${PROXY_REFRESH_PS}`
    : `Set-ItemProperty -Path '${key}' -Name ProxyEnable -Value 0; ${PROXY_REFRESH_PS}`;
  return runPowershell(script);
}

// ---------- پروکسی تونل برای درخواست‌های پنل ----------
// دامنه پنل در ایران فیلتر است. fetch معمولی Node پروکسی سیستم را
// نمی‌بیند، پس بعد از اتصال، درخواست‌های پنل (اشتراک، پشتیبانی، presence)
// با fetch مستقیم شکست می‌خوردند و اشتراک و پیام‌های پشتیبانی نمایش
// داده نمی‌شدند. net.fetch الکترون از شبکه کرومیوم استفاده می‌کند و به
// پروکسی session احترام می‌گذارد؛ پس بعد از اتصال، session را روی
// inbound محلی sing-box می‌گذاریم تا همه درخواست‌های پنل (از main و از
// رندرر) از تونل رد شوند. قطع اتصال پروکسی را به حالت سیستم برمی‌گرداند
// تا درخواست‌ها به درگاه مرده نروند.
async function applyTunnelProxy() {
  try {
    await electronSession.defaultSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: `socks5://127.0.0.1:${LOCAL_PORT}`,
    });
  } catch (e) { console.error('applyTunnelProxy failed', e); }
}
async function clearTunnelProxy() {
  try {
    await electronSession.defaultSession.setProxy({ mode: 'system' });
  } catch (e) { /* نادیده */ }
}

// ---------- مدیریت VPN با sing-box ----------
let singboxProc = null;
let vpnState = { connected: false, proxyName: null, startedAt: null, error: null, guest: false };
let presenceTimer = null;
// B18: شماره نسل اتصال؛ logout آن را زیاد می‌کند تا پاسخ دیررس یک اتصال
// در حال انجام بعد از خروج نتواند پروکسی را روشن کند.
let connectGeneration = 0;
// B5 + کارت‌های rx/tx: cumulativeBytes فقط وقتی فرستاده می‌شود که مقدار
// واقعی داشته باشیم. آمار از Clash API داخلی sing-box می‌آید:
// GET http://127.0.0.1:20123/connections -> {download, upload} تجمعی از
// زمان شروع sing-box. /traffic فقط دلتا استریم می‌کند و مناسب نیست.
let cumulativeBytesKnown = null;
// ترافیک جلسه: baseline اولین snapshot، بعد rx/tx = مقدار فعلی منهای baseline.
let clashSecret = null;
let clashApiAvailable = false;
let trafficBaseline = null; // {down, up} یا null
let sessionTraffic = { rx: 0, tx: 0, source: 'none' }; // source: clash | panel | none
let trafficTimer = null;

function broadcastTraffic() {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('traffic:event', { ...sessionTraffic });
}
async function fetchClashConnections() {
  // GET /connections با secret تصادفی جلسه؛ بدون secret هم 401 می‌دهد.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(`http://127.0.0.1:${CLASH_PORT}/connections`, {
      signal: ctrl.signal,
      headers: clashSecret ? { Authorization: `Bearer ${clashSecret}` } : {},
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch { clearTimeout(timer); return null; }
}
function stopTrafficPolling() {
  if (trafficTimer) { clearInterval(trafficTimer); trafficTimer = null; }
}
// پاسخ Clash API sing-box: مجموع‌ها downloadTotal/uploadTotal هستند
// (download/upload فقط برای هر اتصال جداگانه است). نسخه قبلی download را
// می‌خواند و همیشه null می‌گرفت، پس کارت‌ها همیشه صفر می‌ماندند.
function clashTotals(snap) {
  if (!snap || typeof snap !== 'object') return null;
  const down = typeof snap.downloadTotal === 'number' ? snap.downloadTotal
    : (typeof snap.download === 'number' ? snap.download : null);
  const up = typeof snap.uploadTotal === 'number' ? snap.uploadTotal
    : (typeof snap.upload === 'number' ? snap.upload : null);
  if (down === null || up === null) return null;
  return { down, up };
}
function beginClashInterval(baseline) {
  trafficBaseline = baseline;
  sessionTraffic = { rx: 0, tx: 0, source: 'clash' };
  cumulativeBytesKnown = 0;
  broadcastTraffic();
  trafficTimer = setInterval(async () => {
    const s = clashTotals(await fetchClashConnections());
    if (!s) return;
    sessionTraffic.rx = Math.max(0, s.down - trafficBaseline.down);
    sessionTraffic.tx = Math.max(0, s.up - trafficBaseline.up);
    sessionTraffic.source = 'clash';
    cumulativeBytesKnown = sessionTraffic.rx + sessionTraffic.tx;
    broadcastTraffic();
  }, 2000);
}
async function tryStartClashPolling() {
  const t = clashTotals(await fetchClashConnections());
  if (!t) return false;
  stopTrafficPolling();
  clashApiAvailable = true;
  beginClashInterval(t);
  return true;
}
async function startTrafficPolling() {
  stopTrafficPolling();
  // sing-box ممکن است لحظه‌ای دیرتر از inbound، Clash API را بالا بیاورد؛
  // نسخه قبلی فقط یک بار snapshot می‌گرفت و با یک خطای لحظه‌ای برای
  // همیشه به حالت fallback می‌رفت. حالا تا ۱۰ ثانیه تلاش می‌کنیم.
  for (let i = 0; i < 20; i++) {
    const t = clashTotals(await fetchClashConnections());
    if (t) {
      clashApiAvailable = true;
      beginClashInterval(t);
      return true;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  // Fallback صادقانه: Clash API در دسترس نیست؛ عدد جعل نمی‌کنیم.
  // کارت‌ها صفر می‌مانند، اما هر ۱۵ ثانیه دوباره امتحان می‌کنیم تا اگر
  // API دیر بالا آمد، کارت‌ها روشن شوند.
  // توجه: مصرف کل اشتراک از پنل را به‌عنوان عدد جلسه نشان نمی‌دهیم، چون
  // ui.js همان عدد را به‌عنوان cumulativeBytes به پنل گزارش می‌کند و
  // گزارش presence خراب می‌شود.
  clashApiAvailable = false;
  trafficBaseline = null;
  sessionTraffic = { rx: 0, tx: 0, source: 'panel' };
  broadcastTraffic();
  trafficTimer = setInterval(() => { void tryStartClashPolling(); }, 15000);
  return false;
}

function validateProxy(proxy) {
  // مثل parseServerProxy موبایل (ui.js): هاست غیرخالی بدون فاصله،
  // پورت عدد صحیح ۱ تا ۶۵۵۳۵.
  if (!proxy || typeof proxy !== 'object') return 'مشخصات ساکس دریافتی از سرور معتبر نیست.';
  const port = Number(proxy.port);
  if (typeof proxy.host !== 'string' || !proxy.host.trim() || /\s/.test(proxy.host) ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    return 'مشخصات ساکس دریافتی از سرور معتبر نیست.';
  }
  return null;
}

function waitForPort(port, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const start = Date.now();
    (function tryOnce() {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.end(); resolve(true); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() - start > timeoutMs) resolve(false);
        else setTimeout(tryOnce, 300);
      });
    })();
  });
}

function singboxConfigFor(proxy) {
  return {
    log: { level: 'warn', timestamp: true },
    // آمار ترافیک: Clash API داخلی روی 127.0.0.1:20123 با secret تصادفی
    // جلسه (فقط در حافظه، هرگز در ریپو یا لاگ نوشته نمی‌شود).
    experimental: { clash_api: { external_controller: `127.0.0.1:${CLASH_PORT}`, secret: clashSecret || undefined } },
    inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: LOCAL_PORT }],
    outbounds: [
      {
        type: 'socks', tag: 'proxy', server: proxy.host, server_port: Number(proxy.port),
        username: proxy.username || undefined, password: proxy.password || undefined, version: '5',
      },
      { type: 'direct', tag: 'direct' },
    ],
    route: { final: 'proxy' },
  };
}

async function reportPresence(connected) {
  if (!store.token) return;
  try {
    // B5: شماره گزارش در aria-store.json ماندگار است و هر بار زیاد می‌شود؛
    // پنل sequence کمتر از ۱ را رد می‌کند.
    store.presenceSequence = (store.presenceSequence || 0) + 1;
    saveStore();
    const body = { connected, sequence: store.presenceSequence };
    if (cumulativeBytesKnown !== null) body.cumulativeBytes = cumulativeBytesKnown;
    await panelFetch('presence', { method: 'POST', auth: true, body });
  } catch (e) { console.error('presence failed', e.message); }
}

function startPresenceHeartbeat() {
  stopPresenceHeartbeat();
  presenceTimer = setInterval(() => reportPresence(true), 25000);
}
function stopPresenceHeartbeat() { if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; } }

async function startSingboxWithProxy(proxy, generation) {
  // اجرای sing-box با یک پروکسی اعتبارسنجی‌شده + پروکسی سیستم.
  // generation برای لغو اتصال در حال انجام است (B18).
  const exe = singboxExePath();
  if (!fs.existsSync(exe)) {
    return { ok: false, message: 'هسته sing-box پیدا نشد. از تنظیمات «دانلود هسته sing-box» را بزنید.', needSingbox: true };
  }
  // secret تصادفی جلسه برای Clash API؛ قبل از نوشتن کانفیگ ساخته می‌شود.
  clashSecret = crypto.randomBytes(16).toString('hex');
  clashApiAvailable = false;
  trafficBaseline = null;
  sessionTraffic = { rx: 0, tx: 0, source: 'none' };
  cumulativeBytesKnown = null;
  fs.writeFileSync(singboxConfigPath, JSON.stringify(singboxConfigFor(proxy), null, 2));
  await vpnDisconnectSilent();
  if (generation !== undefined && generation !== connectGeneration) return { ok: false, cancelled: true, message: 'اتصال لغو شد.' };
  singboxProc = spawn(exe, ['run', '-c', singboxConfigPath], { windowsHide: true });
  singboxProc.on('error', (e) => { vpnState = { connected: false, proxyName: null, startedAt: null, error: e.message, guest: false }; broadcastVpn(); });
  singboxProc.on('exit', (code) => {
    // B2: کرش sing-box نباید پروکسی سیستم را روی درگاه مرده روشن رها کند؛
    // اگر هنوز متصل بودیم، پروکسی را خاموش و آفلاین را گزارش می‌کنیم.
    if (vpnState.connected) {
      vpnState = { connected: false, proxyName: null, startedAt: null, error: `هسته sing-box متوقف شد (کد ${code})`, guest: false };
      broadcastVpn();
      stopPresenceHeartbeat();
      stopTrafficPolling();
      setSystemProxy(false).catch(() => {});
      clearTunnelProxy().catch(() => {});
      reportPresence(false).catch(() => {});
    }
  });
  const up = await waitForPort(LOCAL_PORT, 10000);
  if (generation !== undefined && generation !== connectGeneration) {
    await vpnDisconnectSilent();
    return { ok: false, cancelled: true, message: 'اتصال لغو شد.' };
  }
  if (!up || singboxProc.exitCode !== null) {
    await vpnDisconnectSilent();
    return { ok: false, message: 'هسته sing-box بالا نیامد. دوباره تلاش کنید یا لاگ را بررسی کنید.' };
  }
  // آمار ترافیک را قبل از روشن‌کردن پروکسی سیستم شروع کن تا baseline
  // درست باشد؛ اگر Clash API نباشد، startTrafficPolling خودش به
  // fallback پنل می‌رود و عدد جعل نمی‌شود.
  await startTrafficPolling();
  if (generation !== undefined && generation !== connectGeneration) {
    await vpnDisconnectSilent();
    return { ok: false, cancelled: true, message: 'اتصال لغو شد.' };
  }
  const px = await setSystemProxy(true);
  if (!px.ok) {
    await vpnDisconnectSilent();
    return { ok: false, message: `تنظیم پروکسی سیستم ویندوز ناموفق بود: ${px.error || ''}` };
  }
  // درخواست‌های پنل (اشتراک، پشتیبانی) از این به بعد از تونل رد شوند.
  await applyTunnelProxy();
  return { ok: true };
}

async function vpnConnect() {
  if (vpnState.connected) return { ok: true, ...vpnState };
  if (process.platform !== 'win32') {
    return { ok: false, message: 'اتصال VPN فقط روی ویندوز تست و پشتیبانی می‌شود؛ این نسخه روی لینوکس اجرا شده است.' };
  }
  if (!store.token) return { ok: false, message: 'برای اتصال اول وارد حساب شوید.' };
  const generation = ++connectGeneration;
  try {
    // B1: ترتیب درست مثل موبایل (toggleConnection در ui.js):
    // ۱) بررسی اشتراک ۲) گرفتن پروکسی و اعتبارسنجی آن ۳) رزرو اتصال در پنل.
    // رزرو قبل از گرفتن پروکسی، در صورت خطا یک جای دستگاه را تا ۹۰ ثانیه اشغال می‌کند.
    const usage = await panelFetch('usage', { auth: true });
    if (generation !== connectGeneration) return { ok: false, cancelled: true, message: 'اتصال لغو شد.' };
    if (usage.ok && usage.data && usage.data.canConnect === false) {
      return { ok: false, message: usage.data.message || 'اشتراک شما اجازه اتصال نمی‌دهد.' };
    }
    // ۲) گرفتن یک پروکسی SOCKS5 فعال از پنل (هرگز پروکسی ثابت در سورس نیست)
    const proxyRes = await panelFetch('proxy', { auth: true });
    if (generation !== connectGeneration) return { ok: false, cancelled: true, message: 'اتصال لغو شد.' };
    if (!proxyRes.ok) return { ok: false, message: proxyRes.data?.message || 'پروکسی فعالی از پنل دریافت نشد.' };
    const proxy = proxyRes.data;
    const proxyError = validateProxy(proxy);
    if (proxyError) return { ok: false, message: proxyError };
    store.lastProxy = { name: proxy.name, host: proxy.host, port: proxy.port, proxyId: proxy.proxyId };
    saveStore();
    // ۳) رزرو اتصال در پنل (بررسی اشتراک، محدودیت دستگاه، حالت تعمیرات)
    const reserved = await panelFetch('connect', { method: 'POST', auth: true, body: { deviceId: store.deviceId } });
    if (generation !== connectGeneration) return { ok: false, cancelled: true, message: 'اتصال لغو شد.' };
    if (!reserved.ok) return { ok: false, message: reserved.data?.message || 'پنل اجازه اتصال نداد.' };
    // ۴) اجرای sing-box + پروکسی سیستم
    const started = await startSingboxWithProxy(proxy, generation);
    if (!started.ok) return started;
    vpnState = { connected: true, proxyName: proxy.name || 'سرور', startedAt: Date.now(), error: null, guest: false };
    await reportPresence(true);
    startPresenceHeartbeat();
    broadcastVpn();
    return { ok: true, ...vpnState, proxy };
  } catch (e) {
    await vpnDisconnectSilent();
    return { ok: false, message: e.message || 'خطای نامشخص در اتصال.' };
  }
}

// اتصال مهمان با کد تلگرام: بدون حساب و بدون رزرو پنل؛ فقط با پروکسی‌ای که
// خود پنل در پاسخ guest-connect برگردانده باشد (اعتبارسنجی مثل موبایل).
async function vpnGuestConnect(proxy) {
  if (vpnState.connected) return { ok: true, ...vpnState };
  if (process.platform !== 'win32') {
    return { ok: false, message: 'اتصال VPN فقط روی ویندوز تست و پشتیبانی می‌شود.' };
  }
  const proxyError = validateProxy(proxy);
  if (proxyError) return { ok: false, message: proxyError };
  const generation = ++connectGeneration;
  const started = await startSingboxWithProxy(proxy, generation);
  if (!started.ok) return started;
  store.lastProxy = { name: proxy.name, host: proxy.host, port: proxy.port, proxyId: proxy.proxyId };
  saveStore();
  vpnState = { connected: true, proxyName: proxy.name || 'سرور مهمان', startedAt: Date.now(), error: null, guest: true };
  broadcastVpn();
  return { ok: true, ...vpnState, proxy };
}

// اتصال از رابط موبایل (src/mobile/ui.js): ui.js خودش اشتراک را بررسی
// کرده، پروکسی را از پنل گرفته و اتصال را در پنل رزرو کرده است؛ اینجا
// فقط sing-box را با همان پروکسی بالا می‌آوریم. presence را هم main
// گزارش می‌کند (مثل vpnConnect) و هم ui.js با cumulativeBytes —
// در اندروید هم همین دو گزارش‌دهنده وجود دارند.
async function vpnConnectProxy(proxy) {
  if (vpnState.connected) return { ok: true, ...vpnState };
  if (process.platform !== 'win32') {
    return { ok: false, message: 'اتصال VPN فقط روی ویندوز تست و پشتیبانی می‌شود.' };
  }
  const proxyError = validateProxy(proxy);
  if (proxyError) return { ok: false, message: proxyError };
  const generation = ++connectGeneration;
  const started = await startSingboxWithProxy(proxy, generation);
  if (!started.ok) return started;
  store.lastProxy = { name: proxy.name, host: proxy.host, port: proxy.port, proxyId: proxy.proxyId };
  saveStore();
  vpnState = { connected: true, proxyName: proxy.name || 'سرور', startedAt: Date.now(), error: null, guest: !!proxy.guest };
  if (store.token) { await reportPresence(true); startPresenceHeartbeat(); }
  broadcastVpn();
  return { ok: true, ...vpnState, proxy };
}

async function vpnDisconnectSilent() {
  stopPresenceHeartbeat();
  stopTrafficPolling();
  await clearTunnelProxy();
  // sessionTraffic را اینجا صفر نمی‌کنیم؛ vpnDisconnect اول reportPresence(false)
  // را با آخرین cumulativeBytes می‌فرستد و بعد صفر می‌کند.
  // وضعیت را اول قطع می‌کنیم تا هندلر exit sing-box (B2) دوباره گزارش ندهد.
  vpnState.connected = false;
  try { await setSystemProxy(false); } catch { /* نادیده */ }
  if (singboxProc && !singboxProc.killed) {
    try { singboxProc.kill(); } catch { /* نادیده */ }
  }
  singboxProc = null;
}

async function vpnDisconnect() {
  await vpnDisconnectSilent();
  if (store.token) await reportPresence(false);
  // حالا که گزارش نهایی رفت، ترافیک جلسه را صفر کن تا جلسه بعدی از صفر شروع شود.
  sessionTraffic = { rx: 0, tx: 0, source: 'none' };
  cumulativeBytesKnown = null;
  clashApiAvailable = false;
  broadcastTraffic();
  vpnState = { connected: false, proxyName: null, startedAt: null, error: null, guest: false };
  broadcastVpn();
  return { ok: true };
}

function broadcastVpn() {
  // پل موبایل (windows-bridge.js) فاز را از رویداد می‌خواند.
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('vpn:event', {
    ...vpnState,
    phase: vpnState.connected ? 'connected' : 'disconnected',
  });
}

// B7: خبر انقضای نشست به رندرر تا به صفحه ورود برگردد.
function broadcastAuthExpired() {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('auth:expired');
}

// ---------- پنجره ----------
let mainWindow = null;
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 420, height: 860,
    minWidth: 360, minHeight: 700, maxWidth: 500, maxHeight: 1000,
    center: true, autoHideMenuBar: true, backgroundColor: '#020817',
    title: 'ARIYA-CONNECT',
    icon: path.join(__dirname, 'assets', 'aria-logo.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  // رابط کاربری دقیقاً همان فایل‌های موبایل است (src/mobile/index.html).
  mainWindow.loadFile(path.join(__dirname, 'src', 'mobile', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
  if (store.token && store.settings.autoConnect) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => mainWindow && mainWindow.webContents.send('auto-connect'), 1200);
    });
  }
}

app.whenReady().then(() => {
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: !!store.settings.runAtStartup, path: process.execPath });
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
let quitting = false;
app.on('before-quit', (e) => {
  // B3: Electron هندلر async در before-quit را منتظر نمی‌ماند؛ پس
  // اول پروکسی را به‌صورت هم‌زمان خاموش می‌کنیم، بعد خروج را نگه می‌داریم
  // تا قطع اتصال (با گزارش آفلاین، B4) کامل شود و بعد خودمان خارج می‌شویم.
  if (quitting) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -Name ProxyEnable -Value 0; ${PROXY_REFRESH_PS}`],
        { timeout: 8000, windowsHide: true });
    } catch { /* پاک‌سازی async پایین انجام می‌شود */ }
  }
  if (vpnState.connected || singboxProc) {
    e.preventDefault();
    quitting = true;
    vpnDisconnect().catch(() => {}).finally(() => app.quit());
  }
});

// ---------- IPC ----------
ipcMain.handle('auth:login', async (_e, { identity, password }) => {
  try {
    const r = await panelFetch('login', { method: 'POST', body: { identity, password, deviceId: store.deviceId } });
    if (!r.ok) return { ok: false, message: r.data?.message || 'ورود ناموفق بود.' };
    store.token = r.data.token; store.user = { id: r.data.id, name: r.data.name, username: r.data.username };
    saveStore();
    return { ok: true, user: store.user };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('auth:register', async (_e, { name, identity, password }) => {
  try {
    const r = await panelFetch('register', { method: 'POST', body: { name, identity, password, deviceId: store.deviceId } });
    if (!r.ok) return { ok: false, message: r.data?.message || 'ثبت‌نام ناموفق بود.' };
    store.token = r.data.token; store.user = { id: r.data.id, name: r.data.name, username: r.data.username };
    saveStore();
    // B11: پیام‌های آزمایشی موبایل را هم برمی‌گردانیم.
    return { ok: true, user: store.user, trialGranted: !!r.data.trialGranted, trialAlreadyUsed: !!r.data.trialAlreadyUsed };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('auth:logout', async () => {
  // B18: اتصال در حال انجام را لغو کن تا پاسخ دیررس بعد از خروج پروکسی را روشن نکند.
  connectGeneration += 1;
  // B4: اول قطع اتصال (گزارش آفلاین به پنل می‌رسد)، بعد خروج از سرور؛
  // برعکسش باعث 401 در گزارش آفلاین می‌شد.
  await vpnDisconnect();
  try { if (store.token) await panelFetch('logout', { method: 'POST', auth: true }); } catch { /* نادیده */ }
  store.token = null; store.user = null; saveStore();
  return { ok: true };
});
ipcMain.handle('auth:me', async () => {
  if (!store.token) return { ok: false, loggedIn: false };
  try {
    const r = await panelFetch('me', { auth: true });
    if (!r.ok) return { ok: false, loggedIn: false, message: r.data?.message };
    store.user = { id: r.data.id, name: r.data.name, username: r.data.username };
    saveStore();
    return { ok: true, loggedIn: true, user: store.user };
  } catch (e) { return { ok: false, loggedIn: false, message: e.message }; }
});
ipcMain.handle('panel:plans', async () => {
  try { const r = await panelFetch('plans', { auth: true }); return r.ok ? { ok: true, plans: r.data } : { ok: false, message: r.data?.message }; }
  catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('panel:usage', async () => {
  try { const r = await panelFetch('usage', { auth: true }); return r.ok ? { ok: true, usage: r.data } : { ok: false, message: r.data?.message }; }
  catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('panel:devices', async () => {
  try { const r = await panelFetch('devices', { auth: true }); return r.ok ? { ok: true, devices: r.data } : { ok: false, message: r.data?.message }; }
  catch (e) { return { ok: false, message: e.message }; }
});
// B16: خروج یک دستگاه؛ پنل deviceId را ۶۴ نویسه هگز می‌خواهد و
// revokedCurrent یعنی نشست همین دستگاه باطل شده است (مثل موبایل).
ipcMain.handle('panel:device-logout', async (_e, { deviceId }) => {
  if (!/^[a-f0-9]{64}$/i.test(String(deviceId || ''))) {
    return { ok: false, message: 'شناسه دستگاه معتبر نیست.' };
  }
  try {
    const r = await panelFetch('device-logout', { method: 'POST', auth: true, body: { deviceId } });
    if (!r.ok) return { ok: false, message: r.data?.message };
    if (r.data?.revokedCurrent) {
      connectGeneration += 1;
      await vpnDisconnect();
      store.token = null; store.user = null; saveStore();
      broadcastAuthExpired();
    }
    return { ok: true, revokedCurrent: !!r.data?.revokedCurrent };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('panel:payment-create', async (_e, { planId }) => {
  try {
    const r = await panelFetch('payment-create', { method: 'POST', auth: true, body: { planId } });
    return r.ok ? { ok: true, payment: r.data } : { ok: false, message: r.data?.message };
  } catch (e) { return { ok: false, message: e.message }; }
});
// B13: بررسی وضعیت یک پرداخت؛ پنل paymentId را UUID می‌خواهد.
ipcMain.handle('panel:payment-status', async (_e, { paymentId }) => {
  if (!/^[0-9a-f-]{36}$/i.test(String(paymentId || ''))) {
    return { ok: false, message: 'شناسه فاکتور معتبر نیست.' };
  }
  try {
    const r = await panelFetch('payment-status', { auth: true, query: { paymentId } });
    return r.ok ? { ok: true, payment: r.data } : { ok: false, message: r.data?.message };
  } catch (e) { return { ok: false, message: e.message }; }
});
// B14: پشتیبانی — خواندن گفت‌وگو (GET) و فرستادن پیام (POST {message})؛
// پنل پیام را حداکثر ۴۰۰۰ نویسه می‌پذیرد.
ipcMain.handle('panel:chat-get', async () => {
  try { const r = await panelFetch('chat', { auth: true }); return r.ok ? { ok: true, messages: r.data } : { ok: false, message: r.data?.message }; }
  catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('panel:chat-send', async (_e, { message }) => {
  const text = String(message || '').trim();
  if (!text || text.length > 4000) return { ok: false, message: 'پیام باید بین ۱ تا ۴۰۰۰ نویسه باشد.' };
  try {
    const r = await panelFetch('chat', { method: 'POST', auth: true, body: { message: text } });
    return r.ok ? { ok: true, data: r.data } : { ok: false, message: r.data?.message };
  } catch (e) { return { ok: false, message: e.message }; }
});
// B14: اتصال مهمان با کد ۱۰ حرفی تلگرام (POST {code}، بدون ورود).
// پاسخ پنل را دست‌نخورده برمی‌گردانیم؛ رندرر بر اساس آنچه پنل داده
// (توکن / پروکسی / پیام) تصمیم می‌گیرد — شکل پاسخ در موبایل کامل
// مستند نشده و نباید حدس زده شود.
ipcMain.handle('panel:guest-connect', async (_e, { code }) => {
  const clean = String(code || '').trim();
  if (!clean) return { ok: false, message: 'کد اتصال را وارد کنید.' };
  try {
    const r = await panelFetch('guest-connect', { method: 'POST', body: { code: clean } });
    if (!r.ok) return { ok: false, message: r.data?.message };
    const data = r.data || {};
    // اگر پنل توکن برگرداند، مثل ورود معمولی نشست را ذخیره می‌کنیم.
    if (data.token) {
      store.token = data.token;
      store.user = { id: data.id, name: data.name, username: data.username };
      saveStore();
      return { ok: true, data, hasToken: true, user: store.user };
    }
    return { ok: true, data };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('vpn:connect', async () => vpnConnect());
ipcMain.handle('vpn:guest-connect', async (_e, proxy) => vpnGuestConnect(proxy));
ipcMain.handle('vpn:connect-proxy', async (_e, proxy) => vpnConnectProxy(proxy));
// رابط موبایل (src/mobile/ui.js): درخواست خام پنل از پردازش اصلی، با
// fallback به پنل دوم؛ هدرها (از جمله Authorization) همان‌طور که ui.js
// فرستاده عبور می‌کنند. خروجی همان شکل Native.panelRequest اندروید است.
ipcMain.handle('panel:request', async (_e, { method = 'GET', path: reqPath, headers = {}, body = null } = {}) => {
  const bases = [PANEL_PRIMARY, PANEL_FALLBACK];
  let lastError = null;
  for (const base of bases) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const res = await electronNet.fetch(base + reqPath, {
        method, headers, body, signal: ctrl.signal,
      });
      clearTimeout(timer);
      const text = await res.text();
      return { status: res.status, body: text };
    } catch (e) { lastError = e; }
  }
  return { status: 0, body: '', error: (lastError && lastError.message) || 'panel unreachable' };
});
ipcMain.handle('vpn:disconnect', async () => vpnDisconnect());
ipcMain.handle('vpn:status', async () => ({ ...vpnState, singboxPresent: fs.existsSync(singboxExePath()), platform: process.platform }));
ipcMain.handle('vpn:traffic', async () => ({ ...sessionTraffic, clashApiAvailable }));
ipcMain.handle('settings:get', async () => ({
  settings: store.settings, user: store.user || null, loggedIn: !!store.token,
  lastProxy: store.lastProxy || null, health: await panelHealth(),
}));
ipcMain.handle('settings:set', async (_e, patch) => {
  store.settings = { ...store.settings, ...patch };
  saveStore();
  if (process.platform === 'win32' && 'runAtStartup' in patch) {
    app.setLoginItemSettings({ openAtLogin: !!patch.runAtStartup, path: process.execPath });
  }
  return { ok: true, settings: store.settings };
});
ipcMain.handle('app:version', async () => ({ version: APP_VERSION, singbox: SINGBOX_VERSION, platform: process.platform }));
ipcMain.handle('app:open-external', async (_e, url) => { await shell.openExternal(url); return { ok: true }; });
ipcMain.handle('singbox:download', async () => {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'scripts', 'download-singbox.js')], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ ok: code === 0 && fs.existsSync(singboxExePath()), log: out }));
  });
});
