// Native preferences are the authority: the VPN service uses them on every connection.
let appRoutingConfig = { enabled: false, packages: [] };
let appRoutingDraft = new Set();
let appRoutingEnabled = false;
let appRoutingApps = [];
let appRoutingLoading = false;
let appRoutingMessage = '';
let appRoutingGeneration = 0;
let appRoutingFocus;
let appRoutingObserver;
const appRoutingIcons = new Map();

function refreshAppRoutingConfig() {
  try {
    const result = JSON.parse(Native.appRoutingConfig());
    if (!result.ok) throw new Error(result.error);
    appRoutingConfig = result;
    const card = $('appRoutingCard');
    if (card && result.locked) card.hidden = true;
    if (result.locked) {
      const promo = $('subscriptionPromo');
      if (promo) promo.hidden = true;
      const buy = $('buySubscriptionButton');
      if (buy) { buy.hidden = true; buy.disabled = true; }
    }
    $('appRoutingSummary').textContent = result.locked
      ? 'فقط Muse از تونل عبور می‌کند'
      : (result.enabled
        ? (result.packages.length ? `فقط ${result.packages.length.toLocaleString('fa-IR')} برنامه از تونل عبور می‌کنند` : 'برنامه‌های مجاز را دوباره انتخاب کنید')
        : 'همه برنامه‌ها از تونل عبور می‌کنند');
    $('appRoutingBadge').textContent = result.enabled ? 'محدود' : 'همه';
    $('appRoutingBadge').classList.toggle('enabled', result.enabled);
    return result;
  } catch (error) {
    $('appRoutingSummary').textContent = 'دریافت تنظیمات برنامه‌ها انجام نشد';
    throw error;
  }
}

function appRoutingBusy() {
  try { return ['connected', 'connecting', 'disconnecting'].includes(JSON.parse(Native.status()).phase); }
  catch (_) { return true; }
}

async function openAppRouting() {
  if (appRoutingConfig.locked || (typeof isMuseSubscription === 'function' && isMuseSubscription(subscription))) return;
  if (!account?.token) { openProfile(); return; }
  if ($('appRoutingOverlay').classList.contains('show')) return;
  const generation = ++appRoutingGeneration;
  appRoutingFocus = document.activeElement;
  $('appRoutingOverlay').classList.add('show');
  $('appRoutingOverlay').setAttribute('aria-hidden', 'false');
  document.body.classList.add('app-routing-is-open');
  history.pushState({ ...(history.state || {}), appRouting: true }, '');
  appRoutingLoading = true;
  appRoutingMessage = '';
  appRoutingApps = [];
  $('appRoutingSearch').value = '';
  $('appRoutingList').innerHTML = '<p class="app-routing-empty">در حال دریافت برنامه‌های نصب‌شده…</p>';
  updateAppRoutingState();
  $('appRoutingOverlay').querySelector('.icon').focus();
  // Paint the loading state before waiting for the WebView's native bridge worker.
  await new Promise(resolve => setTimeout(resolve, 30));
  if (generation !== appRoutingGeneration) return;
  try {
    const config = refreshAppRoutingConfig();
    appRoutingEnabled = config.enabled;
    appRoutingDraft = new Set(config.packages);
    const result = JSON.parse(Native.appRoutingApps());
    if (!result.ok) throw new Error(result.error);
    // Native inventory includes supported preinstalled apps such as YouTube and Gemini.
    appRoutingApps = result.apps;
    const installed = new Set(appRoutingApps.map(app => app.packageName));
    appRoutingDraft = new Set([...appRoutingDraft].filter(name => installed.has(name)));
    appRoutingLoading = false;
    renderAppRoutingApps();
  } catch (error) {
    appRoutingLoading = true; // Saving an incomplete inventory could discard a valid allowlist.
    $('appRoutingList').replaceChildren();
    const message = document.createElement('p');
    message.className = 'app-routing-empty';
    message.textContent = error.message || 'فهرست برنامه‌ها دریافت نشد؛ دوباره باز کنید';
    $('appRoutingList').append(message);
    updateAppRoutingState();
  }
}

function hideAppRouting() {
  ++appRoutingGeneration;
  appRoutingObserver?.disconnect();
  $('appRoutingOverlay').classList.remove('show');
  $('appRoutingOverlay').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('app-routing-is-open');
  appRoutingFocus?.focus();
}
function closeAppRouting() {
  if (!$('appRoutingOverlay').classList.contains('show')) return;
  hideAppRouting();
  if (history.state?.appRouting) history.back();
}
window.addEventListener('popstate', () => {
  if ($('appRoutingOverlay').classList.contains('show')) hideAppRouting();
});

function setAppRoutingEnabled(enabled) { appRoutingMessage = ''; appRoutingEnabled = enabled; updateAppRoutingState(); }
function visibleAppRoutingApps() {
  const query = $('appRoutingSearch').value.trim().toLocaleLowerCase();
  return appRoutingApps
    .filter(app => `${app.name} ${app.packageName}`.toLocaleLowerCase().includes(query))
    .sort((a, b) => Number(appRoutingDraft.has(b.packageName)) - Number(appRoutingDraft.has(a.packageName)));
}
function clearAppRoutingSelection() { appRoutingMessage = ''; appRoutingDraft.clear(); renderAppRoutingApps(); }
function toggleVisibleApps() {
  appRoutingMessage = '';
  const apps = visibleAppRoutingApps();
  const clear = apps.length > 0 && apps.every(app => appRoutingDraft.has(app.packageName));
  apps.forEach(app => clear ? appRoutingDraft.delete(app.packageName) : appRoutingDraft.add(app.packageName));
  renderAppRoutingApps();
}

function updateAppRoutingState() {
  $('appRoutingEnabled').checked = appRoutingEnabled;
  $('appRoutingEnabled').disabled = appRoutingLoading;
  $('appRoutingCount').textContent = `${appRoutingDraft.size.toLocaleString('fa-IR')} برنامه انتخاب شده`;
  $('appRoutingModeHint').textContent = appRoutingEnabled
    ? 'تنها برنامه‌هایی که تیک زده‌اید از پروکسی عبور می‌کنند.'
    : 'این گزینه خاموش است؛ همه برنامه‌ها از تونل عبور می‌کنند. انتخاب‌ها برای بعد نگه داشته می‌شوند.';
  const apps = visibleAppRoutingApps();
  const all = apps.length > 0 && apps.every(app => appRoutingDraft.has(app.packageName));
  $('appRoutingSelectAll').textContent = all ? 'لغو انتخاب نمایش‌داده‌شده‌ها' : 'انتخاب نمایش‌داده‌شده‌ها';
  $('appRoutingSelectAll').disabled = appRoutingLoading || apps.length === 0;
  $('appRoutingSearch').disabled = appRoutingLoading;
  const busy = appRoutingBusy();
  $('appRoutingSave').disabled = appRoutingLoading || busy;
  $('appRoutingNote').textContent = busy
    ? 'برای ذخیره تغییرات، ابتدا VPN را قطع کنید؛ تنظیمات در اتصال بعدی اعمال می‌شوند.'
    : (appRoutingMessage || 'تنظیمات در اتصال بعدی اعمال می‌شوند. برنامه‌های دارای شناسه مشترک اندروید، مسیر مشترک دارند.');
}

function renderAppRoutingApps() {
  appRoutingObserver?.disconnect();
  const container = $('appRoutingList');
  const scrollTop = container.scrollTop;
  const focusedPackage = container.contains(document.activeElement) ? document.activeElement.dataset.package : null;
  container.replaceChildren();
  const apps = visibleAppRoutingApps();
  if (!apps.length) {
    const empty = document.createElement('p');
    empty.className = 'app-routing-empty';
    empty.textContent = appRoutingApps.length ? 'برنامه‌ای با این نام پیدا نشد' : 'برنامه‌ای برای انتخاب پیدا نشد';
    container.append(empty);
  }
  if (typeof IntersectionObserver !== 'undefined') appRoutingObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const icon = entry.target;
      appRoutingObserver.unobserve(icon);
      const name = icon.dataset.package;
      try {
        if (!appRoutingIcons.has(name)) appRoutingIcons.set(name, Native.appRoutingIcon(name));
        const source = appRoutingIcons.get(name);
        if (source?.startsWith('data:image/png;base64,')) {
          const image = document.createElement('img'); image.src = source; image.alt = ''; icon.replaceChildren(image);
        }
      } catch (_) {} // A missing icon never prevents app selection.
    });
  }, { root: container, rootMargin: '60px' });
  const fragment = document.createDocumentFragment();
  apps.forEach(app => {
    const row = document.createElement('label'); row.className = 'app-routing-row';
    const icon = document.createElement('span'); icon.className = 'app-routing-app-icon';
    icon.dataset.package = app.packageName; icon.textContent = app.name.slice(0, 1);
    const text = document.createElement('span'); text.className = 'app-routing-app-text';
    const name = document.createElement('b'); name.textContent = app.name;
    const pkg = document.createElement('small'); pkg.textContent = app.packageName; pkg.dir = 'ltr';
    text.append(name, pkg);
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = appRoutingDraft.has(app.packageName);
    checkbox.dataset.package = app.packageName;
    checkbox.setAttribute('aria-label', `عبور ${app.name} از تونل`);
    checkbox.onchange = () => {
      appRoutingMessage = '';
      checkbox.checked ? appRoutingDraft.add(app.packageName) : appRoutingDraft.delete(app.packageName);
      renderAppRoutingApps();
    };
    row.append(icon, text, checkbox); fragment.append(row);
    appRoutingObserver?.observe(icon);
  });
  container.append(fragment); container.scrollTop = scrollTop;
  if (focusedPackage) [...container.querySelectorAll('input')]
    .find(checkbox => checkbox.dataset.package === focusedPackage)?.focus({ preventScroll: true });
  updateAppRoutingState();
}

function saveAppRouting() {
  if (appRoutingConfig.locked || (typeof isMuseSubscription === 'function' && isMuseSubscription(subscription))) return;
  if (appRoutingLoading) return;
  if (appRoutingBusy()) { updateAppRoutingState(); return; }
  if (appRoutingEnabled && !appRoutingDraft.size) {
    appRoutingMessage = 'حداقل یک برنامه را برای عبور از تونل انتخاب کنید';
    updateAppRoutingState();
    toast('حداقل یک برنامه را انتخاب کنید'); return;
  }
  try {
    const result = JSON.parse(Native.appRoutingSave(JSON.stringify({ enabled: appRoutingEnabled, packages: [...appRoutingDraft] })));
    if (!result.ok) throw new Error(result.error);
    refreshAppRoutingConfig(); closeAppRouting(); toast('تنظیمات برنامه‌های مجاز ذخیره شد');
  } catch (error) { appRoutingMessage = error.message || 'تنظیمات ذخیره نشد'; updateAppRoutingState(); toast(appRoutingMessage); }
}

document.addEventListener('keydown', event => {
  if (!$('appRoutingOverlay').classList.contains('show')) return;
  if (event.key === 'Escape') { event.preventDefault(); closeAppRouting(); }
  if (event.key === 'Tab') {
    const controls = [...$('appRoutingOverlay').querySelectorAll('button:not(:disabled), input:not(:disabled)')];
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
setInterval(() => {
  if ($('appRoutingOverlay').classList.contains('show')) updateAppRoutingState();
}, 1200);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { try { refreshAppRoutingConfig(); } catch (_) {} }
});
try { refreshAppRoutingConfig(); } catch (_) {}
