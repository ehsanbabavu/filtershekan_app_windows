let telegramLinkBusy = false;
let telegramLinkGeneration = 0;
let telegramLinkController = null;
let telegramLinkPreviousFocus = null;

function updateTelegramLinkSubmit() {
  $('telegramLinkSubmit').disabled = telegramLinkBusy || !/^Ariya[A-Za-z0-9]{10}$/.test($('telegramLinkCode').value.trim());
}

async function pasteTelegramLinkCode() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text?.trim()) { toast('چیزی در حافظه موقت نیست'); return; }
    $('telegramLinkCode').value = text.trim();
    updateTelegramLinkSubmit();
    $('telegramLinkCode').focus();
  } catch (_) {
    $('telegramLinkCode').focus();
    toast('چسباندن ممکن نشد؛ کد را دستی بچسبانید');
  }
}

function renderTelegramLink() {
  const linked = account?.token && account.telegram?.id ? account.telegram : null;
  const label = linked ? `${linked.username ? '@' + linked.username + ' · ' : ''}شناسه تلگرام: ${linked.id}` : '';
  const button = $('profileTelegramButton');
  button.setAttribute('aria-label', linked ? 'مشاهده و تغییر حساب تلگرام متصل' : 'اتصال حساب تلگرام');
  button.title = linked ? 'حساب تلگرام متصل است' : 'اتصال حساب تلگرام';
  $('telegramLinkIdentity').textContent = label;
  $('telegramLinkIdentity').hidden = !linked;
  $('telegramLinkConnected').hidden = !linked;
  $('telegramLinkHelp').hidden = Boolean(linked);
  $('telegramLinkConnectedHelp').hidden = !linked;
  if (linked) $('telegramBotLink').hidden = true;
  $('telegramLinkForm').hidden = Boolean(linked);
  $('telegramLinkDisconnect').hidden = !linked;
  $('telegramLinkSubmit').textContent = telegramLinkBusy ? 'در حال اتصال…' : 'اتصال تلگرام';
  updateTelegramLinkSubmit();
}

async function loadTelegramLink() {
  if (!account?.token) return;
  const token = account.token, generation = telegramLinkGeneration;
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=telegram-link`, {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(15000)
    });
    const result = await response.json();
    if (!response.ok || account?.token !== token || generation !== telegramLinkGeneration) return;
    account.telegram = result.telegram || null;
    localStorage.setItem('mobileAccount', JSON.stringify(account));
    const link = $('telegramBotLink');
    link.hidden = !/^https:\/\/t\.me\/[A-Za-z0-9_]+$/.test(result.botUrl || '');
    if (!link.hidden) link.href = result.botUrl;
    renderTelegramLink();
  } catch (_) { /* The saved identity remains visible while offline. */ }
}

function openTelegramLink() {
  if (!account?.token) { openProfile(); toast('برای اتصال تلگرام ابتدا وارد حساب کاربری شوید'); return; }
  telegramLinkPreviousFocus = document.activeElement;
  $('telegramLinkCode').value = '';
  $('telegramLinkMessage').textContent = '';
  $('telegramLinkOverlay').hidden = false;
  $('telegramLinkOverlay').classList.add('show');
  $('telegramLinkOverlay').setAttribute('aria-hidden', 'false');
  renderTelegramLink();
  loadTelegramLink();
  if (!$('telegramLinkForm').hidden) $('telegramLinkCode').focus();
}

async function disconnectTelegramLink() {
  if (!account?.token || telegramLinkBusy) return;
  const token = account.token, generation = ++telegramLinkGeneration;
  telegramLinkBusy = true;
  $('telegramLinkDisconnect').disabled = true;
  renderTelegramLink();
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=telegram-link`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(15000)
    });
    const result = await response.json().catch(() => ({}));
    if (account?.token !== token || generation !== telegramLinkGeneration) return;
    if (!response.ok) throw new Error(result.message || 'قطع اتصال تلگرام انجام نشد. دوباره تلاش کنید.');
    account.telegram = null;
    localStorage.setItem('mobileAccount', JSON.stringify(account));
    $('telegramLinkMessage').textContent = '';
    toast('اتصال تلگرام قطع شد');
  } catch (error) {
    if (account?.token === token && generation === telegramLinkGeneration) toast(error.message || 'ارتباط با سایت برقرار نشد.');
  } finally {
    if (account?.token === token && generation === telegramLinkGeneration) {
      telegramLinkBusy = false;
      $('telegramLinkDisconnect').disabled = false;
      renderTelegramLink();
      loadTelegramLink();
    }
  }
}

function closeTelegramLink() {
  telegramLinkGeneration++;
  telegramLinkController?.abort();
  telegramLinkController = null;
  telegramLinkBusy = false;
  $('telegramLinkSubmit').disabled = false;
  $('telegramLinkCode').disabled = false;
  const overlay = $('telegramLinkOverlay');
  const wasOpen = !overlay.hidden;
  overlay.hidden = true;
  overlay.classList.remove('show');
  overlay.setAttribute('aria-hidden', 'true');
  $('telegramLinkCode').value = '';
  if (wasOpen && telegramLinkPreviousFocus?.isConnected) telegramLinkPreviousFocus.focus();
  telegramLinkPreviousFocus = null;
  if (typeof account !== 'undefined') renderTelegramLink();
}

async function submitTelegramLink(event) {
  event.preventDefault();
  if (!account?.token || telegramLinkBusy) return;
  const code = $('telegramLinkCode').value.trim();
  const message = $('telegramLinkMessage');
  if (!/^Ariya[A-Za-z0-9]{10}$/.test(code)) { message.textContent = 'کد ۱۵ کاراکتری با پیشوند Ariya را وارد کنید.'; return; }
  const token = account.token, generation = ++telegramLinkGeneration;
  const controller = new AbortController();
  telegramLinkController = controller;
  telegramLinkBusy = true;
  $('telegramLinkSubmit').disabled = true;
  $('telegramLinkCode').disabled = true;
  message.textContent = '';
  renderTelegramLink();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const isCurrent = () => account?.token === token && generation === telegramLinkGeneration;
  try {
    const response = await panelFetch(`${API_BASE}/api/mobile?action=telegram-link`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }), cache: 'no-store', signal: controller.signal
    });
    const result = await response.json();
    if (!isCurrent()) return;
    if (!response.ok) throw new Error(result.message || 'اتصال تلگرام انجام نشد. دوباره تلاش کنید.');
    if (!result.telegram?.id) throw new Error('پاسخ اتصال معتبر نیست. دوباره تلاش کنید.');
    account.telegram = result.telegram;
    localStorage.setItem('mobileAccount', JSON.stringify(account));
    $('telegramLinkCode').value = '';
    message.textContent = 'تلگرام متصل شد. اکنون در ربات «وضعیت اشتراک» را بزنید.';
    toast('حساب تلگرام با موفقیت متصل شد');
  } catch (error) {
    if (isCurrent()) message.textContent = error.name === 'AbortError' ? 'مهلت درخواست تمام شد. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.' : error.message || 'ارتباط با سایت برقرار نشد.';
  } finally {
    clearTimeout(timeout);
    if (isCurrent()) {
      telegramLinkController = null;
      telegramLinkBusy = false;
      $('telegramLinkSubmit').disabled = false;
      $('telegramLinkCode').disabled = false;
      renderTelegramLink();
    }
  }
}

document.addEventListener('keydown', event => {
  const overlay = document.getElementById('telegramLinkOverlay');
  if (overlay.hidden) return;
  if (event.key === 'Escape') { event.preventDefault(); closeTelegramLink(); return; }
  if (event.key !== 'Tab') return;
  const controls = [...overlay.querySelectorAll('button:not(:disabled), input:not(:disabled), a[href]')].filter(element => element.offsetParent !== null);
  const first = controls[0], last = controls[controls.length - 1];
  if (!overlay.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
  else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});
