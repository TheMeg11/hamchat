// HamChat Admin Mini App — talks strictly to Telegram Serverless endpoints
// via Telegram.WebApp.Serverless.call (platform-verified initData, zero passwords).

const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const content = document.getElementById('content');
const roleEl = document.getElementById('admin-role');
const toastEl = document.getElementById('toast');
const navTabs = document.getElementById('nav-tabs');

let activeTab = 'dashboard';
let toastTimer = null;

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2800);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmt(n) {
  return Number(n ?? 0).toLocaleString('en-US');
}

function callEndpoint(name, input = {}) {
  return new Promise((resolve, reject) => {
    if (!tg?.initData) {
      reject(new Error('لطفاً این پنل را از داخل ربات تلگرام باز کنید.'));
      return;
    }
    if (!tg?.Serverless?.call) {
      reject(new Error('نسخه تلگرام شما از Serverless Mini App پشتیبانی نمی‌کند.'));
      return;
    }
    tg.Serverless.call(name, input, (err, result) => {
      if (err) {
        reject(new Error(err.message || err.type || 'Endpoint error'));
        return;
      }
      resolve(result);
    });
  });
}

function setTab(tab) {
  activeTab = tab;
  for (const b of navTabs.querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.tab === tab);
  }
  renderTab();
}

navTabs.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) setTab(b.dataset.tab);
});

async function renderDashboard() {
  const data = await callEndpoint('getDashboard');
  roleEl.textContent = `نقش: ${data.role} · کاربر ${tg?.initDataUnsafe?.user?.id ?? ''}`;
  const s = data.stats;
  const cards = [
    ['کل کاربران', s.users.total, 'users'],
    ['ناقص ثبت‌نام', s.users.incomplete, 'users'],
    ['جدید ۲۴ ساعت', s.users.new24h, 'users'],
    ['جدید ۷ روز', s.users.new7d, 'users'],
    ['فعال ۲۴س (DAU)', s.users.dau, 'users'],
    ['فعال ۷ روز (WAU)', s.users.wau, 'users'],
    ['VIP فعال', s.users.vip, 'users'],
    ['چت‌های فعال', s.chats.active, 'dashboard'],
    ['صف انتظار', s.chats.queue, 'dashboard'],
    ['گزارش معلق', s.moderation.pendingReports, 'reports'],
    ['درآمد کل Stars', s.economy.starsTotal, 'economy'],
    ['درخواست برداشت', s.economy.pendingWithdrawals, 'withdrawals'],
  ];
  content.innerHTML = `
    <div class="grid-3">
      ${cards.map(([label, val, go]) => `
        <button class="card stat-card" data-go="${go}">
          <div class="stat-label">${esc(label)}</div>
          <div class="stat-value">${fmt(val)}</div>
        </button>
      `).join('')}
    </div>
    <div class="card">
      <div class="row-between">
        <div>
          <strong>وضعیت سیستم</strong>
          <div class="muted">پخش‌های در حال اجرا: ${fmt(s.broadcasts.running)} · کل سکه‌های در گردش: ${fmt(s.economy.totalCoins)}</div>
        </div>
        <button class="btn btn-secondary" id="refresh-btn">بروزرسانی</button>
      </div>
    </div>
  `;
  content.querySelectorAll('[data-go]').forEach((el) => {
    el.addEventListener('click', () => setTab(el.dataset.go));
  });
  document.getElementById('refresh-btn')?.addEventListener('click', renderTab);
}

async function renderUsers(q = '', status = 'all') {
  const data = await callEndpoint('getUsers', { q, status, page: 1, pageSize: 25 });
  content.innerHTML = `
    <div class="card">
      <div class="row">
        <input id="u-q" type="search" placeholder="جستجو: نام، @username، ID…" value="${esc(q)}" style="flex:1;min-width:160px">
        <select id="u-status">
          ${['all', 'active', 'banned', 'incomplete', 'new24h', 'new7d', 'active24h', 'online'].map((s) =>
            `<option value="${s}" ${s === status ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
        <button class="btn" id="u-search">جستجو</button>
      </div>
    </div>
    <div class="card">
      <div class="muted" style="margin-bottom:8px">مجموع: ${fmt(data.total)} کاربر</div>
      ${data.items.length ? data.items.map((u) => `
        <div class="list-item row-between">
          <div>
            <strong>${esc(u.displayName)}</strong>
            <span class="badge ${u.status === 'banned' ? 'badge-danger' : 'badge-success'}">${esc(u.status)}</span>
            <div class="muted">
              <span class="mono">${esc(u.publicId)}</span> · TG <span class="mono">${u.tgId}</span>
              ${u.username ? `· @${esc(u.username)}` : ''} · سکه: ${fmt(u.coinBalance)} · چت: ${u.totalChats}
            </div>
          </div>
          <div class="row">
            <button class="btn btn-secondary" data-coins="${u.id}">± سکه</button>
            <button class="btn ${u.status === 'banned' ? 'btn-success' : 'btn-danger'}" data-toggle-ban="${u.id}" data-cur="${u.status}">
              ${u.status === 'banned' ? 'رفع بن' : 'بن'}
            </button>
          </div>
        </div>
      `).join('') : '<div class="empty">کاربری پیدا نشد.</div>'}
    </div>
  `;
  const runSearch = () => renderUsers(document.getElementById('u-q').value, document.getElementById('u-status').value);
  document.getElementById('u-search').addEventListener('click', runSearch);
  content.querySelectorAll('[data-toggle-ban]').forEach((b) => {
    b.addEventListener('click', async () => {
      const action = b.dataset.cur === 'banned' ? 'unban' : 'ban';
      await callEndpoint('updateUser', { userId: Number(b.dataset.toggleBan), action });
      toast('انجام شد');
      runSearch();
    });
  });
  content.querySelectorAll('[data-coins]').forEach((b) => {
    b.addEventListener('click', async () => {
      const raw = prompt('مقدار تغییر سکه (مثلاً 50 یا -20):');
      const delta = Number(raw);
      if (!Number.isInteger(delta) || delta === 0) return;
      await callEndpoint('updateUser', { userId: Number(b.dataset.coins), action: 'adjust_coins', delta });
      toast('موجودی بروزرسانی شد');
      runSearch();
    });
  });
}

async function renderReports() {
  const data = await callEndpoint('getReports', { status: 'pending', limit: 25 });
  content.innerHTML = `
    <div class="card">
      <strong>گزارش‌های معلق (${data.items.length})</strong>
      ${data.items.length ? data.items.map((r) => `
        <div class="list-item">
          <div class="row-between">
            <div>
              <strong>#${r.id} — ${esc(r.reason)}</strong>
              <span class="badge ${r.trusted ? 'badge-success' : 'badge-warn'}">${r.trusted ? 'معتبر' : 'نامطمئن'}</span>
            </div>
            <span class="muted">گزارش‌دهنده: ${esc(r.reporter?.publicId ?? r.reporterId)} (فیک ۳۰روز: ${r.reporter?.falseReports30d ?? 0})</span>
          </div>
          <div class="muted" style="margin:6px 0">
            شواهد: ${esc(JSON.stringify(r.evidence ?? {}))}
          </div>
          <div class="row">
            <button class="btn btn-secondary" data-dec="dismiss" data-id="${r.id}">رد گزارش</button>
            <button class="btn btn-secondary" data-dec="false_report" data-id="${r.id}">گزارش فیک</button>
            <button class="btn" data-dec="warn" data-id="${r.id}">اخطار رسمی</button>
            <button class="btn btn-danger" data-dec="temp_ban" data-id="${r.id}">بن ۲۴س</button>
          </div>
        </div>
      `).join('') : '<div class="empty">گزارش معلقی وجود ندارد ✅</div>'}
    </div>
  `;
  content.querySelectorAll('[data-dec]').forEach((b) => {
    b.addEventListener('click', async () => {
      await callEndpoint('decideReport', { reportId: Number(b.dataset.id), action: b.dataset.dec });
      toast('تصمیم ثبت شد');
      renderReports();
    });
  });
}

async function renderBroadcasts() {
  const data = await callEndpoint('getBroadcasts');
  const opts = Object.entries(data.audiences ?? {}).map(([k, v]) => `<option value="${esc(k)}">${esc(v.fa ?? k)}</option>`).join('');
  content.innerHTML = `
    <div class="card">
      <strong>ایجاد پخش همگانی جدید</strong>
      <div class="row" style="margin:8px 0">
        <select id="bc-aud">${opts}</select>
      </div>
      <textarea id="bc-text" placeholder="متن پیام همگانی…"></textarea>
      <div style="margin-top:8px">
        <button class="btn" id="bc-send">ارسال در صف</button>
      </div>
    </div>
    <div class="card">
      <strong>تاریخچه پخش‌ها</strong>
      ${data.items.length ? data.items.map((c) => `
        <div class="list-item row-between">
          <div>
            <strong>#${c.id} · ${esc(c.audience)}</strong>
            <span class="badge">${esc(c.status)}</span>
            <div class="muted">${esc((c.textContent ?? '').slice(0, 80))}</div>
          </div>
          <div class="muted">${c.sentCount}/${c.totalTarget} ارسال · ${c.blockedCount} بلاک · ${c.failedCount} خطا</div>
        </div>
      `).join('') : '<div class="empty">هنوز پخشی ثبت نشده.</div>'}
    </div>
  `;
  document.getElementById('bc-send').addEventListener('click', async () => {
    const audience = document.getElementById('bc-aud').value;
    const text = document.getElementById('bc-text').value.trim();
    if (!text) return toast('متن را وارد کنید');
    await callEndpoint('createBroadcast', { audience, text });
    toast('پخش در صف قرار گرفت');
    renderBroadcasts();
  });
}

async function renderEconomy() {
  const e = await callEndpoint('getEconomyHealth');
  content.innerHTML = `
    <div class="grid-3">
      <div class="card"><div class="stat-label">سکه در گردش</div><div class="stat-value">${fmt(e.circulatingCoins)}</div></div>
      <div class="card"><div class="stat-label">بدهی دعوت (تومان)</div><div class="stat-value">${fmt(e.refLiabilityToman)}</div></div>
      <div class="card"><div class="stat-label">درآمد Stars (۳۰ روز)</div><div class="stat-value">${fmt(e.stars30d)}</div></div>
      <div class="card"><div class="stat-label">سکه فروخته‌شده (۳۰ روز)</div><div class="stat-value">${fmt(e.coinsSold30d)}</div></div>
    </div>
    <div class="card">
      <strong>گردش سکه (۳۰ روز اخیر)</strong>
      <p class="muted">${esc(e.note)}</p>
      ${e.flows30d.map((f) => `
        <div class="list-item row-between">
          <span class="mono">${esc(f.txType)}</span>
          <span>${fmt(f.sumAmount)} سکه (${fmt(f.count)} تراکنش)</span>
        </div>
      `).join('')}
    </div>
  `;
}

async function renderWithdrawals() {
  const data = await callEndpoint('getWithdrawals', { status: 'all' });
  content.innerHTML = `
    <div class="card">
      <strong>درخواست‌های برداشت درآمد دعوت</strong>
      ${data.items.length ? data.items.map((w) => `
        <div class="list-item">
          <div class="row-between">
            <div>
              <strong>#${w.id} · ${fmt(w.amountToman)} تومان</strong>
              <span class="badge">${esc(w.status)}</span>
              <div class="muted">${esc(w.user?.displayName ?? '')} · <span class="mono">${esc(w.destMasked)}</span></div>
            </div>
            <div class="row">
              <button class="btn btn-secondary" data-reveal="${w.id}">نمایش مقصد</button>
              ${w.status === 'pending' ? `
                <button class="btn btn-success" data-pay="${w.id}">پرداخت شد</button>
                <button class="btn btn-danger" data-rej="${w.id}">رد</button>
              ` : ''}
            </div>
          </div>
        </div>
      `).join('') : '<div class="empty">درخواست برداشتی نیست.</div>'}
    </div>
  `;
  content.querySelectorAll('[data-reveal]').forEach((b) => {
    b.addEventListener('click', async () => {
      const r = await callEndpoint('getWithdrawals', { revealId: Number(b.dataset.reveal) });
      alert(`${r.destType.toUpperCase()}: ${r.destFull}`);
    });
  });
  content.querySelectorAll('[data-pay]').forEach((b) => {
    b.addEventListener('click', async () => {
      const trackingCode = prompt('کد پیگیری (اختیاری):') ?? '';
      await callEndpoint('decideWithdrawal', { requestId: Number(b.dataset.pay), action: 'pay', trackingCode });
      toast('ثبت شد');
      renderWithdrawals();
    });
  });
  content.querySelectorAll('[data-rej]').forEach((b) => {
    b.addEventListener('click', async () => {
      const note = prompt('دلیل رد (الزامی):') ?? '';
      if (!note.trim()) return;
      await callEndpoint('decideWithdrawal', { requestId: Number(b.dataset.rej), action: 'reject', note });
      toast('رد شد و مبلغ برگشت');
      renderWithdrawals();
    });
  });
}

async function renderSettings() {
  const data = await callEndpoint('getSettings');
  content.innerHTML = Object.entries(data.settings).map(([sec, val]) => `
    <div class="card">
      <div class="row-between">
        <strong>${esc(sec)}</strong>
        <button class="btn btn-secondary" data-save-sec="${esc(sec)}">ذخیره</button>
      </div>
      <textarea class="mono" id="sec-${esc(sec)}" style="margin-top:8px">${esc(JSON.stringify(val, null, 2))}</textarea>
    </div>
  `).join('');
  content.querySelectorAll('[data-save-sec]').forEach((b) => {
    b.addEventListener('click', async () => {
      const sec = b.dataset.saveSec;
      try {
        const parsed = JSON.parse(document.getElementById(`sec-${sec}`).value);
        await callEndpoint('updateSettings', { section: sec, value: parsed });
        toast(`${sec} ذخیره شد`);
      } catch (e) {
        toast(`خطا: ${e.message}`);
      }
    });
  });
}

async function renderBackups() {
  const data = await callEndpoint('triggerBackup', { listOnly: true });
  content.innerHTML = `
    <div class="card row-between">
      <div>
        <strong>پشتیبان منطقی JSON</strong>
        <div class="muted">ارسال مستقیم به چت تلگرام مالک از طریق InputFile</div>
      </div>
      <button class="btn" id="mk-backup">ارسال پشتیبان فوری</button>
    </div>
    <div class="card">
      ${data.backups.length ? data.backups.map((b) => `
        <div class="list-item row-between">
          <div>
            <strong>#${b.id} · ${esc(b.status)}</strong>
            <div class="muted">${fmt(b.bytes)} بایت · ${esc(b.triggeredBy)}</div>
          </div>
          <span class="mono muted">${esc((b.sha256 ?? '').slice(0, 12))}</span>
        </div>
      `).join('') : '<div class="empty">هنوز پشتیبانی ثبت نشده.</div>'}
    </div>
  `;
  document.getElementById('mk-backup').addEventListener('click', async () => {
    await callEndpoint('triggerBackup', {});
    toast('پشتیبان در صف ارسال قرار گرفت');
    renderBackups();
  });
}

async function renderAudit() {
  const data = await callEndpoint('getAuditLogs', { limit: 40 });
  content.innerHTML = `
    <div class="card">
      <strong>گزارش ممیزی (Audit Log)</strong>
      ${data.auditLogs.length ? data.auditLogs.map((l) => `
        <div class="list-item">
          <div class="row-between">
            <span class="mono"><strong>${esc(l.action)}</strong></span>
            <span class="muted">${esc(l.actorRole ?? '')} · ${l.actorTgId ?? ''}</span>
          </div>
          <div class="muted mono">${esc(l.targetType ?? '')}:${esc(l.targetId ?? '')}</div>
        </div>
      `).join('') : '<div class="empty">رکوردی وجود ندارد.</div>'}
    </div>
  `;
}

async function renderTab() {
  content.innerHTML = '<div class="card empty">در حال بارگذاری…</div>';
  try {
    if (activeTab === 'dashboard') await renderDashboard();
    else if (activeTab === 'users') await renderUsers();
    else if (activeTab === 'reports') await renderReports();
    else if (activeTab === 'broadcasts') await renderBroadcasts();
    else if (activeTab === 'economy') await renderEconomy();
    else if (activeTab === 'withdrawals') await renderWithdrawals();
    else if (activeTab === 'settings') await renderSettings();
    else if (activeTab === 'backups') await renderBackups();
    else if (activeTab === 'audit') await renderAudit();
  } catch (e) {
    roleEl.textContent = 'عدم دسترسی';
    content.innerHTML = `<div class="card empty">⚠️ ${esc(e.message)}</div>`;
  }
}

renderTab();
