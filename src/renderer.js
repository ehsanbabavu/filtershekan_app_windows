// renderer.js — رابط عمودی نسخه ویندوز (همه متن‌ها فارسی، مثل موبایل)
const $ = (id) => document.getElementById(id);
const fa = (n) => Number(n || 0).toLocaleString('fa-IR');
const fmtGB = (bytes) => {
  const gb = Number(bytes || 0) / 1073741824;
  return `${fa(gb.toFixed(2))} گیگ`;
};
const fmtDate = (iso) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleDateString('fa-IR'); } catch { return '—'; }
};
const daysLeft = (iso) => {
  if (!iso) return null;
  const d = Math.ceil((new Date(iso) - Date.now()) / 86400000);
  return d;
};

const state = {
  mode: 'login', // login | register
  user: null,
  usage: null,
  plans: [],
  servers: [],
  connected: false,
  ping: null,
  connectStart: null,
  timerInt: null,
};

function showScreen(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  $('screen-' + name).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.screen === name));
}
function showError(id, msg) {
  const el = $(id);
  if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = msg; el.classList.remove('hidden');
}

// ---------- تایمر اتصال و پینگ ----------
// پینگ نمایشی مثل موبایل: یک عدد تصادفی ۲۲۰ تا ۳۰۰ که فقط یک بار در شروع اتصال تعیین و تا قطع ثابت می‌ماند.
function startTimer() {
  stopTimer();
  state.connectStart = Date.now();
  state.ping = 220 + Math.floor(Math.random() * 81);
  $('stat-ping').textContent = `${fa(state.ping)} ms`;
  state.timerInt = setInterval(() => {
    const s = Math.floor((Date.now() - state.connectStart) / 1000);
    const h = String(Math.floor(s / 3600)).padStart(2, '0');
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const sec = String(s % 60).padStart(2, '0');
    $('home-timer').textContent = `${h}:${m}:${sec}`.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
  }, 1000);
}
function stopTimer() {
  if (state.timerInt) clearInterval(state.timerInt);
  state.timerInt = null;
  $('home-timer').textContent = '۰۰:۰۰:۰۰';
  $('stat-ping').textContent = '—';
}

function renderHome() {
  const u = state.usage;
  const btn = $('btn-power');
  btn.classList.toggle('connected', state.connected);
  $('power-label').textContent = state.connected ? 'متصل' : 'قطع اتصال';
  $('home-status').textContent = state.connected ? 'متصل است' : 'قطع است';
  $('home-status').className = 'status ' + (state.connected ? 'connected' : 'disconnected');
  if (u) {
    $('home-plan').textContent = u.plan || 'بدون اشتراک';
    const d = daysLeft(u.subscriptionExpiresAt);
    $('home-days').textContent = d === null ? '—' : (d > 0 ? `${fa(d)} روز مانده` : 'منقضی شده');
    const used = BigInt(u.subscriptionUsedBytes || 0);
    const quota = BigInt(u.subscriptionQuotaBytes || 0);
    $('vol-text').textContent = quota > 0n ? `${fmtGB(used)} از ${fmtGB(quota)}` : '—';
    $('vol-used').textContent = quota > 0n ? `${fmtGB(used)} از ${fmtGB(quota)}` : '—';
    const pct = quota > 0n ? Math.min(100, Number((used * 100n) / quota)) : 0;
    $('vol-pct').textContent = `٪${fa(pct)}`;
    $('vol-bar').style.width = pct + '%';
    $('vol-warning').classList.toggle('hidden', pct < 80);
  }
}

async function refreshUsage() {
  const r = await window.aria.usage();
  if (r.ok) { state.usage = r.usage; renderHome(); renderProfile(); return true; }
  if (r.message) showError('home-error', r.message);
  return false;
}

function renderProfile() {
  const u = state.usage, me = state.user;
  if (me) { $('pf-name').textContent = me.name || '—'; $('pf-username').textContent = me.username || '—'; }
  if (u) {
    $('pf-plan').textContent = u.plan || 'بدون اشتراک';
    $('pf-expires').textContent = fmtDate(u.subscriptionExpiresAt);
    $('pf-devices').textContent = fa(u.simultaneousDevices || 1);
  }
}

async function refreshPlans() {
  const r = await window.aria.plans();
  const list = $('plans-list');
  if (!r.ok) { showError('plans-error', r.message || 'دریافت پلن‌ها ناموفق بود.'); list.innerHTML = ''; return; }
  showError('plans-error', null);
  state.plans = r.plans || [];
  if (!state.plans.length) { list.innerHTML = '<div class="card muted">پلن فعالی در پنل نیست.</div>'; return; }
  list.innerHTML = '';
  for (const p of state.plans) {
    const card = document.createElement('div');
    card.className = 'card';
    const isMuse = /muse/i.test(p.name || '');
    card.innerHTML = `
      <div class="vol-row"><b>${p.name || 'پلن'}</b><span class="plan-price">${fa(p.priceToman)} تومان</span></div>
      <div class="plan-meta">${p.description || ''}</div>
      <div class="plan-meta">حجم: ${fmtGB(p.quotaBytes)} &nbsp;•&nbsp; مدت: ${fa(p.durationDays)} روز &nbsp;•&nbsp; دستگاه: ${fa(p.simultaneousDevices || 1)}</div>
      ${isMuse ? '<div class="plan-meta">پلن Muse — سه‌ماهه (۹۰ روزه)</div>' : ''}
      <button class="btn primary full" data-plan="${p.id}">خرید این پلن</button>`;
    card.querySelector('button').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true; btn.textContent = 'در حال ساخت پرداخت…';
      const pr = await window.aria.paymentCreate(Number(p.id));
      btn.disabled = false; btn.textContent = 'خرید این پلن';
      if (!pr.ok) { showError('plans-error', pr.message || 'ساخت پرداخت ناموفق بود.'); return; }
      const url = pr.payment?.paymentUrl;
      if (url) window.aria.openExternal(url);
      else showError('plans-error', 'لینک پرداخت از پنل برنگشت.');
    });
    list.appendChild(card);
  }
}

async function refreshDevices() {
  const r = await window.aria.devices();
  const list = $('devices-list');
  if (!r.ok || !Array.isArray(r.devices)) { list.innerHTML = '<div class="card muted">دستگاهی ثبت نشده است.</div>'; return; }
  list.innerHTML = '';
  for (const d of r.devices) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<div class="vol-row"><span>${d.connected ? '🟢 متصل' : '⚪ آفلاین'}</span><b class="small">${d.current ? 'این دستگاه' : ''}</b></div>
      <div class="plan-meta">آخرین ورود: ${fmtDate(d.lastLoginAt)}</div>`;
    list.appendChild(el);
  }
}

async function fetchNewServer() {
  // پنل فقط یک پروکسی تصادفی برمی‌گرداند؛ برای «لیست سرورها» همان را می‌گیریم و در نشست نگه می‌داریم.
  const r = await window.aria.vpnStatus();
  return r;
}

// ---------- اتصال / قطع ----------
async function doConnect() {
  const btn = $('btn-power');
  btn.disabled = true; showError('home-error', null);
  $('home-status').textContent = 'در حال اتصال…';
  const r = await window.aria.connect();
  btn.disabled = false;
  if (!r.ok) { showError('home-error', r.message || 'اتصال ناموفق بود.'); renderHome(); return; }
  state.connected = true;
  if (r.proxy) {
    $('stat-server').textContent = r.proxy.name || 'سرور';
    $('srv-current').textContent = r.proxy.name || 'سرور';
    $('srv-host').textContent = r.proxy.host || '—';
    state.servers.unshift({ name: r.proxy.name, host: r.proxy.host, at: new Date() });
    renderServers();
  }
  startTimer();
  renderHome();
  await refreshUsage();
}
async function doDisconnect() {
  const btn = $('btn-power');
  btn.disabled = true;
  await window.aria.disconnect();
  btn.disabled = false;
  state.connected = false;
  stopTimer();
  renderHome();
  await refreshUsage();
}
function renderServers() {
  const list = $('srv-history');
  list.innerHTML = '';
  if (!state.servers.length) { list.innerHTML = '<div class="card muted">هنوز سروری دریافت نشده است.</div>'; return; }
  for (const s of state.servers) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<div class="vol-row"><b>${s.name || 'سرور'}</b><span class="small muted" dir="ltr">${s.host || ''}</span></div>`;
    list.appendChild(el);
  }
}

// ---------- ورود / ثبت‌نام ----------
function setAuthMode(mode) {
  state.mode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('name-field').classList.toggle('hidden', mode === 'login');
  $('btn-auth').textContent = mode === 'login' ? 'ورود' : 'ثبت‌نام';
  $('register-note').textContent = mode === 'register'
    ? 'با ثبت‌نام، اشتراک آزمایشی به‌صورت خودکار فعال می‌شود.'
    : 'اگر حساب ندارید، از تب ثبت‌نام استفاده کنید.';
  showError('auth-error', null);
}

async function doAuth() {
  const identity = $('input-identity').value.trim();
  const password = $('input-password').value;
  const btn = $('btn-auth');
  if (!identity || !password) { showError('auth-error', 'ایمیل/نام کاربری و رمز عبور را وارد کنید.'); return; }
  btn.disabled = true; btn.textContent = 'در حال بررسی…';
  let r;
  if (state.mode === 'login') r = await window.aria.login(identity, password);
  else {
    const name = $('input-name').value.trim();
    if (name.length < 2) { showError('auth-error', 'نام باید حداقل ۲ نویسه باشد.'); btn.disabled = false; btn.textContent = 'ثبت‌نام'; return; }
    r = await window.aria.register(name, identity, password);
  }
  btn.disabled = false; btn.textContent = state.mode === 'login' ? 'ورود' : 'ثبت‌نام';
  if (!r.ok) { showError('auth-error', r.message || 'ناموفق بود.'); return; }
  state.user = r.user;
  await enterApp();
}

async function enterApp() {
  $('bottomnav').classList.remove('hidden');
  showScreen('home');
  await refreshUsage();
  renderServers();
  refreshPlans();
  refreshDevices();
}

// ---------- راه‌اندازی ----------
document.addEventListener('DOMContentLoaded', async () => {
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));
  $('btn-auth').addEventListener('click', doAuth);
  $('input-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth(); });
  $('btn-power').addEventListener('click', () => (state.connected ? doDisconnect() : doConnect()));
  $('btn-buy').addEventListener('click', () => { showScreen('plans'); refreshPlans(); });
  $('btn-logout').addEventListener('click', async () => {
    await window.aria.logout();
    state.user = null; state.usage = null; state.connected = false; stopTimer();
    $('bottomnav').classList.add('hidden');
    setAuthMode('login');
    showScreen('auth');
  });
  $('btn-new-server').addEventListener('click', async () => {
    const btn = $('btn-new-server');
    btn.disabled = true; btn.textContent = 'در حال دریافت…';
    // دریافت سرور تازه یعنی اتصال دوباره با پروکسی تازه؛ اگر متصل نیستیم فقط وضعیت را می‌خوانیم.
    if (state.connected) { await doDisconnect(); await doConnect(); }
    else {
      showError('srv-error', 'برای دریافت سرور تازه اول از صفحه خانه متصل شوید؛ پنل با هر اتصال یک سرور تازه می‌دهد.');
      const s = await window.aria.settingsGet();
      if (s.lastProxy) { $('srv-current').textContent = s.lastProxy.name || 'سرور'; $('srv-host').textContent = s.lastProxy.host || '—'; }
    }
    btn.disabled = false; btn.textContent = 'دریافت سرور جدید';
  });
  document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => {
    const s = b.dataset.screen;
    showScreen(s);
    if (s === 'plans') refreshPlans();
    if (s === 'profile') { refreshUsage(); refreshDevices(); }
    if (s === 'settings') refreshSettings();
    if (s === 'home') refreshUsage();
  }));
  $('btn-singbox').addEventListener('click', async () => {
    const btn = $('btn-singbox');
    btn.disabled = true; $('set-msg').textContent = 'در حال دانلود هسته sing-box…';
    const r = await window.aria.singboxDownload();
    btn.disabled = false;
    $('set-msg').textContent = r.ok ? 'هسته sing-box آماده است.' : 'دانلود ناموفق بود. اتصال اینترنت را بررسی کنید.';
    refreshSettings();
  });
  $('btn-panel-site').addEventListener('click', () => window.aria.openExternal('https://filter.copilot-microsoft.ir'));
  $('set-autoconnect').addEventListener('change', (e) => window.aria.settingsSet({ autoConnect: e.target.checked }));
  $('set-startup').addEventListener('change', (e) => window.aria.settingsSet({ runAtStartup: e.target.checked }));

  window.aria.onVpnEvent((st) => {
    if (!st.connected && state.connected) { state.connected = false; stopTimer(); renderHome(); }
    if (st.error) showError('home-error', st.error);
  });
  window.aria.onAutoConnect(() => { if (!state.connected) doConnect(); });

  // بررسی نشست ذخیره‌شده
  const s = await window.aria.settingsGet();
  $('stat-panel').textContent = s.health?.ok ? 'سالم' : 'نامشخص';
  if (s.loggedIn) {
    const me = await window.aria.me();
    if (me.ok) { state.user = me.user; await enterApp(); return; }
  }
  $('splash-status').textContent = 'خوش آمدید';
  $('bottomnav').classList.add('hidden');
  setAuthMode('login');
  showScreen('auth');
});

async function refreshSettings() {
  const s = await window.aria.settingsGet();
  $('set-autoconnect').checked = !!s.settings?.autoConnect;
  $('set-startup').checked = !!s.settings?.runAtStartup;
  $('set-panel').textContent = s.health?.base || 'filter.copilot-microsoft.ir';
  $('set-health').textContent = s.health?.ok ? 'سالم ✅' : 'در دسترس نیست ❌';
  const v = await window.aria.vpnStatus();
  $('set-singbox').textContent = v.singboxPresent ? 'نصب شده ✅' : 'نصب نشده ❌';
  const ver = await window.aria.appVersion();
  $('set-version').textContent = `v${ver.version} — sing-box ${ver.singbox} — ${ver.platform}`;
  if (s.lastProxy) { $('srv-current').textContent = s.lastProxy.name || 'سرور'; $('srv-host').textContent = s.lastProxy.host || '—'; }
}
