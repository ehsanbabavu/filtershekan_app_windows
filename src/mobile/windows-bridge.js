// windows-bridge.js — پل ویندوز برای رابط کاربری موبایل
// رابط کاربری دقیقاً همان فایل‌های موبایل است (index.html / ui.css / ui.js).
// این فایل فقط شیء Native اندروید را با نسخه ویندوزی جایگزین می‌کند تا
// ui.js بدون تغییر کار کند: اتصال از طریق sing-box و پروکسی سیستم ویندوز.
// چیزهایی که در ویندوز معنی ندارند (ویجت، کاشی سریع، دسترسی به آمار
// استفاده، بهینه‌سازی باتری، مدیریت برنامه‌های اندروید، دانلود APK)
// یا مخفی می‌شوند یا no-op برمی‌گردانند.
(function () {
  window.IS_WINDOWS = true;
  const aria = window.aria;
  const state = {
    phase: 'disconnected', // disconnected | connecting | connected | disconnecting | error
    guest: false,
    message: '',
    rx: 0,
    tx: 0,
    starting: false,
  };
  function statusJson() {
    return JSON.stringify({ phase: state.phase, guest: state.guest, message: state.message });
  }
  function statsJson() {
    return JSON.stringify({ rxBytes: state.rx, txBytes: state.tx });
  }
  function setPhase(phase, message) {
    state.phase = phase;
    if (message !== undefined) state.message = message;
    state.starting = phase === 'connecting';
  }
  // وضعیت و ترافیک را از رویدادهای main (vpn:event / traffic:event) بگیر.
  if (aria && typeof aria.onVpnEvent === 'function') {
    aria.onVpnEvent((ev) => {
      if (!ev || !ev.phase) return;
      setPhase(ev.phase, ev.message || '');
      if (ev.phase === 'disconnected') { state.guest = false; state.rx = 0; state.tx = 0; }
    });
  }
  if (aria && typeof aria.onTraffic === 'function') {
    aria.onTraffic((t) => {
      if (!t) return;
      state.rx = Number(t.rx) || 0;
      state.tx = Number(t.tx) || 0;
    });
  }
  async function doConnect(type, host, port, user, password, name, guest) {
    setPhase('connecting', 'در حال برقراری اتصال');
    try {
      const res = await aria.connectProxy({
        type: type || 'socks5', host, port: String(port),
        username: user || '', password: password || '', name: name || '', guest: !!guest,
      });
      if (res && res.ok) { state.guest = !!guest; setPhase('connected', 'تونل VPN فعال است'); return true; }
      setPhase('error', (res && res.message) || 'اتصال انجام نشد');
      return false;
    } catch (e) {
      setPhase('error', (e && e.message) || 'اتصال انجام نشد');
      return false;
    }
  }
  window.Native = {
    // --- اتصال / قطع (هم‌زمان با ui.js؛ وضعیت واقعی با poll خوانده می‌شود) ---
    connect(type, host, port, user, password, name, _guest) {
      void doConnect(type, host, port, user, password, name, false);
    },
    connectGuest(type, host, port, user, password, name, _guest) {
      void doConnect(type, host, port, user, password, name, true);
      return true; // ui.js فقط بررسی می‌کند شروع شده یا نه؛ نتیجه واقعی در poll می‌آید
    },
    disconnect() {
      setPhase('disconnecting', 'در حال قطع اتصال');
      if (aria && typeof aria.disconnect === 'function') void aria.disconnect();
      setTimeout(() => { if (state.phase === 'disconnecting') setPhase('disconnected', ''); }, 1500);
    },
    status() { return statusJson(); },
    stats() { return statsJson(); },
    isConnectionStarting() { return state.starting; },
    isConnectPending() { return false; },
    consumeQuickConnect() { return false; },
    consumeOpenSupport() { return false; },
    addQuickSettingsTile() {},
    // --- پنل: درخواست در main انجام می‌شود (پروکسی سیستم را دور می‌زند) ---
    // ui.js در نسخه ویندوز از window.aria.panelRequest استفاده می‌کند؛ این
    // متد فقط برای سازگاری با کدهای قدیمی نگه داشته شده است.
    panelRequest() { throw new Error('panelRequest is async on Windows'); },
    // --- توکن و کش اتصال ---
    setPresenceToken(_token) {},
    setWidgetStats(_json) {},
    getConnectionCache() { return localStorage.getItem('win-connection-cache') || 'null'; },
    setConnectionCache(json) { localStorage.setItem('win-connection-cache', json); },
    clearConnectionCache() { localStorage.removeItem('win-connection-cache'); },
    // --- اندروید-only: در ویندوز معنی ندارند ---
    hasUsageAccess() { return true; }, // کارت «اتصال خودکار» مخفی می‌ماند
    isBatteryExempt() { return true; }, // کارت «اجرا در پس‌زمینه» مخفی می‌ماند
    refreshAutoConnect() {},
    openBatterySettings() {},
    openUsageAccessSettings() {},
    showSupportNotification(_title, _text, _id) {},
    openMuse() {}, // Muse روی ویندوز نصب نیست؛ بعد از اتصال باز نمی‌شود
    getDeviceId() {
      // شناسه ثابت این کامپیوتر برای «یک حساب برای هر دستگاه» مثل موبایل؛
      // سرور فقط هش آن را نگه می‌دارد.
      let id = localStorage.getItem('win-device-id');
      if (!id) {
        id = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID()
          : `device-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        localStorage.setItem('win-device-id', id);
      }
      return id;
    },
    getVersionCode() { return 10700; }, // v1.0.7 — بررسی آپدیت APK اندروید را خاموش نگه می‌دارد
    getAppUpdateProgress() { return '{}'; },
    downloadAppUpdate() {},
    installAppUpdate() { return 0; },
    openInstallPermissionSettings() {},
    openUrl(url) {
      if (aria && typeof aria.openExternal === 'function') void aria.openExternal(url);
      else window.open(url, '_blank');
    },
    // مدیریت برنامه‌های اندروید — در ویندوز پروکسی سیستم را نمی‌شود به
    // برنامه خاصی محدود کرد، پس کارت آن مخفی می‌شود (پایین ببین).
    appRoutingConfig() { return JSON.stringify({ enabled: false, packages: [], locked: false }); },
    appRoutingApps() { return JSON.stringify({ apps: [] }); },
    appRoutingIcon(_name) { return ''; },
    appRoutingSave(_json) { return JSON.stringify({ ok: true }); },
  };
  // کارت‌ها و دکمه‌های اندروید-only را در ویندوز مخفی کن.
  document.addEventListener('DOMContentLoaded', () => {
    const routing = document.getElementById('appRoutingCard');
    if (routing) routing.hidden = true;
    const upd = document.getElementById('appUpdateButton');
    if (upd) upd.style.display = 'none';
  });
})();
