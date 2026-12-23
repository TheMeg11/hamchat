import { callEndpoint, can, esc, html, icon, num, session, tg, PanelError } from './js/core.js';
import { currentView, openRoot, startUi } from './js/ui.js';
import './js/pages/home.js';
import './js/pages/users.js';
import './js/pages/work.js';
import './js/pages/chats.js';
import './js/pages/content.js';
import './js/pages/insights.js';
import './js/pages/ads.js';
import './js/pages/manage.js';

const TABS = [
  { name: 'home', label: 'خانه', icon: 'home' },
  { name: 'users', label: 'کاربران', icon: 'users', when: () => can('users.view') },
  { name: 'work', label: 'رسیدگی', icon: 'inbox', when: () => ['reports.view', 'support.view', 'withdrawals.manage', 'payments.view', 'users.ban', 'moderation.manage'].some(can), count: () => ['reports', 'support', 'withdrawals', 'payments'].reduce((sum, key) => sum + Number(session.badges[key] ?? 0), 0) },
  { name: 'more', label: 'بیشتر', icon: 'more', count: () => session.badges.system },
];

function renderTabs() {
  const bar = document.querySelector('#tabbar');
  const active = bar.querySelector('[aria-current="page"]')?.dataset.tab ?? 'home';
  bar.innerHTML = html`${TABS.filter((t) => !t.when || t.when()).map((t) => {
    const count = Number(t.count?.() ?? 0);
    return html`<button data-tab="${t.name}" aria-current="${t.name === active ? 'page' : 'false'}">${icon(t.icon)}<span>${t.label}</span>${count ? html`<i>${count > 99 ? '۹۹+' : num(count)}</i>` : ''}</button>`;
  })}`.value;
  bar.hidden = false;
}

function applySession(dash) {
  Object.assign(session, { me: dash.me, role: dash.role, permissions: dash.permissions, badges: dash.badges, botUsername: dash.botUsername });
  renderTabs();
}
document.addEventListener('panel:session', (event) => applySession(event.detail));

// Counters change after an operation; refresh them once things settle.
let refreshTimer;
document.addEventListener('panel:changed', () => {
  clearTimeout(refreshTimer);
  if (currentView()?.name === 'home') return;
  refreshTimer = setTimeout(() => { callEndpoint('getDashboard').then(applySession).catch(() => {}); }, 1200);
});

document.querySelector('#tabbar').addEventListener('click', (event) => {
  const button = event.target.closest('[data-tab]');
  if (button) openRoot(button.dataset.tab);
});

function applyTheme() {
  const dark = tg?.colorScheme ? tg.colorScheme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (tg?.isVersionAtLeast?.('6.1')) {
    tg.setHeaderColor?.('secondary_bg_color');
    tg.setBackgroundColor?.('secondary_bg_color');
  }
  if (tg?.isVersionAtLeast?.('7.10')) tg.setBottomBarColor?.('bg_color');
}

async function boot() {
  try {
    const dash = await callEndpoint('getDashboard');
    applySession(dash);
    session.dashboard = dash;
    openRoot('home');
  } catch (error) {
    const message = error instanceof PanelError ? error.message : 'پنل باز نشد.';
    document.querySelector('#stack').innerHTML = `<div class="empty gate">${icon('lock').value}<b>پنل باز نشد</b><p>${esc(message)}</p><button class="btn btn-soft btn-inline" id="boot-retry">تلاش دوباره</button></div>`;
    document.querySelector('#boot-retry').onclick = () => location.reload();
    if (!(error instanceof PanelError)) console.error(error);
  }
}

tg?.ready?.();
tg?.expand?.();
if (tg?.isVersionAtLeast?.('7.7')) tg.disableVerticalSwipes?.();
applyTheme();
tg?.onEvent?.('themeChanged', applyTheme);
startUi();
boot();
