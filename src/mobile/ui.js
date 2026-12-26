const $ = id => document.getElementById(id);
let profile = JSON.parse(localStorage.getItem('profile') || '{}');
let type = profile.type || 'socks5';
let live = false;
let connectCheckBusy = false;
let connectionPhase = 'disconnected';
let connectGeneration = 0;
let connectAbortController = null;
let proxySelectionGeneration = 0;
let cachedConnectAttempt = null;
let displayedPing = null;
let systemConnectReady = false;

// Panel version this build reports as its own; the server's latest APK
// version number is compared against it (panel versions start at 1.1.0).
// The panel assigns the next number to every upload, so this is the
// number the panel gave this build when it was uploaded.
const APP_PANEL_VERSION = '1.2.8';
let APP_VERSION_CODE = 45;
let appUpdateLatest = null;
let appUpdateUpToDate = false;
let appUpdateBusy = false;
let appUpdatePollTimer = null;
let appUpdateDownloaded = false;

async function consumeQuickConnect() {
  if (!systemConnectReady || typeof Native.consumeQuickConnect !== 'function') return;
  if (!Native.consumeQuickConnect()) return;
  poll();
  if (live || connectionPhase === 'connecting' || connectionPhase === 'disconnecting' || connectCheckBusy ||
      (typeof Native.isConnectPending === 'function' && Native.isConnectPending())) return;
  await toggleConnection();
}

function addQuickSettingsTile() {
  if (typeof Native.addQuickSettingsTile === 'function') Native.addQuickSettingsTile();
  else toast('از بخش ویرایش نوار بالا، دکمهٔ آریا کانکت را اضافه کنید');
}

function setType(value) {
  type = value;
  $('socks').classList.toggle('active', value === 'socks5');
  $('http').classList.toggle('active', value === 'http');
}
function openEditor() {
  if (!account?.token) { openProfile(); return; }
  $('name').value = profile.name || 'پروفایل من';
  $('host').value = profile.host || '';
  $('port').value = profile.port || (type === 'http' ? '8080' : '1080');
  $('user').value = profile.user || '';
  $('pass').value = profile.password || '';
  setType(type);
  $('overlay').classList.add('show');
}
function closeEditor() { $('overlay').classList.remove('show'); }
function saveProfile() {
  const host = $('host').value.trim();
  const port = Number($('port').value);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    toast('نشانی و درگاه معتبر وارد کن');
    return;
  }
  profile = {
    id: profile.id || ('p' + Date.now()),
    name: $('name').value.trim() || 'پروفایل من',
    host, port, type,
    user: $('user').value,
    password: $('pass').value
  };
  localStorage.setItem('profile', JSON.stringify(profile));
  renderProfile();
  closeEditor();
  toast('پروفایل ذخیره شد');
}
function renderProfile() {
  const profileName = $('profileName'); if (profileName) profileName.textContent = profile.name || 'پروفایل من';
  const endpoint = $('endpoint'); if (endpoint) endpoint.textContent = profile.host ? `${profile.host}:${profile.port}` : 'هنوز پیکربندی نشده';
  const protocol = $('protocol'); if (protocol) protocol.textContent = (profile.type || 'SOCKS5').toUpperCase() + ' · احراز هویت اختیاری';
  const summary = $('credentialSummary');
  const editButton = document.querySelector('.edit');
  if (editButton) editButton.hidden = Boolean(profile.managed);
  if (summary) {
    summary.hidden = !profile.user && !profile.password;
    summary.textContent = [profile.user ? `نام کاربری: ${profile.user}` : '', profile.password ? 'رمز عبور: ••••••••' : ''].filter(Boolean).join(' · ');
  }
}
async function toggleConnection(forceFresh = false) {
  if (live || connectionPhase === 'connecting') {
    clearCachedConnectAttempt();
    Native.disconnect();
    return;
  }
  if (connectCheckBusy) return;
  if (!account?.token) { openProfile(); toast('برای اتصال، ابتدا وارد حساب کاربری شوید'); return; }
  const token = account.token;
  // Fast reconnect: start from the last known-good connection info
  // without waiting on the panel. Once the tunnel is up the cache is
  // refreshed from the server; if the cached info fails, the attempt
  // falls back to this same fresh fetch (direct, then fixed proxies).
  if (!forceFresh && startCachedConnection(token)) return;
  const attempt = ++connectGeneration;
  proxySelectionGeneration++;
  const controller = new AbortController();
  connectAbortController = controller;
  const isCurrent = () => account?.token === token && connectGeneration === attempt;
  const usable = () => isCurrent() && !controller.signal.aborted;
  const timeout = setTimeout(() => {
    controller.abort();
    if (isCurrent()) toast('دریافت سرور بیش از حد طول کشید؛ دوباره تلاش کنید');
  }, 15000);
  connectCheckBusy = true;
  poll();
  try {
    if (!subscription?.canConnect) {
      const value = await refreshSubscription(controller.signal);
      if (!usable()) return;
      if (!value?.canConnect) { openProfile(); toast(value ? subscriptionMessage(value) : 'وضعیت اشتراک از سایت دریافت نشد؛ اتصال اینترنت را بررسی کنید'); return; }
    }
    // Fetch a fresh random active server for this attempt.
    const selected = await fetchServerProxy(token, controller.signal);
    if (!usable()) return;
    const response = await panelFetch(`${API_BASE}/api/mobile?action=connect`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store', signal: controller.signal
    });
    const result = await readConnectionResponse(response);
    if (!usable()) return;
    if (!response.ok || result.canConnect !== true) {
      showSubscription({ ...subscription, ...result, canConnect: false });
      const error = new Error(result.message || 'سرور اجازه اتصال نداد');
      error.status = response.status;
      throw error;
    }
    showSubscription(result);
    saveConnectionCache(selected, result);
    applyServerProxy(selected);
    connectionPhase = 'connecting';
    Native.connect(selected.type, selected.host, String(selected.port), selected.user,
      selected.password, selected.name, false);
  } catch (error) {
    if (!isCurrent()) return;
    if (error.name === 'AbortError' || controller.signal.aborted) return;
    if (error.status === 401) { clearConnectionCache(); clearAccount(); }
    else if (error.status === 403 || error.result?.maintenanceMode) showSubscription({ ...subscription, ...error.result, canConnect: false });
    toast(error.message || 'بررسی مجوز اتصال ناموفق بود');
  } finally {
    clearTimeout(timeout);
    if (connectGeneration === attempt) { connectCheckBusy = false; connectAbortController = null; poll(); }
  }
}
function clearCachedConnectAttempt() {
  if (cachedConnectAttempt?.watchdog) clearTimeout(cachedConnectAttempt.watchdog);
  cachedConnectAttempt = null;
}
function saveConnectionCache(selected, subscriptionValue) {
  if (typeof Native === 'undefined' || typeof Native.setConnectionCache !== 'function') return;
  if (subscriptionValue && subscriptionValue.canConnect === false) { clearConnectionCache(); return; }
  try {
    Native.setConnectionCache(JSON.stringify({
      proxy: { proxyId: selected.proxyId, name: selected.name, host: selected.host,
        port: selected.port, type: 'socks5',
        username: selected.username ?? selected.user ?? '',
        password: selected.password || '' },
      subscription: subscriptionValue || null
    }));
  } catch (_) {}
}
function clearConnectionCache() {
  if (typeof Native === 'undefined' || typeof Native.clearConnectionCache !== 'function') return;
  try { Native.clearConnectionCache(); } catch (_) {}
}
function loadConnectionCache() {
  if (typeof Native === 'undefined' || typeof Native.getConnectionCache !== 'function') return null;
  try {
    const cached = JSON.parse(Native.getConnectionCache() || 'null');
    if (!cached?.proxy || cached.subscription?.canConnect !== true) return null;
    const selected = parseServerProxy({ ...cached.proxy,
      username: cached.proxy.username ?? cached.proxy.user ?? '' });
    return { selected, subscription: cached.subscription };
  } catch (_) { return null; }
}
function startCachedConnection(token) {
  const cached = loadConnectionCache();
  if (!cached) return false;
  showSubscription(cached.subscription);
  applyServerProxy(cached.selected);
  connectionPhase = 'connecting';
  const attempt = { token, startedAt: Date.now(), sawConnecting: false,
    sawDisconnecting: false, refreshed: false, fallback: false, watchdog: null };
  cachedConnectAttempt = attempt;
  attempt.watchdog = setTimeout(() => {
    if (cachedConnectAttempt === attempt && !live) fallbackCachedConnection(attempt);
  }, 30000);
  Native.connect(cached.selected.type, cached.selected.host, String(cached.selected.port),
    cached.selected.user, cached.selected.password, cached.selected.name, false);
  poll();
  return true;
}
function fallbackCachedConnection(attempt) {
  if (!attempt || attempt.fallback || cachedConnectAttempt !== attempt) return;
  if (account?.token !== attempt.token) { clearCachedConnectAttempt(); return; }
  attempt.fallback = true;
  clearCachedConnectAttempt();
  Native.disconnect();
  // Fetch the real latest connection info from the server (direct
  // first, then the fixed SOCKS fallback inside panelFetch).
  setTimeout(() => { if (account?.token === attempt.token) toggleConnection(true); }, 600);
}
async function refreshConnectionCache(attempt) {
  const token = attempt.token;
  try {
    const value = await refreshSubscription();
    if (account?.token !== token || !value) return;
    if (!value.canConnect) return;
    const selected = await fetchServerProxy(token);
    if (account?.token !== token) return;
    const response = await panelFetch(`${API_BASE}/api/mobile?action=connect`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}', cache: 'no-store'
    });
    const result = await readConnectionResponse(response);
    if (account?.token !== token) return;
    if (!response.ok || result.canConnect !== true) {
      showSubscription({ ...subscription, ...result, canConnect: false });
      clearConnectionCache();
      Native.disconnect();
      toast(result.message || 'سرور اجازه اتصال نداد');
      return;
    }
    // Replace the cached info with the real latest info from the server.
    showSubscription(result);
    saveConnectionCache(selected, result);
    applyServerProxy(selected);
  } catch (error) {
    // Keep the working tunnel and the previous cache on network errors.
    if (error.status === 401) { clearConnectionCache(); clearAccount(); }
  }
}
function noteCachedConnectPhase(phase) {
  const attempt = cachedConnectAttempt;
  if (!attempt) return;
  if (account?.token !== attempt.token) { clearCachedConnectAttempt(); return; }
  if (phase === 'connecting') attempt.sawConnecting = true;
  else if (phase === 'disconnecting') attempt.sawDisconnecting = true;
  else if (phase === 'connected' && !attempt.refreshed) {
    attempt.refreshed = true;
    if (attempt.watchdog) clearTimeout(attempt.watchdog);
    refreshConnectionCache(attempt).finally(() => {
      if (cachedConnectAttempt === attempt) cachedConnectAttempt = null;
    });
  } else if (phase === 'error' || phase === 'failed') {
    fallbackCachedConnection(attempt);
  } else if (phase === 'disconnected' && attempt.sawConnecting && !attempt.sawDisconnecting) {
    fallbackCachedConnection(attempt);
  }
}
let subscription = null;
function subscriptionMessage(value = subscription) {
  if (!value) return 'وضعیت اشتراک دریافت نشده است';
  if (value.maintenanceMode) return 'سرویس برای به‌روزرسانی موقتاً متوقف است؛ از صبر شما سپاسگزاریم';
  if (value.deviceLimitExceeded) return `محدودیت پلن: حداکثر ${Number(value.deviceLimit || value.simultaneousDevices || 1).toLocaleString('fa-IR')} دستگاه می‌تواند هم‌زمان متصل باشد`;
  if (value.blocked) return 'دسترسی این حساب توسط مدیر مسدود شده است';
  if (value.subscriptionTimeActive === false) return 'مهلت اشتراک به پایان رسیده است';
  const used = BigInt(String(value.subscriptionUsedBytes || 0));
  const quota = BigInt(String(value.subscriptionQuotaBytes || 0));
  if (used >= quota) return 'حجم اشتراک به پایان رسیده است';
  if (value.canConnect) return '';
  return 'سرور دسترسی اشتراک را تأیید نکرد؛ وضعیت اشتراک در پنل را بررسی کنید';
}
let usageSequence = Number(localStorage.getItem('usageSequence') || '0');
let lastTraffic = 0;
let usageBusy = false;
function prettyDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
let lastWidgetStats = '';
// Mirrors the figures already on screen into the home-screen widget cache.
// Only the WebView talks to the panel, so the native widget cannot fetch
// volume, ping or subscription expiry itself. An empty payload clears the
// cache on sign-out so another account's figures are never shown.
function pushWidgetStats() {
  if (typeof Native === 'undefined' || typeof Native.setWidgetStats !== 'function') return;
  // Signed out clears the cache. Signed in but not loaded yet (or a
  // partial response without the quota fields) must keep the last good
  // figures instead of overwriting them with zeros.
  if (account?.token && (subscription == null || subscription.subscriptionQuotaBytes == null)) return;
  const value = account?.token ? subscription : null;
  const expiresAt = value
    ? (typeof value.subscriptionExpiresAt === 'number'
        ? value.subscriptionExpiresAt
        : Date.parse(value.subscriptionExpiresAt) || 0)
    : 0;
  const payload = value ? {
    planName: typeof value.plan === 'string' ? value.plan.trim() : '',
    canConnect: Boolean(value.canConnect),
    usedBytes: Math.max(0, Number(value.subscriptionUsedBytes) || 0),
    totalBytes: Math.max(0, Number(value.subscriptionQuotaBytes) || 0),
    expiresAt,
    ping: live && displayedPing ? displayedPing : 0
  } : {};
  const json = JSON.stringify(payload);
  if (json === lastWidgetStats) return;
  lastWidgetStats = json;
  try { Native.setWidgetStats(json); } catch (_) {}
}
function isMuseSubscription(value) {
  return Boolean(value?.canConnect && /(?:muse|میوز)/i.test(String(value.plan || '')));
}
// Auto-connect card: only for an active non-Muse subscription that has
// not granted usage access yet. Muse plans never see it.
function updateAutoConnectCard(value = subscription) {
  const card = $('autoConnectCard');
  if (!card) return;
  const eligible = Boolean(account?.token && value?.canConnect && value.plan
    && !isMuseSubscription(value));
  let granted = false;
  try { granted = typeof Native !== 'undefined'
    && typeof Native.hasUsageAccess === 'function' && Native.hasUsageAccess(); } catch (_) {}
  card.hidden = !eligible || granted;
  const battery = $('batteryCard');
  if (battery) {
    let exempt = true;
    try { exempt = typeof Native === 'undefined'
      || typeof Native.isBatteryExempt !== 'function' || Native.isBatteryExempt(); } catch (_) {}
    battery.hidden = !eligible || !granted || exempt;
  }
  if (eligible && granted) {
    try { if (typeof Native.refreshAutoConnect === 'function') Native.refreshAutoConnect(); } catch (_) {}
  }
}
function openBatterySettings() {
  try { if (typeof Native.openBatterySettings === 'function') Native.openBatterySettings(); } catch (_) {}
}
function openAutoConnectSettings() {
  try { if (typeof Native.openUsageAccessSettings === 'function') Native.openUsageAccessSettings(); } catch (_) {}
}
function updateMuseSubscriptionVisibility(value = subscription) {
  const signedIn = Boolean(account?.token);
  const locked = Boolean(signedIn && isMuseSubscription(value));
  updateAutoConnectCard(value);
  const card = $('appRoutingCard');
  if (card) card.hidden = locked;
  // Active Muse also removes the whole subscription promo/buy block, so
  // the profile card below moves up into its place.
  const promo = $('subscriptionPromo');
  if (promo) promo.hidden = !signedIn || locked;
  const buy = $('buySubscriptionButton');
  if (buy) { buy.hidden = !signedIn || locked; buy.disabled = locked; }
  if (locked) {
    if (typeof closeAppRouting === 'function') closeAppRouting();
    if (typeof setPaymentVisible === 'function') setPaymentVisible(false);
  }
}
function showSubscription(value) {
  // Some panel responses omit the plan; keep the last known plan so an
  // active Muse restriction cannot disappear on a partial response.
  if (value && !value.plan && subscription?.plan) value = { ...value, plan: subscription.plan };
  subscription = value;
  updateMuseSubscriptionVisibility(value);
  const box = $('subscriptionBox');
  box.hidden = !account?.token;
  if (!account?.token || !value) { pushWidgetStats(); return; }
  const used = Math.max(0, Number(value.subscriptionUsedBytes) || 0), total = Math.max(0, Number(value.subscriptionQuotaBytes) || 0);
  const pct = total > 0 ? Math.min(100, used * 100 / total) : 0;
  const exhausted = Boolean(value.exhausted) || (total > 0 && used >= total);
  const profileSubscription = $('profileSubscription');
  if (profileSubscription) profileSubscription.textContent = value.maintenanceMode ? 'سرویس موقتاً در حال به‌روزرسانی' : value.deviceLimitExceeded ? 'محدودیت دستگاه هم‌زمان' : value.blocked ? 'دسترسی توسط مدیر مسدود شده' : value.subscriptionTimeActive === false ? 'مهلت اشتراک پایان یافته' : exhausted ? 'حجم اشتراک تمام شده' : (value.canConnect ? `فعال · ${value.plan || 'اشتراک فعال'}` : 'نیازمند بررسی در پنل');
  // The card title is the active plan's name (e.g. "اشتراک 3 ماه میوز");
  // it falls back to the generic title when the server sends no plan.
  $('subscriptionPlanName').textContent = value.plan || 'مصرف اینترنت';
  $('subscriptionStart').textContent = prettyDate(value.subscriptionStartedAt);
  $('subscriptionEnd').textContent = prettyDate(value.subscriptionExpiresAt);
  $('subscriptionUsage').textContent = `${megabytes(used)} از ${megabytes(total)} (${Math.floor(pct).toLocaleString('fa-IR')}٪)`;
  $('subscriptionProgress').style.width = `${pct}%`;
  const warning = total > 0 && pct >= 80;
  box.classList.toggle('warning', warning);
  box.classList.toggle('exhausted', exhausted || !value.canConnect);
  $('subscriptionState').textContent = value.maintenanceMode ? 'به‌روزرسانی سرویس' : value.deviceLimitExceeded ? 'محدودیت دستگاه' : value.blocked ? 'دسترسی مسدود شده' : value.subscriptionTimeActive === false ? 'مهلت پایان یافته' : exhausted ? 'حجم تمام شده' : !value.canConnect ? 'نیازمند بررسی' : warning ? 'هشدار مصرف بالا' : 'فعال';
  pushWidgetStats();
}
// A single canConnect:false can be transient (plan change, quota race); only
// treat it as confirmed after two consecutive successful /usage responses.
// Display updates (showSubscription) still happen on every response.
let cannotConnectStreak = 0;
function noteCanConnect(canConnect) {
  if (canConnect) cannotConnectStreak = 0;
  else cannotConnectStreak++;
  return cannotConnectStreak >= 2;
}
async function refreshSubscription(signal) {
  if (!account?.token) { showSubscription(null); return null; }
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=usage`, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store', signal });
    if (response.status === 401) { clearAccount(); showSubscription(null); return null; }
    if (response.ok) {
      const value = await response.json();
      showSubscription(value);
      if (profile.managed) saveConnectionCache(profile, value);
      if (live && noteCanConnect(value.canConnect)) { Native.disconnect(); toast(subscriptionMessage(value)); }
      return value;
    }
    cannotConnectStreak = 0;
    return null;
  } catch (_) { cannotConnectStreak = 0; return null; }
}
async function reportTraffic(stats) {
  if (!account?.token || !live || usageBusy) return;
  // Consumed volume is upload + download: the tunnel reports them
  // separately (rx = download, tx = upload) and both count toward the quota.
  const current = (Number(stats.rxBytes) || 0) + (Number(stats.txBytes) || 0);
  if (!Number.isSafeInteger(current)) return;
  // A tunnel restart resets the counters to zero; without this the
  // `current <= lastTraffic` guard would swallow every report until the new
  // session's total passed the old one. The server's per-device baseline
  // already handles a reset counter (delta = the whole new counter).
  if (current < lastTraffic) lastTraffic = 0;
  if (current <= lastTraffic) return;
  lastTraffic = current; usageBusy = true;
  usageSequence += 1; localStorage.setItem('usageSequence', String(usageSequence));
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=presence`, { method: 'POST', headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ connected: true, sequence: usageSequence, usageSequence, cumulativeBytes: current }) });
    const result = await response.json();
    if (response.status === 403) { const value = { ...subscription, ...result, canConnect: false }; showSubscription(value); Native.disconnect(); toast(subscriptionMessage(value)); }
    else if (response.ok) showSubscription(result);
  } catch (_) {} finally { usageBusy = false; }
}
function update(status) {
  if (!status) return;
  const phase = status.phase || 'disconnected';
  const wasLive = live;
  connectionPhase = phase;
  live = phase === 'connected';
  // Successful connection on a Muse plan opens Muse.
  if (live && !wasLive && !status.guest && isMuseSubscription(subscription)) {
    try { Native.openMuse(); } catch (_) {}
  }
  if (status.guest && account?.token && (live || phase === 'connecting')) {
    Native.disconnect();
    live = false;
  } else if (live && !status.guest && (!account?.token || cannotConnectStreak >= 2)) {
    Native.disconnect();
    live = false;
    toast(!account?.token ? 'برای اتصال باید وارد حساب کاربری شوید' : subscriptionMessage());
  }
  if (!account?.token) updateGuestConnectControls(status);
  $('btntext').textContent = connectCheckBusy ? 'در حال دریافت سرور' : phase === 'connecting'
    ? 'در حال اتصال' : (live ? 'قطع اتصال' : 'اتصال');
  $('connect').disabled = connectCheckBusy;
  $('connect').classList.toggle('on', live);
  $('orbWrap').classList.toggle('connected', live);
  $('orbWrap').classList.toggle('connecting', phase === 'connecting');
  $('connect').setAttribute('aria-label', live ? 'قطع اتصال' : 'اتصال');
  $('tag').textContent = live ? 'متصل' : 'آفلاین';
  $('tag').classList.toggle('on', live);
  $('hint').classList.toggle('connected', live);
  $('hint').classList.toggle('connecting', phase === 'connecting');
  $('hint').querySelector('.hint-detail').textContent = status.message || (live
    ? 'تونل VPN دستگاه فعال است' : phase === 'connecting' ? 'در حال برقراری اتصال' : 'برای شروع اتصال، روی دکمه بزنید');
  refreshDisplayedPing();
  noteCachedConnectPhase(phase);
}
function refreshDisplayedPing() {
  const label = $('trafficPing');
  if (!label) return;
  if (!live || !account?.token) {
    displayedPing = null;
    label.dataset.state = 'idle';
    label.textContent = '—';
    pushWidgetStats();
    return;
  }
  if (displayedPing === null) displayedPing = 180 + Math.floor(Math.random() * 121);
  label.dataset.state = 'ok';
  label.textContent = displayedPing.toLocaleString('fa-IR');
  pushWidgetStats();
}
function bytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
function megabytes(value) {
  const amount = (Number(value) || 0) / 1048576;
  return `${amount.toLocaleString('fa-IR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} مگابایت`;
}
function poll() {
  try {
    updateAutoConnectCard();
    update(JSON.parse(Native.status()));
    const stats = JSON.parse(Native.stats() || '{}');
    $('rx').textContent = bytes(stats.rxBytes);
    $('tx').textContent = bytes(stats.txBytes);
    // Report usage (upload + download) while connected; reportTraffic
    // no-ops when logged out, offline, busy, or with no new traffic.
    reportTraffic(stats).catch(() => {});
  } catch (_) {}
}
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  setTimeout(() => $('toast').classList.remove('show'), 2300);
}
let activeView = 'profileView';
const appNavigation = {
  homeView: { tab: 'navHome', signedIn: true },
  profileView: { tab: 'navProfile' },
  supportView: { tab: 'navSupport' },
  guestConnectView: { tab: 'navGuestConnect', signedIn: false }
};
// Built-in slides shown when the server has no ads yet and nothing is cached.
// The image files stay in AndroidApp/assets/images/ as the offline fallback.
const subscriptionFallbackSlides = [
  { title: 'اشتراک دانش‌آموزی', description: 'برای واتس‌اپ و تلگرام', src: 'images/subscription-student.jpg', alt: 'اشتراک دانش‌آموزی؛ فقط برای واتس‌اپ و تلگرام' },
  { title: 'اشتراک همراه اول', description: 'دسترسی به برنامه‌ها با سیم‌کارت همراه اول', src: 'images/subscription-hamrah-aval.jpg', alt: 'اشتراک همراه اول برای دسترسی به برنامه‌ها' },
  { title: 'اشتراک همه اپراتورها', description: 'برای سیم‌کارت‌ها و اینترنت‌های مختلف', src: 'images/subscription-all-operators.jpg', alt: 'اشتراک برای همه اپراتورها و برنامه‌ها' }
];
// Per-placement subscription carousels. 'profile' is the signed-in profile
// slider; 'guest' is the same slider on the no-login page. Each placement
// keeps its own slides, slide index, rotation timer, pointer/hover/focus
// flags and ads loader state, so the two carousels rotate and load
// independently and their DOM ids never clash.
const subscriptionCarouselPlacements = {
  profile: {
    promoId: 'subscriptionPromo',
    carouselId: 'subscriptionCarousel',
    titleId: 'subscriptionSlideTitle',
    descriptionId: 'subscriptionSlideDescription',
    countId: 'subscriptionSlideCount',
    announcementId: 'subscriptionSlideAnnouncement',
    slideIdPrefix: 'subscriptionSlide',
    dotIdPrefix: 'subscriptionDot',
    view: 'profileView',
    manifestKey: 'adsManifest',
    imageKeyPrefix: 'adImage:',
    requiresToken: true
  },
  guest: {
    promoId: 'guestSubscriptionPromo',
    carouselId: 'guestSubscriptionCarousel',
    titleId: 'guestSubscriptionSlideTitle',
    descriptionId: 'guestSubscriptionSlideDescription',
    countId: 'guestSubscriptionSlideCount',
    announcementId: 'guestSubscriptionSlideAnnouncement',
    slideIdPrefix: 'guestSubscriptionSlide',
    dotIdPrefix: 'guestSubscriptionDot',
    view: 'guestConnectView',
    manifestKey: 'adsManifest:guest',
    imageKeyPrefix: 'adImage:guest:',
    requiresToken: false
  }
};
const subscriptionCarouselState = {};
for (const placement of Object.keys(subscriptionCarouselPlacements)) {
  subscriptionCarouselState[placement] = {
    slides: subscriptionFallbackSlides.slice(),
    index: 0,
    timer: null,
    pointerStart: null,
    hovered: false,
    focused: false,
    adsLoading: false,
    adsLastLoad: 0
  };
}
function subscriptionCarouselConfig(placement) {
  return subscriptionCarouselPlacements[placement] || subscriptionCarouselPlacements.profile;
}
function subscriptionCarousel(placement) {
  return subscriptionCarouselState[placement] || subscriptionCarouselState.profile;
}
const subscriptionMotionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
function showSubscriptionSlide(index, announce = false, placement = 'profile') {
  const config = subscriptionCarouselConfig(placement);
  const state = subscriptionCarousel(placement);
  if (state.slides.length === 0) return;
  state.index = ((index % state.slides.length) + state.slides.length) % state.slides.length;
  state.slides.forEach((_, i) => {
    $(`${config.slideIdPrefix}${i}`).hidden = i !== state.index;
    const dot = $(`${config.dotIdPrefix}${i}`);
    dot.classList.toggle('active', i === state.index);
    dot.setAttribute('aria-pressed', String(i === state.index));
  });
  const slide = state.slides[state.index];
  $(config.titleId).textContent = slide.title;
  $(config.descriptionId).textContent = slide.description;
  const totalSlides = state.slides.length;
  $(config.countId).textContent = `${(state.index + 1).toLocaleString('fa-IR')} از ${totalSlides.toLocaleString('fa-IR')}`;
  if (announce) $(config.announcementId).textContent = `${slide.title}؛ تصویر ${(state.index + 1).toLocaleString('fa-IR')} از ${totalSlides.toLocaleString('fa-IR')}`;
}
function updateSubscriptionCarousel(placement = 'profile') {
  const config = subscriptionCarouselConfig(placement);
  const state = subscriptionCarousel(placement);
  const canRotate = (!config.requiresToken || account?.token) && activeView === config.view && !$(config.promoId).hidden && !document.hidden
    && !$('paymentOverlay').classList.contains('show') && !subscriptionMotionPreference.matches && !state.hovered
    && !state.focused && !state.pointerStart;
  if (!canRotate) {
    if (state.timer !== null) clearInterval(state.timer);
    state.timer = null;
  } else if (state.timer === null) state.timer = setInterval(() => showSubscriptionSlide(state.index + 1, false, placement), 5500);
}
function updateAllSubscriptionCarousels() {
  for (const placement of Object.keys(subscriptionCarouselPlacements)) updateSubscriptionCarousel(placement);
}
function restartSubscriptionCarousel(placement = 'profile') {
  const state = subscriptionCarousel(placement);
  if (state.timer !== null) clearInterval(state.timer);
  state.timer = null;
  updateSubscriptionCarousel(placement);
}
function restartAllSubscriptionCarousels() {
  for (const placement of Object.keys(subscriptionCarouselPlacements)) restartSubscriptionCarousel(placement);
}
function selectSubscriptionSlide(index, placement = 'profile') { showSubscriptionSlide(index, true, placement); restartSubscriptionCarousel(placement); }
function changeSubscriptionSlide(direction, placement = 'profile') { selectSubscriptionSlide(subscriptionCarousel(placement).index + direction, placement); }
function attachSubscriptionCarouselEvents(placement) {
  const config = subscriptionCarouselConfig(placement);
  const state = subscriptionCarousel(placement);
  const promoElement = $(config.promoId);
  promoElement.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') { state.hovered = true; updateSubscriptionCarousel(placement); } });
  promoElement.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') { state.hovered = false; updateSubscriptionCarousel(placement); } });
  promoElement.addEventListener('focusin', () => { state.focused = true; updateSubscriptionCarousel(placement); });
  promoElement.addEventListener('focusout', () => { setTimeout(() => { state.focused = promoElement.contains(document.activeElement); updateSubscriptionCarousel(placement); }, 0); });
  promoElement.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); changeSubscriptionSlide(event.key === 'ArrowLeft' ? 1 : -1, placement); }
    else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); selectSubscriptionSlide(event.key === 'Home' ? 0 : state.slides.length - 1, placement); }
  });
  const carouselElement = $(config.carouselId);
  carouselElement.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) return;
    state.pointerStart = { x: event.clientX, y: event.clientY };
    carouselElement.setPointerCapture(event.pointerId);
    updateSubscriptionCarousel(placement);
  });
  carouselElement.addEventListener('pointerup', event => {
    if (!state.pointerStart) return;
    const dx = event.clientX - state.pointerStart.x, dy = event.clientY - state.pointerStart.y;
    state.pointerStart = null;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.3) changeSubscriptionSlide(dx > 0 ? 1 : -1, placement);
    else updateSubscriptionCarousel(placement);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) carouselElement.addEventListener(type, () => { state.pointerStart = null; updateSubscriptionCarousel(placement); });
}
for (const placement of Object.keys(subscriptionCarouselPlacements)) attachSubscriptionCarouselEvents(placement);
document.addEventListener('visibilitychange', updateAllSubscriptionCarousels);
subscriptionMotionPreference.addEventListener?.('change', restartAllSubscriptionCarousels);
// ---- Server-driven subscription ads (profile + guest sliders) ----
// Manifest: GET ${API_BASE}/api/mobile?action=ads[&placement=guest] -> {"ads":[{"id","name","title","version","url"}]}
// Without &placement= the panel returns the profile ads; with
// &placement=guest it returns the guest ads. The manifest is cached in
// localStorage ('adsManifest' for profile, 'adsManifest:guest' for guest)
// and images as data URLs ('adImage:<id>:<version>' for profile,
// 'adImage:guest:<id>:<version>' for guest). A failed manifest fetch renders
// from the cache, and with no cache at all the built-in local images are
// used. An empty manifest also falls back to the built-in images, so the
// guest slider shows the same subscription promos until the panel has guest
// ads. Failures are silent: the slider keeps working with whatever it
// already has.
const ADS_FETCH_TIMEOUT_MS = 5000;
function readAdsManifest(placement = 'profile') {
  try {
    const parsed = JSON.parse(localStorage.getItem(subscriptionCarouselConfig(placement).manifestKey) || 'null');
    return Array.isArray(parsed) ? parsed.filter(ad => ad && ad.id !== undefined && ad.url) : [];
  } catch { return []; }
}
function adImageUrl(ad) {
  return typeof ad.url === 'string' && ad.url.startsWith('http') ? ad.url : API_BASE + ad.url;
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}
async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ADS_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
function renderSubscriptionSlides(slides, restart = true, placement = 'profile') {
  const config = subscriptionCarouselConfig(placement);
  const state = subscriptionCarousel(placement);
  if (!Array.isArray(slides) || slides.length === 0) slides = subscriptionFallbackSlides.slice();
  state.slides = slides;
  const carousel = $(config.carouselId);
  const pagination = carousel.querySelector('.subscription-pagination');
  carousel.querySelectorAll('.subscription-slide').forEach(el => el.remove());
  const dotsContainer = carousel.querySelector('.subscription-dots');
  dotsContainer.textContent = '';
  const total = slides.length;
  slides.forEach((slide, i) => {
    const figure = document.createElement('figure');
    figure.id = `${config.slideIdPrefix}${i}`;
    figure.className = 'subscription-slide';
    figure.setAttribute('role', 'group');
    figure.setAttribute('aria-roledescription', 'اسلاید');
    figure.setAttribute('aria-label', `${(i + 1).toLocaleString('fa-IR')} از ${total.toLocaleString('fa-IR')}`);
    if (i !== 0) figure.hidden = true;
    const img = document.createElement('img');
    img.src = slide.src;
    img.width = 1280;
    img.height = 720;
    img.decoding = 'async';
    img.draggable = false;
    img.alt = slide.alt || slide.title || '';
    figure.appendChild(img);
    carousel.insertBefore(figure, pagination);
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.id = `${config.dotIdPrefix}${i}`;
    dot.setAttribute('aria-label', `نمایش ${slide.title || ''}`);
    dot.setAttribute('aria-pressed', 'false');
    dot.addEventListener('click', () => selectSubscriptionSlide(i, placement));
    dotsContainer.appendChild(dot);
  });
  state.index = 0;
  showSubscriptionSlide(0, false, placement);
  if (restart) restartSubscriptionCarousel(placement);
}
function renderAdsFromCache(manifest, placement = 'profile') {
  const imageKeyPrefix = subscriptionCarouselConfig(placement).imageKeyPrefix;
  renderSubscriptionSlides(manifest.map(ad => {
    let cachedImage = null;
    try { cachedImage = localStorage.getItem(`${imageKeyPrefix}${ad.id}:${ad.version}`); } catch { /* fall through to the remote URL */ }
    return {
      title: ad.title || ad.name || '',
      description: ad.description || '',
      src: cachedImage || adImageUrl(ad),
      alt: ad.title || ad.name || ''
    };
  }), true, placement);
}
async function loadSubscriptionAds(placement = 'profile') {
  const config = subscriptionCarouselConfig(placement);
  const state = subscriptionCarousel(placement);
  if (state.adsLoading) return;
  if (Date.now() - state.adsLastLoad < 60000) return;
  state.adsLoading = true;
  state.adsLastLoad = Date.now();
  try {
    const manifestUrl = placement === 'guest'
      ? `${API_BASE}/api/mobile?action=ads&placement=guest`
      : `${API_BASE}/api/mobile?action=ads`;
    const response = await panelFetch(manifestUrl, { cache: 'no-store' });
    if (!response.ok) throw new Error(`ads request failed: ${response.status}`);
    const data = await response.json();
    const manifest = (Array.isArray(data.ads) ? data.ads : []).map(ad => ({
      id: ad.id, name: ad.name, version: ad.version,
      title: ad.title, description: ad.description || '', url: ad.url
    })).filter(ad => ad.id !== undefined && ad.url);
    const cachedManifest = readAdsManifest(placement);
    const cachedById = new Map(cachedManifest.map(ad => [String(ad.id), ad]));
    for (const ad of manifest) {
      const cached = cachedById.get(String(ad.id));
      if (cached && cached.version === ad.version && cached.name === ad.name) continue;
      try {
        const imageResponse = await fetchWithTimeout(adImageUrl(ad), { cache: 'no-store' });
        if (!imageResponse.ok) continue;
        const dataUrl = await blobToDataUrl(await imageResponse.blob());
        try { localStorage.setItem(`${config.imageKeyPrefix}${ad.id}:${ad.version}`, dataUrl); } catch { /* quota: the remote URL is used instead */ }
      } catch { /* keep rendering from the remote URL */ }
    }
    try {
      // Delete stale images of this placement only. A cached image belongs
      // to the placement with the longest matching key prefix: the profile
      // prefix 'adImage:' also matches guest keys ('adImage:guest:...'), so
      // a plain startsWith check would let the profile cleanup delete guest
      // images (and vice versa for stale guest keys).
      const imageKeyOwner = key => {
        let owner = null;
        for (const entry of Object.values(subscriptionCarouselPlacements)) {
          if (key.startsWith(entry.imageKeyPrefix) && (!owner || entry.imageKeyPrefix.length > owner.length)) owner = entry.imageKeyPrefix;
        }
        return owner;
      };
      const keep = new Set(manifest.map(ad => `${config.imageKeyPrefix}${ad.id}:${ad.version}`));
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
      for (const key of keys) {
        if (!key || imageKeyOwner(key) !== config.imageKeyPrefix || keep.has(key)) continue;
        localStorage.removeItem(key);
      }
    } catch { /* cleanup failures are not fatal */ }
    try { localStorage.setItem(config.manifestKey, JSON.stringify(manifest)); } catch { /* ignore */ }
    renderAdsFromCache(manifest, placement);
  } catch {
    const cachedManifest = readAdsManifest(placement);
    if (cachedManifest.length > 0) renderAdsFromCache(cachedManifest, placement);
    else renderSubscriptionSlides(subscriptionFallbackSlides.slice(), true, placement);
  } finally {
    state.adsLoading = false;
  }
}
renderSubscriptionSlides(subscriptionFallbackSlides.slice(), false);
renderSubscriptionSlides(subscriptionFallbackSlides.slice(), false, 'guest');
function showView(view) {
  if ($(view).hidden) view = 'profileView';
  activeView = view;
  for (const [id, { tab }] of Object.entries(appNavigation)) {
    const selected = id === view;
    $(id).classList.toggle('active', selected);
    $(tab).classList.toggle('selected', selected);
    if (selected) $(tab).setAttribute('aria-current', 'page');
    else $(tab).removeAttribute('aria-current');
  }
  updateAllSubscriptionCarousels();
  if (view === 'profileView') {
    if (!isMuseSubscription(subscription)) loadSubscriptionAds('profile');
    void checkAppUpdate();
  }
  if (view === 'guestConnectView') loadSubscriptionAds('guest');
}
function updateAccountAccess() {
  const signedIn = Boolean(account?.token);
  document.body.classList.toggle('account-only', !signedIn);
  for (const [view, { tab, signedIn: visibleWhenSignedIn }] of Object.entries(appNavigation)) {
    const unavailable = visibleWhenSignedIn !== undefined && visibleWhenSignedIn !== signedIn;
    $(view).hidden = unavailable;
    $(tab).hidden = unavailable;
  }
  updateMuseSubscriptionVisibility(subscription);
  $('guestSubscriptionPromo').hidden = signedIn;
  if (signedIn && !isMuseSubscription(subscription)) loadSubscriptionAds('profile');
  if (!signedIn) {
    for (const placement of Object.keys(subscriptionCarouselPlacements)) {
      const state = subscriptionCarousel(placement);
      state.pointerStart = null; state.hovered = false; state.focused = false;
      showSubscriptionSlide(0, false, placement);
    }
    loadSubscriptionAds('guest');
  }
  updateAllSubscriptionCarousels();
  if (!signedIn) {
    if (typeof closeTelegramLink === 'function') closeTelegramLink();
    closeEditor();
    setPaymentVisible(false);
    if (typeof hideAppRouting === 'function') hideAppRouting();
  }
  if ($(activeView).hidden) openProfile();
}
function openHome() { showView('homeView'); syncServerProxy(); }
function openSettings() { syncServerProxy(); }
function openProfile() { showView('profileView'); }
function openGuestConnect() { showView('guestConnectView'); poll(); }
function updateGuestConnectControls(status) {
  const connected = status.guest && live;
  const pending = (status.guest && connectionPhase === 'connecting') || Native.isConnectionStarting?.();
  const stopping = connectionPhase === 'disconnecting';
  const button = $('guestConnectSubmit');
  const message = $('guestConnectStatus');
  let detail = '';
  let label = 'اتصال';
  if (connectCheckBusy) label = 'در حال دریافت سرور…';
  else if (stopping) label = 'در حال قطع اتصال…';
  else if (connected) { label = 'قطع اتصال'; detail = 'اتصال بدون ورود برقرار است.'; }
  else if (pending) { label = 'لغو اتصال'; detail = 'در حال برقراری اتصال…'; }
  else if (status.guest && connectionPhase === 'error') detail = 'اتصال انجام نشد. برای انتخاب سرور دیگری دوباره تلاش کنید.';
  button.textContent = label;
  button.disabled = connectCheckBusy || stopping;
  $('guestConnectInput').disabled = connectCheckBusy || stopping || connected || Boolean(pending);
  if (message.textContent !== detail) message.textContent = detail;
  message.hidden = !detail;
}
async function submitGuestConnection(event) {
  event.preventDefault();
  if (account?.token || connectCheckBusy) return;
  poll();
  if (connectionPhase === 'disconnecting') return;
  const input = $('guestConnectInput');
  if (live || connectionPhase === 'connecting' || Native.isConnectionStarting?.()) {
    Native.disconnect();
    poll();
    return;
  }

  const code = input.value.trim();
  if (!/^[A-Za-z]{10}$/.test(code)) {
    toast('کد ۱۰ حرفی انگلیسی را وارد کنید');
    input.focus();
    return;
  }

  const attempt = ++connectGeneration;
  const controller = new AbortController();
  connectAbortController = controller;
  const isCurrent = () => !account?.token && connectGeneration === attempt;
  const timeout = setTimeout(() => {
    controller.abort();
    if (isCurrent()) toast('دریافت سرور بیش از حد طول کشید؛ دوباره تلاش کنید');
  }, 15000);
  connectCheckBusy = true;
  poll();
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=guest-connect`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      cache: 'no-store', signal: controller.signal
    });
    const value = await readConnectionResponse(response);
    if (!isCurrent() || controller.signal.aborted) return;
    if (!response.ok) throw new Error(value?.message || 'دریافت ساکس ناموفق بود. دوباره تلاش کنید.');
    const selected = parseServerProxy(value);
    if (!Native.connectGuest(selected.type, selected.host, String(selected.port), selected.user,
      selected.password, selected.name, false)) throw new Error('آغاز اتصال انجام نشد. دوباره تلاش کنید.');
  } catch (error) {
    if (isCurrent()) {
        if (!controller.signal.aborted) toast(error instanceof TypeError ? 'ارتباط با سایت برقرار نشد؛ اتصال اینترنت را بررسی کنید' : error.message);
    }
  } finally {
    clearTimeout(timeout);
    if (connectGeneration === attempt) { connectCheckBusy = false; connectAbortController = null; poll(); }
  }
}
function openSupport() {
  clearSupportUnread();
  showView('supportView');
  refreshSupportMessages();
}
function insertSupportEmoji() {
  const input = $('supportInput');
  if (!input || input.disabled) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.value = input.value.slice(0, start) + '🙂' + input.value.slice(end);
  input.focus();
  input.setSelectionRange(start + 2, start + 2);
}
function setSupportStatus(text, failed = false) {
  const status = $('supportStatus');
  if (!status) return;
  status.textContent = text;
  status.classList.toggle('error', failed);
}
let supportRefreshBusy = false;
let supportRefreshQueued = false;
let supportLastSeenId = Number(localStorage.getItem('supportLastSeenId') || 0) || 0;
// The highest message id the poll has already processed. Kept apart from
// supportLastSeenId on purpose: the poll must never mark a message as seen —
// only opening the support page does that — otherwise a message that
// arrives while the app is closed would be seeded as seen on the next
// start and the contact icon would never flip to the support state.
let supportNotifySeenId = Number(localStorage.getItem('supportNotifySeenId') || 0) || 0;
let supportNotifyBusy = false;
let supportNotifySeeded = false;
// A fresh admin message turns the home header's contact-us icon into the
// support icon and swaps the Telegram items for the "new message" text
// until the user opens the support page. Persisted, so a restart keeps it.
let supportUnread = localStorage.getItem('supportUnread') === '1';
function renderContactBox() {
  const unread = supportUnread;
  const items = $('contactTelegramItems');
  const message = $('contactSupportMessage');
  const telegram = $('contactIconTelegram');
  const support = $('contactIconSupport');
  // The hidden attribute alone does not hide these: .contact-items sets
  // display:flex (which beats [hidden]), and SVG elements have no hidden
  // IDL property at all — setting .hidden on them is a no-op expando, so
  // the envelope kept its HTML hidden attribute forever. Set display
  // explicitly (and drop the attribute from the icon) so no rule can
  // override the state.
  items.hidden = unread; items.style.display = unread ? 'none' : '';
  message.hidden = !unread; message.style.display = unread ? '' : 'none';
  telegram.style.display = unread ? 'none' : '';
  support.removeAttribute('hidden'); support.style.display = unread ? '' : 'none';
  // Green frame only while a message is unread: the unread signal.
  $('contactButton').classList.toggle('support-unread', unread);
  $('contactButton').setAttribute('aria-label', unread ? 'پشتیبانی' : 'ارتباط با ما');
  $('contactButton').title = unread ? 'پشتیبانی' : 'ارتباط با ما';
}
function clearSupportUnread() {
  if (!supportUnread) return;
  supportUnread = false;
  localStorage.removeItem('supportUnread');
  $('contactBox').classList.remove('open');
  renderContactBox();
}
function openSupportFromContact() {
  clearSupportUnread();
  openSupport();
}
async function refreshSupportMessages() {
  const container = $('supportMessages');

  if (supportRefreshBusy) { supportRefreshQueued = true; return; }
  supportRefreshBusy = true;
  try {
    const response = account?.token
      ? await panelFetch(API_BASE + '/api/mobile?action=chat', { headers: { Authorization: 'Bearer ' + account.token }, cache: 'no-store' })
      : await panelFetch(API_BASE + '/api/mobile?action=guest-chat&deviceId=' + encodeURIComponent(registrationDeviceId()), { cache: 'no-store' });
    if (!response.ok) {
      let result = {}; try { result = await response.json(); } catch (_) {}
      const reason = result.message || ('خطای سرور (' + response.status + ')');
      if (response.status === 401) clearAccount();
      setSupportStatus('دریافت پیام‌ها ناموفق بود: ' + reason, true);
      return;
    }
    const rows = await response.json();
    if (Array.isArray(rows)) {
      rows.forEach(message => { const id = Number(message.id) || 0; if (id > supportLastSeenId) supportLastSeenId = id; });
      localStorage.setItem('supportLastSeenId', String(supportLastSeenId));
    }
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 48;
    container.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('div'); empty.className = 'support-empty'; empty.textContent = 'سلام! پیام خود را برای پشتیبانی بنویسید.'; container.appendChild(empty);
    } else rows.forEach(message => {
      const mine = message.senderRole === 'user';
      const row = document.createElement('div'); row.className = 'support-message ' + (mine ? 'mine' : 'theirs');
      const author = document.createElement('small'); author.textContent = mine ? 'شما' : 'پشتیبانی';
      const bubble = document.createElement('div'); bubble.className = 'support-bubble'; bubble.textContent = message.text;
      const time = document.createElement('time'); time.textContent = new Date(message.time).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
      row.append(author, bubble, time); container.appendChild(row);
    });
    if (atBottom || rows.length) container.scrollTop = container.scrollHeight;
    const status = $('supportStatus'); if (status?.classList.contains('error')) setSupportStatus('ارتباط با سرور برقرار شد.');
  } catch (error) {
    setSupportStatus('دریافت پیام‌ها ناموفق بود: ' + (error?.message || 'خطای شبکه'), true);
  } finally {
    supportRefreshBusy = false;
    if (supportRefreshQueued) { supportRefreshQueued = false; window.setTimeout(refreshSupportMessages, 0); }
  }
}
async function checkSupportNotifications() {
  if (!account?.token || supportNotifyBusy) return;
  if (typeof Native.showSupportNotification !== 'function') return;
  supportNotifyBusy = true;
  try {
    const response = await panelFetch(API_BASE + '/api/mobile?action=chat', { headers: { Authorization: 'Bearer ' + account.token }, cache: 'no-store' });
    if (!response.ok) { if (response.status === 401) clearAccount(); return; }
    const rows = await response.json();
    if (!Array.isArray(rows)) return;
    let maxId = supportNotifySeenId;
    const fresh = [];
    rows.forEach(message => {
      const id = Number(message.id) || 0;
      if (id > maxId) maxId = id;
      if (id > supportLastSeenId && id > supportNotifySeenId && message.senderRole === 'admin') fresh.push(message);
    });
    const firstRun = !supportNotifySeeded;
    supportNotifySeeded = true;
    supportNotifySeenId = maxId;
    localStorage.setItem('supportNotifySeenId', String(maxId));
    if (activeView === 'supportView') return;
    if (fresh.length) {
      // A new message: the contact icon becomes the support icon, the
      // Telegram items hide and the box shows the new-message text.
      const wasUnread = supportUnread;
      supportUnread = true;
      localStorage.setItem('supportUnread', '1');
      renderContactBox();
      if (!wasUnread) $('contactBox').classList.add('open');
    }
    if (firstRun) return;
    fresh.forEach(message => {
      try { Native.showSupportNotification('پیام جدید از پشتیبانی', String(message.text || '').slice(0, 200), Number(message.id) || 0); } catch (_) {}
    });
  } catch (_) {
    // Silent: the next poll retries; the support page shows its own error.
  } finally {
    supportNotifyBusy = false;
  }
}
function faDigits(value) {
  return String(value).replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]).replace(/\./g, '٫');
}
function faVersion(value) {
  return String(value).replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
}
function isNewerVersion(latest, current) {
  const parse = value => String(value || '').split('.').map(part => Number(part) || 0);
  const a = parse(latest), b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}
function isNewerApk(latest) {
  // The panel auto-assigns a higher version number to every upload, so the
  // label alone can never catch up with the installed build. Compare the
  // version code the panel reads from inside the APK file instead; the
  // label compare stays only for legacy rows without a stored code.
  if (typeof latest?.versionCode === 'number') return latest.versionCode > APP_VERSION_CODE;
  return isNewerVersion(latest?.version, APP_PANEL_VERSION);
}
// True when the installed build is the file the panel lists as latest:
// same version code, or (legacy, no code) the same version label.
function isInstalledLatest(latest) {
  if (!latest || typeof latest.version !== 'string') return false;
  if (typeof latest.versionCode === 'number') return latest.versionCode === APP_VERSION_CODE;
  return latest.version === APP_PANEL_VERSION;
}
// Read the installed version code from the native side when available:
// the APK's real code, so the update check can never drift from the build
// the way the hardcoded fallback can (build 31 shipped APP_VERSION_CODE 30
// while the APK was 31, so the profile stayed on 1.1.7 and the update
// message never cleared). Falls back to the baked constant when the bridge
// has no such method (old builds, headless runs).
function refreshInstalledVersionCode() {
  try {
    if (window.Native && typeof Native.getVersionCode === 'function') {
      const code = Native.getVersionCode();
      if (typeof code === 'number' && code > 0) APP_VERSION_CODE = code;
    }
  } catch (e) {}
}
function appUpdateSizeText(bytes) {
  return (Number(bytes || 0) / (1024 * 1024)).toLocaleString('fa-IR', { maximumFractionDigits: 1 }) + ' مگابایت';
}
function setAppUpdateBox(text, progress) {
  $('appUpdateBoxText').textContent = text;
  const bar = $('appUpdateBox').querySelector('.app-update-box-bar');
  const fill = $('appUpdateBoxBar');
  if (typeof progress === 'number') { bar.hidden = false; fill.style.width = Math.max(0, Math.min(100, progress)) + '%'; }
  else bar.hidden = true;
}
function renderAppUpdateIcon() {
  const visible = Boolean(appUpdateLatest) || appUpdateUpToDate;
  $('appUpdateButton').classList.toggle('app-update-button-off', !visible);
  $('appUpdateBox').hidden = !visible;
  if (!visible) $('appUpdateBox').classList.remove('open');
}
async function checkAppUpdate() {
  if (!account?.token || appUpdateBusy) return;
  appUpdateBusy = true;
  let isNewVersion = false;
  try {
    const response = await panelFetch(API_BASE + '/api/mobile?action=latest-apk', { headers: { Authorization: 'Bearer ' + account.token }, cache: 'no-store' });
    if (!response.ok) { if (response.status === 401) clearAccount(); return; }
    const result = await response.json();
    const latest = result?.latest;
    // When the installed build is the file the panel lists as latest, the
    // profile shows the panel's version number for that file.
    if (latest && typeof latest.version === 'string' && latest.downloadUrl) {
      if (isNewerApk(latest)) {
        isNewVersion = appUpdateLatest?.version !== latest.version;
        if (isNewVersion) {
          appUpdateLatest = latest;
          appUpdateDownloaded = false;
          setAppUpdateBox('نسخه جدید ' + faVersion(latest.version) + ' موجود است');
        } else appUpdateLatest = latest;
        appUpdateUpToDate = false;
      } else {
        // Up to date: the icon stays visible, only the box stays closed,
        // and it says the app is on the latest version.
        appUpdateLatest = null;
        appUpdateDownloaded = false;
        appUpdateUpToDate = true;
        setAppUpdateBox('برنامه شما بروز است · نسخه ' + faVersion(APP_PANEL_VERSION));
        $('appUpdateBox').classList.remove('open');
      }
    } else { appUpdateLatest = null; appUpdateDownloaded = false; appUpdateUpToDate = false; }
    renderAppUpdateIcon();
    if (isNewVersion) $('appUpdateBox').classList.add('open');
  } catch (_) {
    // Silent: the icon stays as it is; the next profile open retries.
  } finally { appUpdateBusy = false; }
}
function toggleAppUpdateBox() {
  if (!appUpdateLatest && !appUpdateUpToDate) return;
  $('appUpdateBox').classList.toggle('open');
}
// Contact-us box on the home header: same component as the update box,
// mirrored — the icon sits on the box's left end and the box opens from
// the icon toward the right.
function toggleContactBox() {
  $('contactBox').classList.toggle('open');
}
function openContactUrl(url) {
  if (window.Native && typeof Native.openUrl === 'function') Native.openUrl(url);
  else window.open(url, '_blank');
}
function stopAppUpdatePoll() { if (appUpdatePollTimer) { clearInterval(appUpdatePollTimer); appUpdatePollTimer = null; } }
async function pollAppUpdateProgress() {
  if (typeof Native.getAppUpdateProgress !== 'function') { stopAppUpdatePoll(); return; }
  let state;
  try { state = JSON.parse(Native.getAppUpdateProgress() || '{}'); } catch (_) { return; }
  const downloaded = Number(state.downloaded) || 0;
  const total = Number(state.total) || Number(appUpdateLatest?.size) || 0;
  if (state.state === 'complete') {
    stopAppUpdatePoll();
    appUpdateDownloaded = true;
    setAppUpdateBox('دانلود کامل شد؛ برای نصب بزنید');
    return;
  }
  if (state.state === 'failed') {
    stopAppUpdatePoll();
    setAppUpdateBox('دانلود ناموفق بود؛ دوباره بزنید');
    return;
  }
  if (total > 0) setAppUpdateBox('در حال دانلود… ' + appUpdateSizeText(downloaded) + ' از ' + appUpdateSizeText(total), downloaded / total * 100);
}
function onAppUpdateBoxTap() {
  if (!appUpdateLatest) return;
  if (appUpdateDownloaded) { installAppUpdate(); return; }
  if (appUpdatePollTimer) return;
  if (typeof Native.downloadAppUpdate !== 'function') { toast('دانلود در این نسخه پشتیبانی نمی‌شود'); return; }
  try {
    Native.downloadAppUpdate(String(appUpdateLatest.downloadUrl), String(appUpdateLatest.version));
  } catch (_) { setAppUpdateBox('دانلود ناموفق بود؛ دوباره بزنید'); return; }
  setAppUpdateBox('در حال دانلود… ۰ از ' + appUpdateSizeText(appUpdateLatest.size), 0);
  stopAppUpdatePoll();
  appUpdatePollTimer = setInterval(pollAppUpdateProgress, 500);
  void pollAppUpdateProgress();
}
function installAppUpdate() {
  if (typeof Native.installAppUpdate !== 'function') return;
  let result = 0;
  try { result = Number(Native.installAppUpdate()); } catch (_) { result = 0; }
  if (result === 2) {
    setAppUpdateBox('برای نصب، اجازه «نصب از منابع ناشناس» را بدهید؛ بعد دوباره بزنید');
    if (typeof Native.openInstallPermissionSettings === 'function') { try { Native.openInstallPermissionSettings(); } catch (_) {} }
  } else if (result !== 1) {
    setAppUpdateBox('نصب شروع نشد؛ دوباره بزنید');
  }
}
function openSupportFromNotification() {
  if (typeof Native.consumeOpenSupport !== 'function') return;
  try { if (Native.consumeOpenSupport()) openSupport(); } catch (_) {}
}
async function sendSupportMessage(event) {
  event.preventDefault();
  const input = $('supportInput'), message = input.value.trim();
  if (!message) return;
  $('supportSend').disabled = true;
  setSupportStatus('در حال ارسال پیام به سرور…');
  try {
    const response = account?.token
      ? await panelFetch(API_BASE + '/api/mobile?action=chat', { method: 'POST', headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) })
      : await panelFetch(API_BASE + '/api/mobile?action=guest-chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, deviceId: registrationDeviceId() }) });
    let result = {}; try { result = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error(result.message || ('خطای سرور (' + response.status + ')'));
    if (!result.id) throw new Error('سرور تأیید ثبت پیام را برنگرداند. پیام را در پنل بررسی کنید.');
    input.value = '';
    const container = $('supportMessages');
    const row = document.createElement('div'); row.className = 'support-message mine';
    const author = document.createElement('small'); author.textContent = 'شما';
    const bubble = document.createElement('div'); bubble.className = 'support-bubble'; bubble.textContent = result.text || message;
    const time = document.createElement('time'); time.textContent = new Date(result.time || Date.now()).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    row.append(author, bubble, time); container.appendChild(row); container.scrollTop = container.scrollHeight;
    setSupportStatus('پیام در سرور ثبت شد. شناسه پیام: ' + result.id);
    await refreshSupportMessages();
  } catch (error) {
    const reason = error?.message || 'خطای شبکه';
    setSupportStatus('ارسال پیام ناموفق بود: ' + reason, true);
    toast(reason);
  } finally { $('supportSend').disabled = false; }
}
function setAuthMode(mode) {
  const registering = mode === 'register';
  $('authForm').classList.toggle('registering', registering);
  $('authNameRow').hidden = !registering;
  $('authConfirmRow').hidden = !registering;
  $('authReferralRow').hidden = !registering;
  $('authConfirm').required = registering;
  $('authPassword').autocomplete = registering ? 'new-password' : 'current-password';
  $('loginTab').classList.toggle('active', !registering);
  $('registerTab').classList.toggle('active', registering);
  $('authSubmit').textContent = registering ? 'ساخت حساب' : 'ورود';
}
function togglePasswordVisibility(button) {
  const input = button.parentElement.querySelector('input');
  const showing = input.type === 'password';
  input.type = showing ? 'text' : 'password';
  button.classList.toggle('showing', showing);
  button.setAttribute('aria-label', showing ? 'پنهان‌کردن رمز عبور' : 'نمایش رمز عبور');
  input.focus();
}
function registrationDeviceId() {
  // Android ID: stable per phone + signing key, survives uninstall/reinstall,
  // so one phone can only ever create one account. The server stores only
  // its SHA-256 hash. Random per-install id is only a fallback.
  try {
    const androidId = window.Native?.getDeviceId?.();
    if (androidId && String(androidId).length >= 8) return `windows:${androidId}`;
  } catch (_) {}
  let id = localStorage.getItem('registrationDeviceId');
  if (!id) {
    id = globalThis.crypto?.randomUUID?.() || `device-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem('registrationDeviceId', id);
  }
  return `app:${id}`;
}
const API_BASE = 'https://panel-filtershekan1.vercel.app';
// Panel requests go direct first. Only if that fails (filtered domain,
// timeout, network error) the same request is retried inside the app
// through the fixed SOCKS proxies in PanelProxy, in priority order.
// No VPN tunnel is started for this and no other app is affected.
async function panelFetch(url, options = {}) {
  const { signal, ...rest } = options;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 6000);
  const onCallerAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } catch (error) {
    if (signal?.aborted && !timedOut) throw error;
    if (typeof Native === 'undefined' || typeof Native.panelRequest !== 'function') throw error;
    let parsed;
    try { parsed = new URL(url); } catch (_) { throw error; }
    if (parsed.origin !== API_BASE) throw error;
    const headers = {};
    new Headers(rest.headers || {}).forEach((value, key) => { headers[key] = value; });
    let result;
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
    } catch (_) { throw error; }
    if (!result || result.error || !result.status) throw error;
    return new Response(result.body || '', {
      status: result.status,
      headers: { 'Content-Type': 'application/json' }
    });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onCallerAbort);
  }
}
let account = JSON.parse(localStorage.getItem('mobileAccount') || 'null');
let proxySyncBusy = false;
let availablePlans = [];
let selectedPlanId = null;
let selectedPayment = null;
let paymentPollTimer = null;
let paymentCountdownTimer = null;
let paymentPollGeneration = 0;
let plansLoadBusy = false;
let plansLoadError = '';
let paymentStep = 0;
let selectedPaymentMethod = 'bluepal';
let paymentMethods = [];
let paymentMethodsBusy = false;
let giftCodeValue = '';
let giftCodeOrder = null;
let giftCodeOrderBusy = false;
let paymentCreateBusy = false;
let paymentCreateGeneration = 0;

function formatPlanQuota(bytes) {
  const amount = Number(bytes) || 0;
  if (amount >= 1073741824) return `${(amount / 1073741824).toLocaleString('fa-IR', { maximumFractionDigits: 1 })} گیگابایت`;
  return `${(amount / 1048576).toLocaleString('fa-IR', { maximumFractionDigits: 0 })} مگابایت`;
}
function formatPlanPrice(value) {
  const amount = Number(value) || 0;
  return amount === 0 ? 'رایگان' : `${amount.toLocaleString('fa-IR')} تومان`;
}
function getSelectedPlan() {
  const plan = availablePlans.find(item => String(item.id) === String(selectedPlanId));
  if (plan) return plan;
  const invoicePlan = selectedPayment?.servicePlan;
  return invoicePlan && String(invoicePlan.id) === String(selectedPlanId) ? invoicePlan : null;
}
function hasSelectedInvoice() {
  return Boolean(selectedPayment?.paymentId && String(selectedPayment.servicePlan?.id) === String(selectedPlanId));
}
function renderPlans() {
  const list = $('planList');
  if (!list) return;
  list.replaceChildren();
  if (!availablePlans.length) {
    const message = document.createElement('div'); message.className = 'plans-message';
    message.textContent = plansLoadBusy ? 'در حال دریافت پلن‌ها…' : plansLoadError || 'در حال حاضر پلنی برای خرید موجود نیست.';
    list.appendChild(message);
    updatePaymentActions();
    return;
  }
  if (!getSelectedPlan() && (paymentStep === 0 || selectedPlanId === null)) selectedPlanId = String(availablePlans[0].id);
  availablePlans.forEach(plan => {
    const selected = String(plan.id) === String(selectedPlanId);
    const row = document.createElement('button'); row.type = 'button'; row.className = `plan-row${selected ? ' selected' : ''}`;
    row.disabled = paymentCreateBusy;
    row.setAttribute('aria-pressed', String(selected)); row.onclick = () => { if (paymentCreateBusy) return; selectedPlanId = String(plan.id); renderPlans(); };
    const radio = document.createElement('i'); radio.className = 'plan-select';
    const main = document.createElement('span'); main.className = 'plan-main';
    const name = document.createElement('b'); name.className = 'plan-name'; name.textContent = plan.name;
    const detail = document.createElement('small'); detail.className = 'plan-detail';
    detail.textContent = `${formatPlanQuota(plan.quotaBytes)} · ${Number(plan.durationDays).toLocaleString('fa-IR')} روز · ${Number(plan.simultaneousDevices || 1).toLocaleString('fa-IR')} دستگاه${plan.description ? ` · ${plan.description}` : ''}`;
    main.append(name, detail);
    const price = document.createElement('b'); price.className = 'plan-price'; price.textContent = formatPlanPrice(plan.priceToman);
    row.append(radio, main, price); list.appendChild(row);
  });
  if (paymentStep === 1 && getSelectedPlan()) renderServiceDetails(getSelectedPlan(), hasSelectedInvoice() && ['pending', 'paid'].includes(selectedPayment.status) ? selectedPayment : {});
  updatePaymentActions();
}
async function loadPlans(force = false) {
  if (!account?.token || plansLoadBusy) return;
  const token = account.token;
  plansLoadBusy = true;
  plansLoadError = '';
  if (force || !availablePlans.length) renderPlans();
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=plans`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    const result = await response.json();
    if (account?.token !== token) return;
    if (response.status === 401) { clearAccount(); return; }
    if (!response.ok) throw new Error(result.message || 'دریافت پلن‌ها انجام نشد');
    availablePlans = Array.isArray(result) ? result : [];
  } catch (error) {
    if (account?.token === token) plansLoadError = error.message || 'ارتباط با سایت برقرار نشد.';
  } finally { plansLoadBusy = false; renderPlans(); }
}
function openPayment() {
  if (isMuseSubscription(subscription)) return;
  if (!account?.token) { openProfile(); toast('برای خرید وارد حساب کاربری شوید'); return; }
  setPaymentVisible(true);
  resetPaymentMethodState();
  showPaymentTab(0);
  void loadPlans(true);
}
function setPaymentVisible(visible) {
  const overlay = $('paymentOverlay');
  const wasVisible = overlay.classList.contains('show');
  const theme = document.querySelector('meta[name="theme-color"]');
  if (visible && !wasVisible) {
    overlay.returnFocus = document.activeElement;
    overlay.previousThemeColor = theme?.content;
  }
  overlay.classList.toggle('show', visible);
  document.body.classList.toggle('payment-is-open', visible);
  updateAllSubscriptionCarousels();
  if (visible) {
    if (theme) theme.content = '#ffffff';
    requestAnimationFrame(() => { if (overlay.classList.contains('show')) $(`paymentTab${paymentStep}`).focus({ preventScroll: true }); });
  } else if (wasVisible) {
    if (theme && overlay.previousThemeColor) theme.content = overlay.previousThemeColor;
    if (overlay.returnFocus?.isConnected) overlay.returnFocus.focus({ preventScroll: true });
    overlay.returnFocus = null;
  }
}
$('paymentOverlay').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !document.fullscreenElement) { event.preventDefault(); closePayment(); return; }
  if (event.key !== 'Tab') return;
  const controls = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])')).filter(element => element.getClientRects().length);
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});
function resetPaymentMethodState() {
  pauseBluGuideVideo();
  selectedPaymentMethod = null;
  paymentMethods = [];
  paymentMethodsBusy = false;
  giftCodeValue = '';
  giftCodeOrder = null;
  giftCodeOrderBusy = false;
}
let bluVideoPlayTimer = null;
function pauseBluGuideVideo() {
  if (bluVideoPlayTimer) { clearTimeout(bluVideoPlayTimer); bluVideoPlayTimer = null; }
  const video = $('paymentGiftVideoEl');
  if (video && !video.paused) video.pause();
}
function playBluGuideVideo() {
  const video = $('paymentGiftVideoEl');
  if (!video || selectedPaymentMethod !== 'blu' || !video.paused) return;
  // Hide the play icon and control bar while the poster shows, so the image is clear.
  video.removeAttribute('controls');
  if (bluVideoPlayTimer) clearTimeout(bluVideoPlayTimer);
  bluVideoPlayTimer = setTimeout(() => {
    bluVideoPlayTimer = null;
    const current = $('paymentGiftVideoEl');
    if (!current || selectedPaymentMethod !== 'blu' || $('paymentGiftVideo').hidden) return;
    current.setAttribute('controls', '');
    const play = current.play();
    if (play && play.catch) play.catch(() => {});
  }, 10000);
}
const bluGuideVideo = $('paymentGiftVideoEl');
if (bluGuideVideo) {
  bluGuideVideo.addEventListener('pause', () => {
    if (bluVideoPlayTimer) { clearTimeout(bluVideoPlayTimer); bluVideoPlayTimer = null; }
  });
  bluGuideVideo.addEventListener('click', event => {
    if (document.fullscreenElement) { event.preventDefault(); void document.exitFullscreen(); return; }
    if (bluGuideVideo.paused || !bluGuideVideo.requestFullscreen) return;
    event.preventDefault();
    bluGuideVideo.requestFullscreen().catch(() => {});
  });
  document.addEventListener('fullscreenchange', () => {
    if (!window.screen || !screen.orientation) return;
    try {
      if (document.fullscreenElement) {
        const lock = screen.orientation.lock('landscape');
        if (lock && lock.catch) lock.catch(() => {});
      } else if (screen.orientation.unlock) screen.orientation.unlock();
    } catch (_) {}
  });
}
async function loadPaymentMethods() {
  if (!account?.token || paymentMethodsBusy || paymentMethods.length) return;
  paymentMethodsBusy = true;
  renderPaymentMethods();
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=payment-methods`, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store' });
    const result = await response.json();
    if (response.status === 401) { clearAccount(); return; }
    if (!response.ok) throw new Error(result.message || 'دریافت روش‌های پرداخت انجام نشد');
    paymentMethods = Array.isArray(result.methods) ? result.methods.filter(method => method.enabled && method.hasCode) : [];
  } catch (error) {
    paymentMethods = [];
    toast(error.message || 'دریافت روش‌های پرداخت انجام نشد');
  } finally { paymentMethodsBusy = false; renderPaymentMethods(); updatePaymentActions(); }
}
function renderPaymentMethods() {
  const list = $('paymentMethodList');
  if (!list) return;
  list.replaceChildren();
  if (paymentMethodsBusy) {
    const message = document.createElement('div');
    message.className = 'plans-message';
    message.textContent = 'در حال دریافت روش‌های پرداخت…';
    list.appendChild(message);
  } else if (!paymentMethods.length) {
    const message = document.createElement('div');
    message.className = 'plans-message';
    message.textContent = 'روش پرداختی در دسترس نیست.';
    list.appendChild(message);
  } else paymentMethods.forEach(method => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `payment-method-option${selectedPaymentMethod === method.id ? ' selected' : ''}`;
    button.setAttribute('aria-pressed', String(selectedPaymentMethod === method.id));
    const radio = document.createElement('span');
    radio.className = 'plan-select';
    const main = document.createElement('span');
    main.className = 'payment-method-main';
    const name = document.createElement('b');
    name.textContent = method.id === 'bluepal' ? 'پرداخت کارت به کارت' : method.label;
    main.append(name);
    button.append(radio, main);
    button.onclick = () => selectPaymentMethod(method.id);
    list.appendChild(button);
  });
  const codeBox = $('paymentGiftCode');
  if (codeBox) codeBox.hidden = giftCodeOrder !== null || selectedPaymentMethod === 'bluepal' || !giftCodeValue;
  const videoBox = $('paymentGiftVideo');
  if (videoBox) {
    videoBox.hidden = selectedPaymentMethod !== 'blu';
    if (videoBox.hidden) pauseBluGuideVideo();
  }
}
async function selectPaymentMethod(id) {
  if (giftCodeOrder || !paymentMethods.some(method => method.id === id)) return;
  selectedPaymentMethod = id;
  giftCodeValue = '';
  renderPaymentMethods();
  updatePaymentActions();
  if (id === 'blu') playBluGuideVideo();
  if (id === 'bluepal') return;
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=gift-code&method=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store' });
    const result = await response.json();
    if (response.status === 401) { clearAccount(); return; }
    if (!response.ok) throw new Error(result.message || 'دریافت کد معرفی انجام نشد');
    giftCodeValue = String(result.code || '');
    $('paymentGiftCodeLabel').textContent = id === 'blu' ? 'کد معرفی بلو بانک' : 'کد معرفی میلی';
    $('paymentGiftCodeValue').textContent = giftCodeValue;
    $('paymentGiftCodeValue').dataset.copy = giftCodeValue;
  } catch (error) {
    giftCodeValue = '';
    toast(error.message || 'دریافت کد معرفی انجام نشد');
  }
  renderPaymentMethods();
  updatePaymentActions();
}
async function confirmGiftCodeOrder() {
  if (!account?.token || giftCodeOrderBusy || giftCodeOrder) return;
  const plan = getSelectedPlan();
  if (!plan) return toast('ابتدا یک پلن را انتخاب کنید');
  if (selectedPaymentMethod === 'bluepal' || !giftCodeValue) return;
  giftCodeOrderBusy = true;
  updatePaymentActions();
  renderPaymentMethods();
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=gift-code-order`, { method: 'POST', headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ planId: plan.id, method: selectedPaymentMethod }) });
    const result = await response.json();
    if (response.status === 401) { clearAccount(); return; }
    if (!response.ok) throw new Error(result.message || 'ثبت سفارش انجام نشد');
    giftCodeOrder = result;
    toast('سفارش شما ثبت شد؛ در انتظار تایید ادمین است');
  } catch (error) {
    toast(error.message || 'ثبت سفارش انجام نشد');
  } finally {
    giftCodeOrderBusy = false;
    renderPaymentMethods();
    updatePaymentActions();
    if (giftCodeOrder) showPaymentTab(4);
  }
}
function finishGiftOrderToHome() {
  setPaymentVisible(false);
  resetPaymentMethodState();
  openHome();
}
function updatePaymentActions() {
  const plan = getSelectedPlan();
  const invoice = hasSelectedInvoice();
  const pending = invoice && selectedPayment.status === 'pending';
  const paid = invoice && selectedPayment.status === 'paid';
  const retry = invoice && ['failed', 'expired'].includes(selectedPayment.status);
  const isCodeMethod = selectedPaymentMethod !== 'bluepal';
  const bluepalInvoice = invoice && (pending || paid);
  const showInvoiceTab = selectedPaymentMethod === 'bluepal' || bluepalInvoice;
  const showResultTab = selectedPaymentMethod === 'bluepal' || bluepalInvoice || giftCodeOrder !== null;
  const visibleTabs = 3 + (showInvoiceTab ? 1 : 0) + (showResultTab ? 1 : 0);
  const tabsEl = $('paymentTabs');
  if (tabsEl) tabsEl.dataset.tabs = String(visibleTabs);
  for (let i = 0; i < 5; i++) {
    const tab = $(`paymentTab${i}`);
    tab.hidden = (i === 3 && !showInvoiceTab) || (i === 4 && !showResultTab);
    tab.disabled = paymentCreateBusy || giftCodeOrderBusy || (i === 1 ? !plan : i === 2 ? !plan : i === 3 ? !showInvoiceTab || !invoice : i === 4 ? !showResultTab || (!giftCodeOrder && !invoice) : false);
    tab.setAttribute('aria-selected', String(i === paymentStep));
    if (i === paymentStep) tab.setAttribute('aria-current', 'step');
    else tab.removeAttribute('aria-current');
    tab.classList.toggle('complete', i < paymentStep);
    const marker = $(`paymentStep${i}`);
    const complete = i < paymentStep || (i === 4 && paid);
    marker.classList.toggle('active', i === paymentStep);
    marker.classList.toggle('complete', complete);
    marker.classList.toggle('success', i === 4 && paid);
    marker.textContent = complete ? '✓' : (i + 1).toLocaleString('fa-IR');
  }
  $('paymentProgress').style.setProperty('--payment-progress', String(paymentStep / 4));
  $('paymentStepCaption').textContent = `مرحله ${(paymentStep + 1).toLocaleString('fa-IR')} از ۵`;
  const reviewedInvoice = invoice && paymentStep > 0 && (paymentStep > 2 || pending || paid);
  $('paymentFooterLabel').textContent = paymentStep > 2 && invoice ? 'فاکتور اشتراک' : 'پلن انتخاب‌شده';
  $('paymentFooterPlan').textContent = (reviewedInvoice && selectedPayment.planName) || plan?.name || 'انتخاب پلن';
  $('paymentFooterAmount').textContent = paymentStep > 2 && invoice
    ? `${Number(selectedPayment.amountRial || Number(selectedPayment.amountToman || 0) * 10).toLocaleString('fa-IR')} ریال`
    : plan ? formatPlanPrice(reviewedInvoice ? selectedPayment.amountToman : plan.priceToman) : '—';
  const pendingBox = $('paymentGiftPending');
  const resultBlock = $('paymentResultBlock');
  if (pendingBox) pendingBox.hidden = giftCodeOrder === null;
  if (resultBlock) resultBlock.hidden = giftCodeOrder !== null;
  $('paymentBackButton').textContent = paymentStep === 4 && giftCodeOrder ? 'بازگشت به نحوه پرداخت' : ['لغو و بستن', 'بازگشت به پلن‌ها', 'بازگشت به سرویس', 'بازگشت به نحوه پرداخت', 'مشاهده فاکتور'][paymentStep];
  $('paymentBackButton').disabled = paymentCreateBusy;
  const next = $('paymentNextButton');
  next.textContent = paymentCreateBusy ? 'در حال صدور فاکتور…' : giftCodeOrderBusy ? 'در حال ثبت سفارش…'
    : paymentStep === 0 ? 'ادامه به مشخصات سرویس'
    : paymentStep === 1 ? pending ? 'ادامه به فاکتور' : paid ? 'مشاهده تایید پرداخت' : Number(plan?.priceToman) === 0 ? 'فعال‌سازی پلن رایگان' : 'ادامه به نحوه پرداخت'
    : paymentStep === 2 ? giftCodeOrder ? 'بازگشت به خانه' : !selectedPaymentMethod ? 'انتخاب روش پرداخت' : isCodeMethod ? 'تایید سفارش' : 'صدور فاکتور و ادامه'
    : paymentStep === 3 ? 'مشاهده وضعیت' : giftCodeOrder ? 'بازگشت به خانه' : paid ? 'بازگشت به خانه' : retry ? 'خرید دوباره' : 'در انتظار تایید';
  next.disabled = paymentCreateBusy || giftCodeOrderBusy || (paymentStep === 0 ? plansLoadBusy || !plan : paymentStep === 1 ? !plan : paymentStep === 2 ? giftCodeOrder ? false : paymentMethodsBusy || !selectedPaymentMethod || (isCodeMethod && !giftCodeValue) : paymentStep === 4 ? !giftCodeOrder && !paid && !retry : !invoice);
  next.classList.toggle('success-action', paymentStep === 4 && paid);
}
function showPaymentTab(index) {
  if (!account?.token || paymentCreateBusy || !Number.isInteger(index) || index < 0 || index > 4) return;
  if (index > 0 && !getSelectedPlan()) return toast('ابتدا یک پلن را انتخاب کنید');
  if (index === 3 && (selectedPaymentMethod !== 'bluepal' && !(hasSelectedInvoice() && ['pending', 'paid'].includes(selectedPayment.status)))) return;
  if (index === 4 && !giftCodeOrder && (selectedPaymentMethod !== 'bluepal' || !hasSelectedInvoice())) return;
  paymentStep = index;
  $('paymentContent').scrollTop = 0;
  for (let i = 0; i < 5; i++) {
    $(`paymentTab${i}`).classList.toggle('active', i === index);
    $(`paymentPane${i}`).classList.toggle('active', i === index);
  }
  if (index === 0) renderPlans();
  if (index === 1) renderServiceDetails(getSelectedPlan(), hasSelectedInvoice() && ['pending', 'paid'].includes(selectedPayment.status) ? selectedPayment : {});
  if (index === 2) { void loadPaymentMethods(); renderPaymentMethods(); }
  updatePaymentActions();
  if (index === 4) void checkPaymentStatus();
}
function paymentBack() {
  if (paymentCreateBusy) return;
  if (paymentStep === 0) closePayment();
  else if (paymentStep === 4 && giftCodeOrder) showPaymentTab(2);
  else showPaymentTab(paymentStep - 1);
}
async function paymentNext() {
  if ($('paymentNextButton').disabled) return;
  if (paymentStep === 0) showPaymentTab(1);
  else if (paymentStep === 1) {
    if (hasSelectedInvoice() && selectedPayment.status === 'pending') showPaymentTab(3);
    else if (hasSelectedInvoice() && selectedPayment.status === 'paid') showPaymentTab(4);
    else if (Number(getSelectedPlan()?.priceToman) === 0) await buySelectedPlan();
    else showPaymentTab(2);
  } else if (paymentStep === 2) {
    if (giftCodeOrder) finishGiftOrderToHome();
    else if (hasSelectedInvoice() && selectedPayment.status === 'pending') showPaymentTab(3);
    else if (hasSelectedInvoice() && selectedPayment.status === 'paid') showPaymentTab(4);
    else if (selectedPaymentMethod !== 'bluepal') await confirmGiftCodeOrder();
    else await buySelectedPlan();
  } else if (paymentStep === 3) showPaymentTab(4);
  else if (giftCodeOrder) finishGiftOrderToHome();
  else if (hasSelectedInvoice() && selectedPayment.status === 'paid') finishPaymentToHome();
  else if (hasSelectedInvoice() && ['failed', 'expired'].includes(selectedPayment.status)) {
    selectedPayment = null;
    openPayment();
  }
}
function copyPaymentValue(id, button) {
  const value = $(id).dataset.copy || $(id).textContent.trim();
  if (!value || value === '—' || value.includes('ارائه نشده')) return toast('مقداری برای کپی وجود ندارد');
  const done = () => { const old = button.textContent; button.textContent = 'کپی شد'; setTimeout(() => { button.textContent = old; }, 1300); };
  if (navigator.clipboard) navigator.clipboard.writeText(value).then(done).catch(() => legacyCopy(value));
  else legacyCopy(value);
  function legacyCopy(text) { const input = document.createElement('textarea'); input.value = text; document.body.appendChild(input); input.select(); document.execCommand('copy'); input.remove(); done(); }
}
function showPaymentResult(status, payment = {}) {
  const paid = status === 'paid';
  const failed = status === 'failed' || status === 'expired';
  $('paymentResultIcon').classList.toggle('failed', failed);
  $('paymentResultIcon').classList.toggle('success', paid);
  $('paymentResultIcon').textContent = paid ? '✓' : failed ? '!' : '…';
  $('paymentResultTitle').textContent = paid ? 'پرداخت با موفقیت تایید شد' : failed ? (status === 'expired' ? 'مهلت فاکتور پایان یافت' : 'تراکنش تایید نشد') : 'در انتظار تایید تراکنش';
  $('paymentResultMessage').textContent = paid ? 'اشتراک شما فعال شد و آماده استفاده است.' : failed ? 'برای خرید دوباره، فاکتور جدید صادر کنید.' : 'در حال بررسی و تأیید پرداخت شما هستیم.';
  $('paymentReference').textContent = paid ? `کد پیگیری: ${payment.reference || payment.trackId || '—'}` : '';
  if (paid) showPaymentTab(4);
}
function finishPaymentToHome() {
  resetPaymentMethodState();
  stopPaymentPolling();
  if (paymentCountdownTimer) clearInterval(paymentCountdownTimer);
  paymentCountdownTimer = null;
  setPaymentVisible(false);
  localStorage.removeItem('pendingSubscriptionPayment');
  selectedPayment = null;
  openHome();
}
function renderServiceDetails(plan = {}, payment = {}) {
  $('paymentPlanName').textContent = payment.planName || plan.name || 'اشتراک';
  $('paymentAmount').textContent = formatPlanPrice(payment.amountToman ?? plan.priceToman);
  $('paymentQuota').textContent = formatPlanQuota(payment.quotaBytes ?? plan.quotaBytes);
  $('paymentDuration').textContent = `${Number(payment.durationDays ?? plan.durationDays ?? 0).toLocaleString('fa-IR')} روز`;
  $('paymentDevices').textContent = `${Number(plan.simultaneousDevices || 1).toLocaleString('fa-IR')} دستگاه`;
  $('paymentDescription').textContent = plan.description || 'سرویس پس از تایید موفق تراکنش به صورت خودکار فعال می‌شود.';
  const featureBox = $('paymentFeatures');
  let features = Array.isArray(plan.features) ? plan.features : [];
  if (typeof plan.features === 'string') { try { features = JSON.parse(plan.features); } catch (_) { features = []; } }
  featureBox.replaceChildren();
  if (features.length) {
    const title = document.createElement('b'); title.className = 'payment-features-title'; title.textContent = 'ویژگی‌های پلن';
    const list = document.createElement('ul');
    features.forEach(feature => { const item = document.createElement('li'); item.textContent = String(feature); list.appendChild(item); });
    featureBox.append(title, list); featureBox.hidden = false;
  } else featureBox.hidden = true;
}
function renderPaymentDetails(payment, plan = {}) {
  renderServiceDetails(plan, payment);
  const rial = Number(payment.amountRial || Number(payment.amountToman || 0) * 10);
  const card = payment.cardNumber || '';
  $('paymentAmountRial').textContent = rial.toLocaleString('fa-IR');
  $('paymentAmountRial').dataset.copy = String(rial);
  $('paymentCard').textContent = card ? card.replace(/(.{4})/g, '$1 ').trim() : 'در فاکتور ارائه نشده';
  $('paymentCard').dataset.copy = card;
  $('paymentHolder').textContent = payment.accountHolder || '—';
  $('paymentTrack').textContent = payment.trackId || '—';
  $('paymentTrack').dataset.copy = payment.trackId || '';
  if (paymentCountdownTimer) clearInterval(paymentCountdownTimer);
  const deadline = payment.expiresAt ? Date.parse(payment.expiresAt) : Date.now() + 10 * 60 * 1000;
  const updateCountdown = () => {
    const seconds = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
    $('paymentCountdown').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    $('paymentCountdown').classList.toggle('countdown-expired', seconds === 0);
    if (seconds === 0 && selectedPayment?.status === 'pending') $('paymentStatus').textContent = 'مهلت پرداخت تمام شد؛ وضعیت نهایی از سرور بررسی می‌شود.';
  };
  updateCountdown();
  paymentCountdownTimer = setInterval(updateCountdown, 1000);
}
function closePayment() {
  pauseBluGuideVideo();
  if (document.fullscreenElement) void document.exitFullscreen();
  setPaymentVisible(false);
  stopPaymentPolling();
  if (paymentCountdownTimer) clearInterval(paymentCountdownTimer);
  paymentCountdownTimer = null;
}
function stopPaymentPolling() {
  paymentPollGeneration++;
  if (paymentPollTimer) clearInterval(paymentPollTimer);
  paymentPollTimer = null;
}
function startPaymentPolling() {
  stopPaymentPolling();
  void checkPaymentStatus();
  paymentPollTimer = setInterval(checkPaymentStatus, 5000);
}
async function checkPaymentStatus() {
  if (!account?.token || !selectedPayment?.paymentId || ['paid', 'failed', 'expired'].includes(selectedPayment.status)) return;
  const requestGeneration = paymentPollGeneration;
  const requestPaymentId = selectedPayment.paymentId;
  try {
    const url = `${API_BASE}/api/mobile?action=payment-status&paymentId=${encodeURIComponent(requestPaymentId)}`;
    const response = await panelFetch(url, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store' });
    const result = await response.json();
    if (requestGeneration !== paymentPollGeneration || selectedPayment?.paymentId !== requestPaymentId) return;
    if (!response.ok) throw new Error(result.message || 'بررسی فاکتور انجام نشد');
    selectedPayment = { ...selectedPayment, ...result };
    localStorage.setItem('pendingSubscriptionPayment', JSON.stringify(selectedPayment));
    if (result.status === 'paid') {
      selectedPayment.status = 'paid';
      selectedPlanId = String(selectedPayment.servicePlan?.id ?? selectedPlanId);
      showPaymentTab(4);
      stopPaymentPolling();
      $('paymentStatus').textContent = 'پرداخت تایید شد و اشتراک فعال شد.';
      $('paymentStatus').classList.add('success');
      showPaymentResult('paid', result);
      localStorage.removeItem('pendingSubscriptionPayment');
      await refreshSubscription();
      await syncServerProxy();
      toast('پرداخت تایید شد؛ بازگشت به خانه تا چند لحظه دیگر');
      setTimeout(() => { if (selectedPayment?.paymentId === requestPaymentId && selectedPayment.status === 'paid' && $('paymentOverlay').classList.contains('show')) finishPaymentToHome(); }, 3000);
    } else if (result.status === 'expired' || result.status === 'failed') {
      stopPaymentPolling();
      localStorage.removeItem('pendingSubscriptionPayment');
      $('paymentStatus').textContent = result.status === 'expired' ? 'مهلت فاکتور به پایان رسیده است؛ پلن را دوباره انتخاب و فاکتور تازه صادر کنید.' : 'پرداخت ناموفق یا لغو شده است؛ می‌توانید دوباره تلاش کنید.';
      $('paymentStatus').classList.remove('success');
      showPaymentResult(result.status, result);
      selectedPayment = { ...selectedPayment, status: result.status };
      if (hasSelectedInvoice()) showPaymentTab(3);
    } else {
      showPaymentResult('pending', result);
    }
  } catch (error) {
    if (requestGeneration !== paymentPollGeneration || selectedPayment?.paymentId !== requestPaymentId) return;
    $('paymentStatus').textContent = `${error.message || 'ارتباط با بلوپال برقرار نشد'}؛ بررسی دوباره ادامه دارد.`;
  }
}
async function buySelectedPlan() {
  if (!account?.token) { toast('برای خرید وارد حساب کاربری شوید'); return; }
  if (paymentCreateBusy) return;
  const plan = getSelectedPlan();
  if (!plan) return toast('ابتدا یک پلن را انتخاب کنید');
  const token = account.token;
  const generation = ++paymentCreateGeneration;
  const isCurrent = () => account?.token === token && generation === paymentCreateGeneration;
  // A request for a new invoice supersedes this screen's polling. Old invoices
  // remain valid on the server, but their late responses must not overwrite the new one.
  stopPaymentPolling();
  if (paymentCountdownTimer) clearInterval(paymentCountdownTimer);
  paymentCountdownTimer = null;
  paymentCreateBusy = true;
  renderPlans();
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=payment-create`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ planId: plan.id }) });
    const result = await response.json();
    if (!isCurrent()) return;
    if (response.status === 401) { clearAccount(); return; }
    if (!response.ok) throw new Error(result.message || 'صدور فاکتور ناموفق بود');
    if (result.free) {
      await refreshSubscription();
      if (!isCurrent()) return;
      finishPaymentToHome();
      toast('پلن رایگان فعال شد');
      return;
    }
    if (!result.paymentId) throw new Error('شناسه فاکتور از سرور دریافت نشد');
    selectedPayment = { ...result, status: result.status || 'pending', servicePlan: plan };
    localStorage.setItem('pendingSubscriptionPayment', JSON.stringify(selectedPayment));
    renderPaymentDetails(selectedPayment, plan);
    $('paymentStatus').textContent = '';
    $('paymentStatus').classList.remove('success');
    showPaymentResult('pending', result);
    paymentCreateBusy = false;
    showPaymentTab(3);
    startPaymentPolling();
  } catch (error) {
    if (!isCurrent()) return;
    toast(error.message || 'صدور فاکتور ناموفق بود');
    if (selectedPayment?.status === 'pending') startPaymentPolling();
  } finally { if (isCurrent()) { paymentCreateBusy = false; renderPlans(); } }
}
function showAccount(user) {
  if (!account?.token && user.token) {
    cancelConnectionCheck();
    poll();
    if (live || connectionPhase === 'connecting' || Native.isConnectionStarting?.()) Native.disconnect();
    $('guestConnectInput').value = '';
  }
  account = { ...account, ...user };
  updateAccountAccess();
  localStorage.setItem('mobileAccount', JSON.stringify(account));
  Native.setPresenceToken(account.token || '');
  $('authForm').hidden = true;
  $('authAccount').hidden = false;
  $('authNote').hidden = true;
  document.querySelector('.auth-tabs').hidden = true;
  // The profile shows the INSTALLED version (this build's own panel
  // version), never the server's latest: a new release must not change
  // this field before the user installs it.
  if (typeof renderTelegramLink === 'function') renderTelegramLink();
  if (typeof loadTelegramLink === 'function') loadTelegramLink();
  loadDevices();
  loadPlans();
  if (!selectedPayment) {
    try {
      const pending = JSON.parse(localStorage.getItem('pendingSubscriptionPayment') || 'null');
      if (pending?.paymentId && pending.status !== 'paid') {
        selectedPayment = pending;
        selectedPlanId = String(pending.servicePlan?.id ?? pending.planId ?? selectedPlanId);
        renderPaymentDetails(pending, pending.servicePlan || {});
        $('paymentStatus').textContent = 'در حال بررسی فاکتور قبلی از سرور…';
        showPaymentResult('pending', pending);
        setPaymentVisible(true);
        showPaymentTab(3);
        startPaymentPolling();
      }
    } catch (_) {}
  }
}
function referralCodeValue() { const el = $('profileReferralCode'); const value = (account?.referralCode || el?.textContent || '').trim(); return /^[A-Z]{4}$/.test(value) ? value : ''; }
function copyReferralCode(button) { const value = referralCodeValue(); if (!value) return toast('کد معرفی هنوز آماده نیست'); const done = () => { if (button) { const old = button.textContent; button.textContent = 'کپی شد'; setTimeout(() => { button.textContent = old; }, 1300); } }; if (navigator.clipboard) navigator.clipboard.writeText(value).then(done).catch(() => legacyCopyText(value, done)); else legacyCopyText(value, done); }
function legacyCopyText(text, done) { const input = document.createElement('textarea'); input.value = text; document.body.appendChild(input); input.select(); document.execCommand('copy'); input.remove(); if (done) done(); }
async function shareReferralCode() { const value = referralCodeValue(); if (!value) return toast('کد معرفی هنوز آماده نیست'); const text = 'آریا کانکت رو دانلود کن و با کد معرفی من ثبت‌نام کن:\nکد معرفی: ' + value + '\nدانلود: https://panel-filtershekan1.vercel.app/api/telegram/Ariya-connect.apk'; if (navigator.share) { try { await navigator.share({ text }); } catch (_) {} } else if (navigator.clipboard) { await navigator.clipboard.writeText(text).catch(() => legacyCopyText(text)); toast('متن اشتراک‌گذاری کپی شد'); } else { legacyCopyText(text); toast('متن اشتراک‌گذاری کپی شد'); } }
function formatGiftBytes(bytes) { const mb = Number(bytes || 0) / 1048576; return mb >= 1024 ? `${(mb / 1024).toLocaleString('fa-IR', { maximumFractionDigits: 2 })} گیگابایت` : `${mb.toLocaleString('fa-IR', { maximumFractionDigits: 0 })} مگابایت`; }
function closeReferralHistory() { $('referralHistoryModal').hidden = true; }
async function openReferralHistory() {
  const modal = $('referralHistoryModal'), body = $('referralHistoryBody');
  modal.hidden = false;
  body.innerHTML = '<small>در حال دریافت…</small>';
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=referral-history`, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store' });
    const rows = await response.json();
    if (!response.ok) throw new Error(rows.message || 'دریافت سابقه انجام نشد');
    if (!rows.length) { body.innerHTML = '<small>هنوز کسی با کد معرفی شما ثبت‌نام نکرده است.</small>'; return; }
    let total = 0;
    body.innerHTML = rows.map(row => { const gift = Number(row.signupGiftBytes || 0) + Number(row.purchaseGiftBytes || 0); total += gift; return `<div class="referral-history-row"><div class="referral-history-info"><b>${row.name || row.username}</b><small>${row.username} · ${prettyDate(row.createdAt)}${row.purchaseCount ? ` · ${Number(row.purchaseCount).toLocaleString('fa-IR')} خرید` : ''}</small></div><span class="referral-history-gift">+${formatGiftBytes(gift)}</span></div>`; }).join('') + `<div class="referral-history-total">مجموع هدیه‌ها: ${formatGiftBytes(total)}</div>`;
  } catch (error) { body.innerHTML = `<small>${error.message || 'سابقه در دسترس نیست.'}</small>`; }
}
async function loadDevices() {
  const list = $('deviceSessionList');
  if (!list) return;
  if (!account?.token) { list.innerHTML = '<small>برای دیدن دستگاه‌ها وارد شوید.</small>'; return; }
  const referralEl = $('profileReferralCode'); if (referralEl && account.referralCode) referralEl.textContent = account.referralCode;
  list.innerHTML = '<small>در حال دریافت دستگاه‌ها…</small>';
  try {
    panelFetch(`${API_BASE}/api/mobile?action=me`, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(me => { if (me?.referralCode) { account.referralCode = me.referralCode; localStorage.setItem('mobileAccount', JSON.stringify(account)); const el = $('profileReferralCode'); if (el) el.textContent = me.referralCode; } }).catch(() => {});
    const response = await panelFetch(`${API_BASE}/api/mobile?action=devices`, { headers: { Authorization: `Bearer ${account.token}` }, cache: 'no-store' });
    const devices = await response.json();
    if (!response.ok) throw new Error(devices.message || 'دریافت دستگاه‌ها ناموفق بود');
    if (!devices.length) { list.innerHTML = '<small>نشست فعالی پیدا نشد.</small>'; return; }
    list.innerHTML = devices.map(device => `<article class="device-session-row"><div class="device-session-info"><b>${device.current ? 'این دستگاه' : 'دستگاه دیگر'}${device.connected ? ' · متصل' : ''}</b><small>${device.sessionCount > 1 ? `${Number(device.sessionCount).toLocaleString('fa-IR')} نشست` : 'نشست فعال'} · آخرین ورود ${prettyDate(device.lastLoginAt)}</small></div><button type="button" class="device-revoke-button" onclick="logoutDevice('${device.deviceId}')">خروج</button></article>`).join('');
  } catch (error) { list.textContent = error.message || 'فهرست دستگاه‌ها در دسترس نیست.'; }
}
async function logoutDevice(deviceId) {
  if (!account?.token) return;
  const button = [...document.querySelectorAll('.device-revoke-button')].find(item => item.getAttribute('onclick') === `logoutDevice('${deviceId}')`);
  if (button) { button.disabled = true; button.textContent = '…'; }
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=device-logout`, { method: 'POST', headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'خروج دستگاه انجام نشد');
    if (result.revokedCurrent) { clearAccount(); setAuthMode('login'); toast('نشست این دستگاه باطل شد؛ اکنون در گوشی دیگر وارد شوید'); return; }
    toast('نشست دستگاه انتخاب‌شده باطل شد');
    await loadDevices();
  } catch (error) { toast(error.message || 'خروج دستگاه انجام نشد'); await loadDevices(); }
}
async function readConnectionResponse(response) {
  try { return await response.json(); }
  catch (_) { throw new Error('پاسخ سرور برای اتصال معتبر نیست؛ دوباره تلاش کنید'); }
}
async function fetchServerProxy(token, signal) {
  const response = await panelFetch(`${API_BASE}/api/mobile?action=proxy`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal });
  const value = await readConnectionResponse(response);
  if (!response.ok) {
    const error = new Error(value.message || (response.status === 404 ? 'هیچ ساکس فعالی در پنل وجود ندارد' : 'دریافت ساکس فعال از سرور ناموفق بود'));
    error.status = response.status;
    error.result = value;
    throw error;
  }
  return parseServerProxy(value);
}
function parseServerProxy(value) {
  if (!value || typeof value !== 'object') throw new Error('مشخصات ساکس دریافتی از سرور معتبر نیست');
  const port = Number(value.port);
  if (typeof value.host !== 'string' || !value.host.trim() || /\s/.test(value.host) || !Number.isInteger(port) || port < 1 || port > 65535 ||
      (value.username !== undefined && typeof value.username !== 'string') || (value.password !== undefined && typeof value.password !== 'string')) {
    throw new Error('مشخصات ساکس دریافتی از سرور معتبر نیست');
  }
  return { id: 'server', proxyId: value.proxyId, name: value.name || 'پروکسی سرور', host: value.host, port,
    type: 'socks5', user: value.username || '', password: value.password || '', managed: true };
}
function applyServerProxy(next) {
  profile = next;
  type = 'socks5';
  localStorage.setItem('profile', JSON.stringify(profile));
  renderProfile();
}
async function syncServerProxy() {
  if (!account?.token || proxySyncBusy || live || connectCheckBusy || connectionPhase === 'connecting') return;
  const token = account.token, generation = proxySelectionGeneration;
  proxySyncBusy = true;
  try {
    const selected = await fetchServerProxy(token);
    if (account?.token !== token || generation !== proxySelectionGeneration || live || connectCheckBusy || connectionPhase === 'connecting') return;
    saveConnectionCache(selected, subscription);
    applyServerProxy(selected);
  } catch (error) {
    if (account?.token !== token || generation !== proxySelectionGeneration || live || connectCheckBusy || connectionPhase === 'connecting') return;
    if ([401, 403, 404].includes(error.status)) {
      if (profile.managed) { profile = {}; localStorage.removeItem('profile'); renderProfile(); }
    }
  } finally { proxySyncBusy = false; }
}
function cancelConnectionCheck() {
  clearCachedConnectAttempt();
  connectGeneration++;
  proxySelectionGeneration++;
  connectAbortController?.abort();
  connectAbortController = null;
  connectCheckBusy = false;
}
function clearAccount() {
  const stopPendingConnection = live || connectionPhase === 'connecting';
  cancelConnectionCheck();
  $('connect').disabled = false;
  account = null;
  refreshDisplayedPing();
  updateAccountAccess();
  localStorage.removeItem('mobileAccount');
  supportLastSeenId = 0;
  supportNotifySeeded = false;
  supportNotifySeenId = 0;
  localStorage.removeItem('supportNotifySeenId');
  supportUnread = false;
  localStorage.removeItem('supportUnread');
  renderContactBox();
  appUpdateLatest = null;
  appUpdateUpToDate = false;
  appUpdateDownloaded = false;
  stopAppUpdatePoll();
  renderAppUpdateIcon();
  localStorage.removeItem('supportLastSeenId');
  $('guestConnectInput').value = '';
  if ($('deviceSessionList')) $('deviceSessionList').innerHTML = '<small>برای دیدن دستگاه‌ها وارد شوید.</small>';
  if (profile.managed) { profile = {}; localStorage.removeItem('profile'); renderProfile(); }
  clearConnectionCache();
  Native.setPresenceToken('');
  if (stopPendingConnection) Native.disconnect();
  showSubscription(null);
  paymentCreateGeneration++;
  paymentCreateBusy = false;
  paymentStep = 0;
  availablePlans = []; selectedPlanId = null; selectedPayment = null; resetPaymentMethodState(); stopPaymentPolling();
  if (paymentCountdownTimer) clearInterval(paymentCountdownTimer);
  paymentCountdownTimer = null;
  localStorage.removeItem('pendingSubscriptionPayment');
  setPaymentVisible(false);
  $('authForm').hidden = false;
  $('authAccount').hidden = true;
  $('authNote').hidden = false;
  document.querySelector('.auth-tabs').hidden = false;
}
async function submitAuth(event) {
  event.preventDefault();
  const registering = !$('authConfirmRow').hidden;
  const name = $('authName').value.trim();
  const identity = $('authIdentity').value.trim();
  const password = $('authPassword').value;
  if (registering && password !== $('authConfirm').value) {
    toast('رمز عبور و تکرار آن یکسان نیست');
    return;
  }
  const submit = $('authSubmit');
  submit.disabled = true;
  submit.textContent = 'در حال اتصال…';
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=${registering ? 'register' : 'login'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, identity, password, deviceId: registrationDeviceId(), referralCode: registering ? $('authReferralCode').value.trim().toUpperCase() : '' })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'ارتباط با سرور انجام نشد');
    showAccount(result);
    openHome();
    refreshSubscription();
    $('authForm').reset();
    toast(registering ? (result.trialGranted ? 'حساب ساخته شد؛ اشتراک آزمایشی برای شما فعال شد' : 'حساب ساخته شد؛ هدیهٔ آزمایشی قبلاً برای این دستگاه استفاده شده یا غیرفعال است') : 'ورود انجام شد');
  } catch (error) {
    toast(error.message || 'اتصال به سایت برقرار نشد');
  } finally {
    submit.disabled = false;
    setAuthMode(registering ? 'register' : 'login');
  }
}
function pendingLogoutTokens() {
  try { return JSON.parse(localStorage.getItem('pendingMobileLogouts') || '[]'); }
  catch (_) { return []; }
}
function queueLogoutToken(token) {
  const tokens = pendingLogoutTokens();
  if (!tokens.includes(token)) tokens.push(token);
  localStorage.setItem('pendingMobileLogouts', JSON.stringify(tokens));
}
function forgetLogoutToken(token) {
  const remaining = pendingLogoutTokens().filter(item => item !== token);
  if (remaining.length) localStorage.setItem('pendingMobileLogouts', JSON.stringify(remaining));
  else localStorage.removeItem('pendingMobileLogouts');
}
async function sendLogout(token) {
  const response = await panelFetch(`${API_BASE}/api/mobile?action=logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new Error('نشست هنوز در سرور لغو نشده است');
  forgetLogoutToken(token);
}
async function revokePendingLogouts() {
  for (const token of pendingLogoutTokens()) {
    try { await sendLogout(token); }
    catch (_) { continue; }
  }
}
async function logoutAccount() {
  const token = account?.token;
  if (token) queueLogoutToken(token);
  clearAccount();
  setAuthMode('login');
  if (!token) return toast('از حساب خارج شدی');
  try {
    await sendLogout(token);
    toast('از حساب خارج شدی');
  } catch (_) {
    toast('از دستگاه خارج شدی؛ لغو نشست سرور پس از اتصال اینترنت انجام می‌شود');
  }
}
async function restoreAccount() {
  if (!account?.token) return;
  const token = account.token;
  showAccount(account);
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (account?.token !== token) return;
    if (response.status === 401) return clearAccount();
    if (response.ok) {
      const restored = await response.json();
      if (account?.token !== token) return;
      showAccount(restored);
      await syncServerProxy();
    }
    refreshSubscription();
  } catch (_) {
    // Keep the saved session visible while offline; it will be checked next time.
  }
}
renderProfile();
updateAccountAccess();
refreshInstalledVersionCode();
renderContactBox();
if (account?.token) showView('homeView');
Native.setPresenceToken(account?.token || '');
systemConnectReady = true;
consumeQuickConnect();
openSupportFromNotification();
revokePendingLogouts();
restoreAccount().then(refreshSubscription);
document.addEventListener('visibilitychange', () => { if (document.hidden) { pauseBluGuideVideo(); return; } syncServerProxy(); void checkSupportNotifications(); });
window.addEventListener('focus', () => { syncServerProxy(); void checkSupportNotifications(); });
setInterval(poll, 1200);
setInterval(refreshSubscription, 30000);
setInterval(() => { if (account?.token && $('paymentOverlay').classList.contains('show')) loadPlans(); }, 60000);
setInterval(() => { if (activeView === 'supportView') refreshSupportMessages(); }, 120000);
setInterval(checkSupportNotifications, 60000);
void checkSupportNotifications();
poll();


window.addEventListener('online', revokePendingLogouts);
