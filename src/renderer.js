// renderer.js — رابط عمودی نسخه ویندوز (همه متن‌ها فارسی، مثل موبایل)
const $ = (id) => document.getElementById(id);
const fa = (n) => Number(n || 0).toLocaleString('fa-IR');
// B21: موبایل حجم را مگابایت با ۲ رقم اعشار نشان می‌دهد، نه گیگ.
const fmtMB = (bytes) => {
  const mb = Number(bytes || 0) / 1048576;
  return `${fa(mb.toFixed(2))} مگ`;
};
const fmtDate = (iso) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleDateString('fa-IR'); } catch { return '—'; }
};
const daysLeft = (iso) => {
  if (!iso) return null;
  // B21: انقضا امروز یعنی ۰ روز مانده، نه «منقضی شده».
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
  connectPhase: 'offline', // offline | connecting | fetching | connected
  ping: null,
  connectStart: null,
  timerInt: null,
  usageInt: null,
  guest: false,
  guestProxy: null,
  paymentPollInt: null,
  traffic: { rx: 0, tx: 0, source: 'none' }, // clash | panel | none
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
function showInfo(id, msg) {
  const el = $(id);
  if (!el) return;
  if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = msg; el.classList.remove('hidden');
}

// B15: اشتراک فعال Muse یعنی نام پلن شامل Muse باشد و منقضی نشده باشد.
// موبایل در این حالت خرید را مخفی و اتصال را فقط به Muse محدود می‌کند؛
// نسخه پرتابل پروکسی سیستم دارد و نمی‌تواند فقط به Muse محدود شود.
function museActive() {
  const u = state.usage;
  if (!u || !u.plan) return false;
  if (!/muse/i.test(u.plan)) return false;
  const d = daysLeft(u.subscriptionExpiresAt);
  return d === null || d >= 0;
}

// ---------- تایمر اتصال و پینگ ----------
// B8: پینگ نمایشی مثل موبایل: یک عدد تصادفی ۱۸۰ تا ۳۰۰ که فقط یک بار در
// شروع اتصال تعیین و تا قطع ثابت می‌ماند؛ برچسب «میلی‌ثانیه» نه «ms».
function startTimer() {
  stopTimer();
  state.connectStart = Date.now();
  state.ping = 180 + Math.floor(Math.random() * 121);
  $('stat-ping').textContent = `${fa(state.ping)} میلی‌ثانیه`;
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
  // B10: برچسب دکمه و وضعیت مثل موبایل، با چهار حالت جدا.
  const labels = {
    offline: 'اتصال',
    connecting: 'در حال اتصال',
    fetching: 'در حال دریافت سرور',
    connected: 'قطع اتصال',
  };
  const statusLabels = {
    offline: 'آفلاین',
    connecting: 'در حال اتصال…',
    fetching: 'در حال دریافت سرور…',
    connected: 'متصل است',
  };
  $('power-label').textContent = labels[state.connectPhase] || 'اتصال';
  $('home-status').textContent = statusLabels[state.connectPhase] || 'آفلاین';
  $('home-status').className = 'status ' + (state.connected ? 'connected' : 'disconnected');
  btn.disabled = state.connectPhase === 'connecting' || state.connectPhase === 'fetching';
  if (u) {
    $('home-plan').textContent = u.plan || 'بدون اشتراک';
    const d = daysLeft(u.subscriptionExpiresAt);
    $('home-days').textContent = d === null ? '—' : (d > 0 ? `${fa(d)} روز مانده` : (d === 0 ? 'امروز تمام می‌شود' : 'منقضی شده'));
    const used = BigInt(u.subscriptionUsedBytes || 0);
    const quota = BigInt(u.subscriptionQuotaBytes || 0);
    $('vol-text').textContent = quota > 0n ? `${fmtMB(used)} از ${fmtMB(quota)}` : '—';
    $('vol-used').textContent = quota > 0n ? `${fmtMB(used)} از ${fmtMB(quota)}` : '—';
    const pct = quota > 0n ? Math.min(100, Number((used * 100n) / quota)) : 0;
    $('vol-pct').textContent = `٪${fa(pct)}`;
    $('vol-bar').style.width = pct + '%';
    $('vol-warning').classList.toggle('hidden', pct < 80);
    // B15: هشدار قفل Muse.
    $('muse-lock-warning').classList.toggle('hidden', !museActive());
  }
  // کارت‌های rx/tx: عدد واقعی جلسه از Clash API sing-box (هر ۲ ثانیه).
  // اگر Clash API نباشد (source === 'panel')، مصرف کل اشتراک از پنل
  // نشان داده می‌شود و برچسبش واضح است؛ هیچ عددی جعل نمی‌شود.
  if (state.traffic.source === 'clash') {
    $('stat-rx').textContent = fmtMB(state.traffic.rx);
    $('stat-tx').textContent = fmtMB(state.traffic.tx);
  } else if (state.traffic.source === 'panel' && u) {
    $('stat-rx').textContent = fmtMB(u.subscriptionUsedBytes || 0) + ' (کل اشتراک)';
    $('stat-tx').textContent = '—';
  } else {
    $('stat-rx').textContent = '—';
    $('stat-tx').textContent = '—';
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
  // B15: با اشتراک فعال Muse دکمه خرید مخفی می‌شود (مثل موبایل).
  $('btn-buy').classList.toggle('hidden', museActive());
}

function pollPaymentStatus(paymentId) {
  if (state.paymentPollInt) clearInterval(state.paymentPollInt);
  let tries = 0;
  showInfo('plans-info', 'در انتظار پرداخت؛ وضعیت از سرور بررسی می‌شود.');
  state.paymentPollInt = setInterval(async () => {
    tries += 1;
    if (tries > 24) {
      clearInterval(state.paymentPollInt); state.paymentPollInt = null;
      showInfo('plans-info', null);
      return;
    }
    const r = await window.aria.paymentStatus(paymentId);
    if (!r.ok) return; // دوباره تلاش کن
    const status = String(r.payment?.status || r.payment?.state || '').toLowerCase();
    if (status === 'paid' || r.payment?.paid) {
      clearInterval(state.paymentPollInt); state.paymentPollInt = null;
      showInfo('plans-info', 'پرداخت تایید شد؛ اشتراک فعال شد.');
      await refreshUsage();
      await refreshPlans();
    } else if (status === 'failed' || status === 'expired' || status === 'cancelled' || status === 'canceled') {
      clearInterval(state.paymentPollInt); state.paymentPollInt = null;
      showError('plans-error', 'پرداخت انجام نشد یا منقضی شد.');
      showInfo('plans-info', null);
    }
  }, 5000);
}

async function refreshPlans() {
  const r = await window.aria.plans();
  const list = $('plans-list');
  if (!r.ok) { showError('plans-error', r.message || 'دریافت پلن‌ها ناموفق بود.'); list.innerHTML = ''; return; }
  showError('plans-error', null);
  state.plans = Array.isArray(r.plans) ? r.plans : (r.plans?.plans || []);
  // B15: با اشتراک فعال Muse خرید مخفی است.
  $('muse-plans-note').classList.toggle('hidden', !museActive());
  if (!state.plans.length) { list.innerHTML = '<div class="card muted">پلن فعالی در پنل نیست.</div>'; return; }
  list.innerHTML = '';
  for (const p of state.plans) {
    const card = document.createElement('div');
    card.className = 'card';
    // B12: فقط مدت واقعی پنل را نشان می‌دهیم؛ هیچ خط هاردکد Muse نداریم.
    // پنل ردیف‌های آزمایشی را از این فهرست حذف می‌کند، پس پلن آزمایشی اینجا نیست.
    card.innerHTML = `
      <div class="vol-row"><b>${p.name || 'پلن'}</b><span class="plan-price">${fa(p.priceToman)} تومان</span></div>
      <div class="plan-meta">${p.description || ''}</div>
      <div class="plan-meta">حجم: ${fmtMB(p.quotaBytes)} &nbsp;•&nbsp; مدت: ${fa(p.durationDays)} روز &nbsp;•&nbsp; دستگاه: ${fa(p.simultaneousDevices || 1)}</div>
      ${museActive() ? '' : '<button class="btn primary full" data-plan="' + p.id + '">خرید این پلن</button>'}`;
    const btn = card.querySelector('button');
    if (btn) btn.addEventListener('click', async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true; b.textContent = 'در حال ساخت پرداخت…';
      const pr = await window.aria.paymentCreate(Number(p.id));
      b.disabled = false; b.textContent = 'خرید این پلن';
      if (!pr.ok) { showError('plans-error', pr.message || 'ساخت پرداخت ناموفق بود.'); return; }
      const pay = pr.payment || {};
      // B6: پلن رایگان paymentUrl ندارد؛ پنل free:true برمی‌گرداند.
      if (pay.free === true || pay.status === 'paid' || pay.paid === true) {
        showInfo('plans-info', 'پلن رایگان فعال شد.');
        await refreshUsage();
        await refreshPlans();
        return;
      }
      const url = pay.paymentUrl;
      if (url) {
        window.aria.openExternal(url);
        // B13: بعد از باز کردن لینک، وضعیت پرداخت را poll می‌کنیم.
        const pid = pay.paymentId || pay.publicId || pay.id;
        if (pid) pollPaymentStatus(String(pid));
      } else {
        showError('plans-error', 'لینک پرداخت از پنل برنگشت.');
      }
    });
    list.appendChild(card);
  }
}

async function refreshDevices() {
  const r = await window.aria.devices();
  const list = $('devices-list');
  const devices = Array.isArray(r.devices) ? r.devices : (r.devices?.devices || []);
  if (!r.ok || !devices.length) { list.innerHTML = '<div class="card muted">دستگاهی ثبت نشده است.</div>'; return; }
  list.innerHTML = '';
  for (const d of devices) {
    const el = document.createElement('div');
    el.className = 'card';
    // B16: deviceId و تعداد نشست را نشان می‌دهیم و دکمه خروج دارد.
    const shortId = d.deviceId ? String(d.deviceId).slice(0, 8) + '…' : '';
    el.innerHTML = `<div class="vol-row"><span>${d.connected ? '🟢 متصل' : '⚪ آفلاین'}</span><b class="small">${d.current ? 'این دستگاه' : ''}</b></div>
      <div class="plan-meta">آخرین ورود: ${fmtDate(d.lastLoginAt)}</div>
      ${shortId ? `<div class="plan-meta">دستگاه: <span dir="ltr">${shortId}</span>${d.sessionCount ? ` &nbsp;•&nbsp; نشست: ${fa(d.sessionCount)}` : ''}</div>` : ''}
      ${d.deviceId ? '<button class="btn danger full small-btn" type="button">خروج این دستگاه</button>' : ''}`;
    const btn = el.querySelector('button');
    if (btn) btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = '…';
      const out = await window.aria.deviceLogout(d.deviceId);
      if (!out.ok) { showError('home-error', out.message || 'خروج دستگاه انجام نشد.'); btn.disabled = false; btn.textContent = 'خروج این دستگاه'; return; }
      if (out.revokedCurrent) {
        // نشست همین دستگاه باطل شد؛ main توکن را پاک کرده و auth:expired فرستاده است.
        doLocalLogout('نشست این دستگاه باطل شد؛ دوباره وارد شوید.');
        return;
      }
      await refreshDevices();
    });
    list.appendChild(el);
  }
}

// ---------- پشتیبانی (B14) ----------
async function refreshSupport() {
  const r = await window.aria.chatGet();
  const list = $('support-messages');
  if (!r.ok) { list.innerHTML = '<div class="card muted">دریافت گفت‌وگو ناموفق بود.</div>'; return; }
  const msgs = Array.isArray(r.messages) ? r.messages : (r.messages?.messages || r.messages?.items || []);
  if (!msgs.length) { list.innerHTML = '<div class="card muted">هنوز پیامی نیست؛ پیام خود را بنویسید.</div>'; return; }
  list.innerHTML = '';
  for (const m of msgs) {
    const text = m.message || m.text || '';
    if (!text) continue;
    const role = m.sender_role || m.role || '';
    const mine = /user|customer/i.test(role) || m.fromMe === true;
    const el = document.createElement('div');
    el.className = 'card' + (mine ? ' chat-mine' : '');
    el.innerHTML = `<div class="small muted">${mine ? 'شما' : 'پشتیبانی'}</div><div>${text}</div>`;
    list.appendChild(el);
  }
  list.scrollTop = list.scrollHeight;
}

async function sendSupport() {
  const input = $('support-input');
  const msg = input.value.trim();
  if (!msg) return;
  if (msg.length > 4000) { showError('support-error', 'پیام باید بین ۱ تا ۴۰۰۰ نویسه باشد.'); return; }
  showError('support-error', null);
  const r = await window.aria.chatSend(msg);
  if (!r.ok) { showError('support-error', r.message || 'ارسال پیام ناموفق بود.'); return; }
  input.value = '';
  await refreshSupport();
}

// ---------- اتصال / قطع ----------
async function doConnect() {
  showError('home-error', null);
  state.connectPhase = 'connecting';
  renderHome();
  // بعد از ۱٫۵ ثانیه اگر هنوز وصل نشده باشیم، مثل موبایل «در حال دریافت سرور» نشان بده.
  const fetchTimer = setTimeout(() => {
    if (state.connectPhase === 'connecting') { state.connectPhase = 'fetching'; renderHome(); }
  }, 1500);
  let r;
  if (state.guest && state.guestProxy) r = await window.aria.guestVpnConnect(state.guestProxy);
  else r = await window.aria.connect();
  clearTimeout(fetchTimer);
  if (!r.ok || r.cancelled) {
    state.connectPhase = 'offline';
    if (!r.cancelled) showError('home-error', r.message || 'اتصال ناموفق بود.');
    renderHome();
    return;
  }
  state.connected = true;
  state.connectPhase = 'connected';
  if (r.proxy) {
    $('srv-current').textContent = r.proxy.name || 'سرور';
    $('srv-host').textContent = r.proxy.host || '—';
    state.servers.unshift({ name: r.proxy.name, host: r.proxy.host, at: new Date() });
    renderServers();
  }
  startTimer();
  renderHome();
  if (!state.guest) await refreshUsage();
}
async function doDisconnect() {
  await window.aria.disconnect();
  state.connected = false;
  state.connectPhase = 'offline';
  state.traffic = { rx: 0, tx: 0, source: 'none' };
  stopTimer();
  renderHome();
  if (!state.guest) await refreshUsage();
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
  $('password2-field').classList.toggle('hidden', mode === 'login');
  $('guest-box').classList.toggle('hidden', mode !== 'login');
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
  // B11: رمز ۸ تا ۱۲۸ نویسه (پنل غیر از این را 400 می‌دهد).
  if (password.length < 8 || password.length > 128) {
    showError('auth-error', 'رمز عبور باید بین ۸ تا ۱۲۸ نویسه باشد.');
    return;
  }
  btn.disabled = true; btn.textContent = 'در حال بررسی…';
  let r;
  let notice = null;
  if (state.mode === 'login') {
    r = await window.aria.login(identity, password);
  } else {
    const name = $('input-name').value.trim();
    if (name.length < 2) { showError('auth-error', 'نام باید حداقل ۲ نویسه باشد.'); btn.disabled = false; btn.textContent = 'ثبت‌نام'; return; }
    const password2 = $('input-password2').value;
    if (password !== password2) {
      showError('auth-error', 'رمز عبور و تکرار آن یکسان نیست.');
      btn.disabled = false; btn.textContent = 'ثبت‌نام';
      return;
    }
    r = await window.aria.register(name, identity, password);
    if (r.ok) {
      if (r.trialGranted) notice = 'اشتراک آزمایشی فعال شد.';
      else if (r.trialAlreadyUsed) notice = 'هدیه آزمایشی قبلاً استفاده شده است.';
    }
  }
  btn.disabled = false; btn.textContent = state.mode === 'login' ? 'ورود' : 'ثبت‌نام';
  if (!r.ok) { showError('auth-error', r.message || 'ناموفق بود.'); return; }
  state.user = r.user;
  state.guest = false;
  state.guestProxy = null;
  await enterApp(notice);
}

// B14: اتصال مهمان با کد ۱۰ حرفی تلگرام.
async function doGuestConnect() {
  const code = $('input-guest-code').value.trim();
  const btn = $('btn-guest');
  if (!code) { showError('guest-error', 'کد اتصال را وارد کنید.'); return; }
  btn.disabled = true; btn.textContent = 'در حال بررسی…';
  const r = await window.aria.guestConnect(code);
  btn.disabled = false; btn.textContent = 'اتصال با کد';
  if (!r.ok) { showError('guest-error', r.message || 'کد پذیرفته نشد.'); return; }
  showError('guest-error', null);
  if (r.hasToken && r.user) {
    state.user = r.user;
    state.guest = false;
    await enterApp(r.data?.message || 'وارد شدید.');
    return;
  }
  const proxy = r.data?.proxy || r.data;
  if (proxy && proxy.host && proxy.port) {
    state.guest = true;
    state.guestProxy = { host: proxy.host, port: proxy.port, username: proxy.username, password: proxy.password, name: proxy.name, type: proxy.type || 'socks5' };
    $('bottomnav').classList.add('hidden');
    $('guest-note').classList.remove('hidden');
    $('guest-note').textContent = 'اتصال مهمان با کد تلگرام — برای خرید اشتراک و پشتیبانی وارد حساب شوید.';
    $('btn-guest-exit').classList.remove('hidden');
    state.connectPhase = 'offline';
    state.connected = false;
    showScreen('home');
    renderHome();
    return;
  }
  showError('guest-error', r.data?.message || 'کد پذیرفته شد، ولی پروکسی از پنل برنگشت.');
}

function doLocalLogout(message) {
  if (state.paymentPollInt) clearInterval(state.paymentPollInt);
  if (state.usageInt) clearInterval(state.usageInt);
  state.user = null; state.usage = null; state.connected = false; state.connectPhase = 'offline';
  state.guest = false; state.guestProxy = null;
  stopTimer();
  $('bottomnav').classList.add('hidden');
  $('guest-note').classList.add('hidden');
  $('btn-guest-exit').classList.add('hidden');
  setAuthMode('login');
  showScreen('auth');
  if (message) showError('auth-error', message);
}

async function enterApp(notice) {
  $('bottomnav').classList.remove('hidden');
  $('guest-note').classList.add('hidden');
  $('btn-guest-exit').classList.add('hidden');
  showScreen('home');
  if (notice) showInfo('home-notice', notice); else showInfo('home-notice', null);
  await refreshUsage();
  renderServers();
  refreshPlans();
  refreshDevices();
  // B17: تازه‌سازی اشتراک هر ۳۰ ثانیه مثل موبایل.
  if (state.usageInt) clearInterval(state.usageInt);
  state.usageInt = setInterval(() => { if (state.user) refreshUsage(); }, 30000);
}

// ---------- راه‌اندازی ----------
document.addEventListener('DOMContentLoaded', async () => {
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));
  $('btn-auth').addEventListener('click', doAuth);
  $('input-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth(); });
  $('btn-guest').addEventListener('click', doGuestConnect);
  $('btn-power').addEventListener('click', () => (state.connected ? doDisconnect() : doConnect()));
  $('btn-buy').addEventListener('click', () => { showScreen('plans'); refreshPlans(); });
  $('btn-logout').addEventListener('click', async () => {
    await window.aria.logout();
    doLocalLogout(null);
  });
  $('btn-guest-exit').addEventListener('click', async () => {
    await window.aria.disconnect();
    doLocalLogout(null);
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
    if (state.guest && (s === 'plans' || s === 'profile')) {
      showError('home-error', 'برای این بخش وارد حساب شوید.');
      showScreen('home');
      return;
    }
    showScreen(s);
    if (s === 'plans') refreshPlans();
    if (s === 'profile') { refreshUsage(); refreshDevices(); }
    if (s === 'settings') refreshSettings();
    if (s === 'home') refreshUsage();
    if (s === 'support') refreshSupport();
  }));
  $('btn-send-support').addEventListener('click', sendSupport);
  $('support-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendSupport(); });
  $('btn-singbox').addEventListener('click', async () => {
    const btn = $('btn-singbox');
    btn.disabled = true; $('set-msg').textContent = 'در حال دانلود هسته sing-box…';
    const r = await window.aria.singboxDownload();
    btn.disabled = false;
    $('set-msg').textContent = r.ok ? 'هسته sing-box آماده است.' : 'دانلود ناموفق بود. اتصال اینترنت را بررسی کنید.';
    refreshSettings();
  });
  $('btn-panel-site').addEventListener('click', () => window.aria.openExternal('https://panel-filtershekan1.vercel.app'));
  $('set-autoconnect').addEventListener('change', (e) => window.aria.settingsSet({ autoConnect: e.target.checked }));
  $('set-startup').addEventListener('change', (e) => window.aria.settingsSet({ runAtStartup: e.target.checked }));

  window.aria.onVpnEvent((st) => {
    if (!st.connected && state.connected) { state.connected = false; state.connectPhase = 'offline'; stopTimer(); renderHome(); }
    if (st.error) showError('home-error', st.error);
  });
  // ترافیک زنده جلسه از Clash API (هر ۲ ثانیه از main می‌رسد).
  window.aria.onTraffic((t) => {
    if (!t) return;
    state.traffic = { rx: t.rx || 0, tx: t.tx || 0, source: t.source || 'none' };
    renderHome();
  });
  window.aria.onAutoConnect(() => { if (!state.connected) doConnect(); });
  // B7: انقضای نشست — مثل clearAccount موبایل به صفحه ورود برگرد.
  window.aria.onAuthExpired(() => doLocalLogout('نشست شما منقضی شده است؛ دوباره وارد شوید.'));
  // B17: تازه‌سازی اشتراک هنگام بازگشت به برنامه.
  window.addEventListener('focus', () => { if (state.user) refreshUsage(); });

  // بررسی نشست ذخیره‌شده
  const s = await window.aria.settingsGet();
  if (s.loggedIn) {
    const me = await window.aria.me();
    if (me.ok) { state.user = me.user; await enterApp(null); return; }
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
  $('set-panel').textContent = s.health?.base || 'panel-filtershekan1.vercel.app';
  $('set-health').textContent = s.health?.ok ? 'سالم ✅' : 'در دسترس نیست ❌';
  const v = await window.aria.vpnStatus();
  $('set-singbox').textContent = v.singboxPresent ? 'نصب شده ✅' : 'نصب نشده ❌';
  const ver = await window.aria.appVersion();
  $('set-version').textContent = `v${ver.version} — sing-box ${ver.singbox} — ${ver.platform}`;
  if (s.lastProxy) { $('srv-current').textContent = s.lastProxy.name || 'سرور'; $('srv-host').textContent = s.lastProxy.host || '—'; }
}
