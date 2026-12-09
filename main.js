// main.js — پردازش اصلی Ariya_connect_Portable
// پنجره عمودی موبایل‌مانند + ارتباط با پنل + مدیریت هسته sing-box
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const APP_VERSION = '1.0.0';
const PANEL_PRIMARY = 'https://filter.copilot-microsoft.ir';
const PANEL_FALLBACK = 'https://panel-filtershekan.onrender.com';
const SINGBOX_VERSION = '1.14.8';
const LOCAL_PORT = 10808; // درگاه mixed inbound محلی sing-box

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
async function panelFetch(action, { method = 'GET', body = null, auth = false } = {}) {
  const bases = [store.settings.panelBase || PANEL_PRIMARY, PANEL_FALLBACK]
    .filter((b, i, a) => a.indexOf(b) === i);
  let lastError = null;
  for (const base of bases) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(`${base}/api/mobile?action=${encodeURIComponent(action)}`, {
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
      if (res.status === 401) { store.token = null; store.user = null; saveStore(); }
      return { ok: res.ok, status: res.status, data, base };
    } catch (e) {
      lastError = e; // دامنه بعدی را امتحان کن
    }
  }
  throw new Error(lastError ? `ارتباط با پنل برقرار نشد: ${lastError.message}` : 'ارتباط با پنل برقرار نشد.');
}

async function panelHealth() {
  for (const base of [PANEL_PRIMARY, PANEL_FALLBACK]) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(`${base}/api/health`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) return { ok: true, base, data: await res.json().catch(() => ({})) };
    } catch { /* بعدی */ }
  }
  return { ok: false };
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

// ---------- مدیریت VPN با sing-box ----------
let singboxProc = null;
let vpnState = { connected: false, proxyName: null, startedAt: null, error: null };
let presenceTimer = null;
let presenceSequence = 0;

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
    presenceSequence += 1;
    await panelFetch('presence', { method: 'POST', auth: true, body: { connected, sequence: presenceSequence } });
  } catch (e) { console.error('presence failed', e.message); }
}

function startPresenceHeartbeat() {
  stopPresenceHeartbeat();
  presenceTimer = setInterval(() => reportPresence(true), 25000);
}
function stopPresenceHeartbeat() { if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; } }

async function vpnConnect() {
  if (vpnState.connected) return { ok: true, ...vpnState };
  if (process.platform !== 'win32') {
    return { ok: false, message: 'اتصال VPN فقط روی ویندوز تست و پشتیبانی می‌شود؛ این نسخه روی لینوکس اجرا شده است.' };
  }
  if (!store.token) return { ok: false, message: 'برای اتصال اول وارد حساب شوید.' };
  const exe = singboxExePath();
  if (!fs.existsSync(exe)) {
    return { ok: false, message: 'هسته sing-box پیدا نشد. از تنظیمات «دانلود هسته sing-box» را بزنید.', needSingbox: true };
  }
  try {
    // ۱) رزرو اتصال در پنل (بررسی اشتراک، محدودیت دستگاه، حالت تعمیرات)
    const reserved = await panelFetch('connect', { method: 'POST', auth: true, body: { deviceId: store.deviceId } });
    if (!reserved.ok) return { ok: false, message: reserved.data?.message || 'پنل اجازه اتصال نداد.' };
    // ۲) گرفتن یک پروکسی SOCKS5 فعال از پنل (هرگز پروکسی ثابت در سورس نیست)
    const proxyRes = await panelFetch('proxy', { auth: true });
    if (!proxyRes.ok) return { ok: false, message: proxyRes.data?.message || 'پروکسی فعالی از پنل دریافت نشد.' };
    const proxy = proxyRes.data;
    if (!proxy.host || !proxy.port) return { ok: false, message: 'پاسخ پروکسی پنل ناقص بود.' };
    store.lastProxy = { name: proxy.name, host: proxy.host, port: proxy.port, proxyId: proxy.proxyId };
    saveStore();
    // ۳) ساخت کانفیگ sing-box و اجرا
    fs.writeFileSync(singboxConfigPath, JSON.stringify(singboxConfigFor(proxy), null, 2));
    await vpnDisconnectSilent();
    singboxProc = spawn(exe, ['run', '-c', singboxConfigPath], { windowsHide: true });
    singboxProc.on('error', (e) => { vpnState = { connected: false, error: e.message }; broadcastVpn(); });
    singboxProc.on('exit', (code) => {
      if (vpnState.connected) { vpnState = { connected: false, error: `هسته sing-box متوقف شد (کد ${code})` }; broadcastVpn(); }
    });
    const up = await waitForPort(LOCAL_PORT, 10000);
    if (!up || singboxProc.exitCode !== null) {
      await vpnDisconnectSilent();
      return { ok: false, message: 'هسته sing-box بالا نیامد. دوباره تلاش کنید یا لاگ را بررسی کنید.' };
    }
    // ۴) پروکسی سیستم ویندوز -> 127.0.0.1:10808
    const px = await setSystemProxy(true);
    if (!px.ok) {
      await vpnDisconnectSilent();
      return { ok: false, message: `تنظیم پروکسی سیستم ویندوز ناموفق بود: ${px.error || ''}` };
    }
    vpnState = { connected: true, proxyName: proxy.name || 'سرور', startedAt: Date.now(), error: null };
    presenceSequence = 0;
    await reportPresence(true);
    startPresenceHeartbeat();
    broadcastVpn();
    return { ok: true, ...vpnState, proxy };
  } catch (e) {
    await vpnDisconnectSilent();
    return { ok: false, message: e.message || 'خطای نامشخص در اتصال.' };
  }
}

async function vpnDisconnectSilent() {
  stopPresenceHeartbeat();
  try { await setSystemProxy(false); } catch { /* نادیده */ }
  if (singboxProc && !singboxProc.killed) {
    try { singboxProc.kill(); } catch { /* نادیده */ }
  }
  singboxProc = null;
}

async function vpnDisconnect() {
  await vpnDisconnectSilent();
  if (store.token) await reportPresence(false);
  vpnState = { connected: false, proxyName: null, startedAt: null, error: null };
  broadcastVpn();
  return { ok: true };
}

function broadcastVpn() {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('vpn:event', { ...vpnState });
}

// ---------- پنجره ----------
let mainWindow = null;
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 420, height: 860,
    minWidth: 360, minHeight: 700, maxWidth: 500, maxHeight: 1000,
    center: true, autoHideMenuBar: true, backgroundColor: '#f6efe3',
    title: 'ARIYA-CONNECT',
    icon: path.join(__dirname, 'assets', 'aria-logo.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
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
app.on('before-quit', async () => { await vpnDisconnectSilent(); });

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
    return { ok: true, user: store.user, trialGranted: !!r.data.trialGranted };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('auth:logout', async () => {
  try { if (store.token) await panelFetch('logout', { method: 'POST', auth: true }); } catch { /* نادیده */ }
  await vpnDisconnect();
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
ipcMain.handle('panel:payment-create', async (_e, { planId }) => {
  try {
    const r = await panelFetch('payment-create', { method: 'POST', auth: true, body: { planId } });
    return r.ok ? { ok: true, payment: r.data } : { ok: false, message: r.data?.message };
  } catch (e) { return { ok: false, message: e.message }; }
});
ipcMain.handle('vpn:connect', async () => vpnConnect());
ipcMain.handle('vpn:disconnect', async () => vpnDisconnect());
ipcMain.handle('vpn:status', async () => ({ ...vpnState, singboxPresent: fs.existsSync(singboxExePath()), platform: process.platform }));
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
