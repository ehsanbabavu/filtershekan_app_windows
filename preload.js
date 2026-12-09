// preload.js — پل امن بین رندرر و پردازش اصلی (contextIsolation فعال است)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aria', {
  // احراز هویت و پنل (همه درخواست‌ها از پردازش اصلی می‌روند تا از پروکسی سیستم رد نشوند)
  login: (identity, password) => ipcRenderer.invoke('auth:login', { identity, password }),
  register: (name, identity, password) => ipcRenderer.invoke('auth:register', { name, identity, password }),
  logout: () => ipcRenderer.invoke('auth:logout'),
  me: () => ipcRenderer.invoke('auth:me'),
  plans: () => ipcRenderer.invoke('panel:plans'),
  usage: () => ipcRenderer.invoke('panel:usage'),
  devices: () => ipcRenderer.invoke('panel:devices'),
  deviceLogout: (deviceId) => ipcRenderer.invoke('panel:device-logout', { deviceId }),
  paymentCreate: (planId) => ipcRenderer.invoke('panel:payment-create', { planId }),
  paymentStatus: (paymentId) => ipcRenderer.invoke('panel:payment-status', { paymentId }),
  chatGet: () => ipcRenderer.invoke('panel:chat-get'),
  chatSend: (message) => ipcRenderer.invoke('panel:chat-send', { message }),
  guestConnect: (code) => ipcRenderer.invoke('panel:guest-connect', { code }),
  guestVpnConnect: (proxy) => ipcRenderer.invoke('vpn:guest-connect', proxy),
  // رابط موبایل (src/mobile/ui.js): اتصال با پروکسی‌ای که ui.js از پنل گرفته
  // و درخواست پنل از پردازش اصلی (پروکسی سیستم را دور می‌زند).
  connectProxy: (proxy) => ipcRenderer.invoke('vpn:connect-proxy', proxy),
  panelRequest: (req) => ipcRenderer.invoke('panel:request', req),

  // VPN
  connect: () => ipcRenderer.invoke('vpn:connect'),
  disconnect: () => ipcRenderer.invoke('vpn:disconnect'),
  vpnStatus: () => ipcRenderer.invoke('vpn:status'),
  vpnTraffic: () => ipcRenderer.invoke('vpn:traffic'),
  onVpnEvent: (cb) => ipcRenderer.on('vpn:event', (_e, data) => cb(data)),
  // کارت‌های rx/tx: main هر ۲ ثانیه traffic:event می‌فرستد.
  onTraffic: (cb) => ipcRenderer.on('traffic:event', (_e, data) => cb(data)),

  // تنظیمات و سیستم
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  appVersion: () => ipcRenderer.invoke('app:version'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  singboxDownload: () => ipcRenderer.invoke('singbox:download'),
  onAutoConnect: (cb) => ipcRenderer.on('auto-connect', () => cb()),
  // B7: انقضای نشست — رندرر به صفحه ورود برمی‌گردد.
  onAuthExpired: (cb) => ipcRenderer.on('auth:expired', () => cb()),
});
