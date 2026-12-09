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
  paymentCreate: (planId) => ipcRenderer.invoke('panel:payment-create', { planId }),

  // VPN
  connect: () => ipcRenderer.invoke('vpn:connect'),
  disconnect: () => ipcRenderer.invoke('vpn:disconnect'),
  vpnStatus: () => ipcRenderer.invoke('vpn:status'),
  onVpnEvent: (cb) => ipcRenderer.on('vpn:event', (_e, data) => cb(data)),

  // تنظیمات و سیستم
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  appVersion: () => ipcRenderer.invoke('app:version'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  singboxDownload: () => ipcRenderer.invoke('singbox:download'),
  onAutoConnect: (cb) => ipcRenderer.on('auto-connect', () => cb()),
});
