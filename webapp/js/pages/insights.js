// Read-only views: analytics, economy, ledger, audit trail; plus system health.
import {
  ago, AUDIT_RESULT, auditText, callEndpoint, can, clip, compact, dateTime, duration, html, icon, num, percent, ROLES, signed, txText,
} from '../core.js';
import { avatar, badge, barChart, cell, changed, chips, confirmSheet, definePage, empty, group, kv, listPage, menu, open, section, sheet, stat } from '../ui.js';

const DAYS = [['7', '۷ روز'], ['30', '۳۰ روز'], ['90', '۹۰ روز']];
definePage('analytics', {
  title: 'تحلیل عملکرد',
  async render(view) {
    view.days ??= '30';
    const d = await callEndpoint('getAnalytics', { days: Number(view.days) });
    const { acquisition: a, activity: v, matchmaking: m, economy: e, reliability: r, funnel: f, advertising: ad } = d;
    const map = new Map(a.daily.map((x) => [x.day, x.registrations]));
    const days = Array.from({ length: Number(view.days) }, (_, i) => new Date(Date.now() - (Number(view.days) - 1 - i) * 86400000).toISOString().slice(0, 10));
    const series = days.map((day) => map.get(day) ?? 0);
    const label = (day) => new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`));
    const mean = (key) => { const rows = d.retention.filter((x) => x[key] !== null); const n = rows.reduce((s, x) => s + x.cohort, 0); return n ? rows.reduce((s, x) => s + x[key] * x.cohort, 0) / n : null; };
    const step = (title, n, of) => kv(title, of ? `${num(n)} (${percent(n / of)})` : num(n));
    const toman = (x) => (x === null ? '—' : `${num(x)} تومان`);
    const secs = (x) => (x === null ? '—' : `${num(Math.round(x))} ثانیه`);
    const paint = () => view.set(html`
      ${chips(DAYS, view.days, 'days')}
      <div class="card pad"><div class="chart-head"><b>${num(view.day === undefined ? a.totalRegistrations : series[view.day])} <small>عضو جدید</small></b><span>${view.day === undefined ? `${percent(a.completionRate)} ثبت‌نام کامل` : label(days[view.day])}</span></div>${barChart(series, days.map(label))}</div>
      <div class="stats">${stat('فعال روزانه', compact(v.dau))}${stat('فعال هفتگی', compact(v.wau))}${stat('فعال ماهانه', compact(v.mau))}${stat('با دعوت آمده', num(a.referralRegistrations))}</div>
      ${section('بازگشت کاربران', [kv('پس از ۱ روز', percent(mean('day1'))), kv('پس از ۷ روز', percent(mean('day7'))), kv('پس از ۳۰ روز', percent(mean('day30')))], { foot: 'سهم کاربرانی که درست در روز اول، هفتم یا سی‌ام بعد از آمدن، دوباره از ربات استفاده کرده‌اند. «—» یعنی آن روز هنوز نرسیده یا ثبت نشده است.' })}
      ${section('مسیر کاربران تازه', [
        kv('ربات را باز کرد', num(f.started)), step('ثبت‌نام را کامل کرد', f.completed, f.started), step('همچت جستجو کرد', f.searched, f.completed), step('به همچت رسید', f.matched, f.searched),
        step('با او گفتگو کرد', f.talked, f.matched), step('روز دیگری برگشت', f.returned, f.completed), step('خرید کرد', f.bought, f.completed),
      ], { foot: 'فقط کسانی که در همین بازه برای اولین بار آمده‌اند. درصد هر سطر نسبت به مرحله قبل است؛ برگشت و خرید نسبت به ثبت‌نام کامل.' })}
      ${ad.spentToman || ad.members ? section('تبلیغات', [
        kv('هزینه', `${num(ad.spentToman)} تومان`), kv('عضو تازه از لینک‌های پولی', num(ad.members)), kv('هزینه هر عضو', toman(ad.costPerMember)), kv('هزینه هر خریدار', toman(ad.costPerBuyer)),
      ]) : ''}
      ${section('جفت‌یابی', [kv('جستجو', num(m.searchesStarted)), kv('جفت موفق', `${num(m.successfulMatches)} (${percent(m.matchSuccessRate)})`), kv('لغو یا منقضی', num(m.cancelledSearches + m.expiredSearches)), kv('میانه انتظار', secs(m.medianWaitingSeconds)), kv('میانگین انتظار', secs(m.averageWaitingSeconds))])}
      ${section('اقتصاد', [kv('خرید موفق', num(e.successfulPurchases)), kv('درآمد خالص', `${num(e.netStars)} Stars`), kv('بازگشت', `${num(e.refundStars)} Stars در ${num(e.refundCount)} مورد`), kv('سکه توزیع‌شده', num(e.coinIssuance)), kv('سکه مصرف‌شده', num(e.coinConsumption))])}
      ${section('پایداری', [kv('وظیفه ناموفق', num(r.failedTasks)), kv('پخش ناموفق', num(r.broadcastFailures)), kv('پیام با نتیجه نامشخص', num(r.ambiguousOutboxRecords)), kv('خطای تلگرام یا پایگاه داده', num(r.telegramApiOrDatabaseErrors))])}`);
    view.actions.days = (x) => { view.days = x.key; view.day = undefined; return view.reload({ quiet: true }); };
    view.actions['chart-tip'] = (x) => { view.day = view.day === Number(x.i) ? undefined : Number(x.i); paint(); };
    paint();
  },
});

definePage('economy', {
  title: 'سلامت اقتصاد',
  async render(view) {
    const d = await callEndpoint('getEconomyHealth');
    const person = (u, value) => cell({ avatar: avatar(u.id, u.displayName), title: u.displayName || u.publicId, value, ...(can('users.view') ? { act: 'open', data: { page: 'user', id: u.id } } : {}) });
    view.set(html`
      <div class="stats">${stat('سکه در گردش', compact(d.circulatingCoins))}${stat('بدهی کیف پول دعوت', compact(d.refLiabilityToman), 'تومان')}${stat('Stars این ماه', compact(d.stars30d), `${num(d.payments30d)} پرداخت`)}${stat('سکه فروخته‌شده', compact(d.coinsSold30d), '۳۰ روز گذشته')}</div>
      ${group('جریان سکه در ۳۰ روز', d.flows30d.map((f) => cell({ title: txText(f.txType), sub: `${num(f.count)} تراکنش`, value: html`<span dir="ltr" class="${f.sumAmount > 0 ? 'up' : 'down'}">${signed(f.sumAmount)}</span>` })))}
      ${group('بیشترین موجودی', d.topHolders.map((u) => person(u, `${num(u.value)} سکه`)))}
      ${group('بیشترین دعوت', d.topReferrers.map((u) => person(u, `${num(u.value)} نفر`)))}`);
  },
});

definePage('ledger', {
  title: 'دفتر تراکنش‌ها',
  render: (view) => listPage(view, {
    segments: [['coins', 'سکه'], ['wallet', 'کیف پول دعوت'], ['gifts', 'هدیه‌ها']],
    search: 'شناسه یا آیدی کاربر',
    filters: [{ key: 'coinType', when: (st) => st.segment === 'coins', options: [['', 'همه'], ...['admin_adjust', 'star_purchase', 'message_cost', 'daily_bonus', 'referral_reward', 'registration_bonus', 'shop_purchase', 'star_refund_reversal'].map((k) => [k, txText(k)])] }],
    fetch: (q) => callEndpoint('getLedger', { kind: q.segment, page: q.page, q: q.q, txType: q.segment === 'coins' ? q.coinType : '' }),
    row: (t) => {
      const gift = view.list.segment === 'gifts';
      return cell({
        avatar: avatar(t.userId, t.userName), title: t.userName || `کاربر #${t.userId}`, sub: `${gift ? `هدیه ${t.txType}` : txText(t.txType)} · ${ago(t.createdAt)}${!gift && t.note ? ` · ${clip(t.note, 50)}` : ''}`, lines: 2,
        value: gift ? num(t.amount) : html`<span dir="ltr" class="${t.amount > 0 ? 'up' : 'down'}">${signed(t.amount)}</span>`, chevron: false,
        ...(can('users.view') ? { act: 'open', data: { page: 'user', id: t.userId } } : {}),
      });
    },
    blank: () => empty('book', 'تراکنشی پیدا نشد'),
  }),
});

const SCOPES = [['', 'همه'], ['users.', 'کاربران'], ['chats.', 'گفتگوها'], ['reports.', 'گزارش‌ها'], ['payments.', 'بازگشت'], ['withdrawals.', 'برداشت'], ['settings.', 'تنظیمات'], ['admins.', 'مدیران'], ['broadcast.', 'پخش'], ['ads.', 'تبلیغات'], ['store.', 'فروشگاه'], ['moderation.', 'نظارت'], ['system.', 'سیستم']];
const SECURITY = { admin_added: 'افزودن مدیر', admin_removed: 'حذف مدیر', unauthorized_endpoint: 'تلاش ورود بدون مجوز', telegram_api_error: 'خطای تلگرام', database_error: 'خطای پایگاه داده', runtime_error: 'خطای برنامه' };
const FAILURE = { temporary: 'خطای موقت', rate_limit: 'محدودیت سرعت', permanent: 'خطای قطعی' };
const AREA = { telegram: 'تلگرام', database: 'پایگاه داده', network: 'شبکه', code: 'برنامه' };
const ISSUE = { verification: 'پرداخت نامعتبر', duplicate: 'پرداخت تکراری', delivery: 'تحویل نشده', failed: 'پرداخت ناموفق', ambiguous: 'نتیجه نامشخص' };
const shown = (value) => (value === undefined || value === null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value));
definePage('audit', {
  title: 'گزارش عملیات',
  render: (view) => listPage(view, {
    segments: [['actions', 'عملیات'], ['security', 'امنیت']],
    filters: [{ key: 'scope', options: SCOPES, when: (st) => st.segment === 'actions' }, { key: 'result', options: [['', 'همه نتیجه‌ها'], ['failed', 'ناموفق'], ['denied', 'بدون دسترسی'], ['started', 'شروع‌ها']], when: (st) => st.segment === 'actions' }],
    fetch: (q) => callEndpoint('getAuditLogs', { tab: q.segment, scope: q.segment === 'actions' ? q.scope : '', result: q.segment === 'actions' ? q.result : '', page: q.page }),
    row: (l, i) => cell({ avatar: avatar(l.actorTgId, l.actorName), title: SECURITY[l.action] ?? auditText(l.action), sub: `${l.actorName || l.actorTgId || 'سیستم'}${l.targetId ? ` · ${{ user: 'کاربر', report: 'گزارش', chat: 'گفتگو', withdrawal: 'برداشت' }[l.targetType] ?? l.targetType} ${l.targetId}` : ''} · ${ago(l.createdAt)}`, badge: l.result && l.result !== 'ok' ? AUDIT_RESULT[l.result] : l.severity === 'error' ? ['خطا', 'bad'] : l.severity === 'warn' ? ['مهم', 'warn'] : null, act: 'entry', data: { i }, chevron: false }),
    blank: () => empty('history', 'رکوردی نیست'),
    actions: { entry: ({ i }) => {
      const l = view.items[Number(i)];
      const s = sheet({
        title: SECURITY[l.action] ?? auditText(l.action),
        body: html`${section(null, [kv('انجام‌دهنده', l.actorName || (l.actorTgId ? String(l.actorTgId) : 'سیستم')), l.actorRole && kv('نقش', ROLES[l.actorRole] ?? l.actorRole), l.targetId && kv('مورد', `${l.targetType} ${l.targetId}`, { ltr: true }), kv('زمان', dateTime(l.createdAt)), l.result && kv('نتیجه', badge(AUDIT_RESULT[l.result] ?? [l.result, 'mute'])), l.correlationId && kv('شناسه عملیات', l.correlationId, { ltr: true, copy: l.correlationId })])}
          ${l.before || l.after ? section('تغییر', [...new Set([...Object.keys(l.before ?? {}), ...Object.keys(l.after ?? {})])].map((key) => kv(key, `${shown(l.before?.[key])} → ${shown(l.after?.[key])}`, { ltr: true }))) : ''}
          ${l.detail && JSON.stringify(l.detail) !== '{}' ? section('جزئیات', html`<div class="json">${typeof l.detail === 'string' ? l.detail : JSON.stringify(l.detail, null, 2)}</div>`) : ''}`,
        foot: l.targetType === 'user' && Number(l.targetId) && can('users.view') ? html`<button class="btn btn-soft" data-act="target">پروفایل کاربر</button>` : null,
        actions: { target: () => { s.close(); open('user', { id: l.targetId }); } },
      });
    } },
  }),
});

const TASKS = { maintenanceTick: ['نگهداری دوره‌ای', 'جستجوهای منقضی، گفتگوهای رهاشده، پخش‌های در صف'], drainOutbox: ['ارسال پیام‌های در صف', 'تلاش دوباره برای پیام‌های آماده ارسال'], dailyMaintenance: ['نگهداری روزانه', 'پاک کردن پیام‌های قدیمی'], runBroadcast: ['پخش همگانی', ''], sendBackup: ['ارسال پشتیبان', ''] };
const OUTBOX = { pending: ['در انتظار', 'info'], processing: ['در حال ارسال', 'warn'], sending: ['در حال ارسال', 'warn'], sent: ['ارسال شد', 'good'], failed: ['ناموفق', 'bad'], dead_letter: ['ناموفق نهایی', 'bad'], ambiguous: ['نتیجه نامشخص', 'warn'], blocked: ['مسدود', 'mute'], cancelled: ['لغو شد', 'mute'] };
definePage('system', {
  title: 'وضعیت سیستم',
  async render(view) {
    const d = await callEndpoint('getSystem');
    const manage = can('monitoring.manage');
    const unread = d.notifications.filter((n) => !n.read).length;
    const h = d.health;
    // Failed runs older than the latest good one are history, not a present problem.
    const broken = d.lastRuns.filter((r) => r.status === 'failed').length;
    const late = h.oldestWaiting && Date.now() / 1000 - Number(h.oldestWaiting) > 600;
    view.set(html`
      ${broken || late || d.issues.length ? html`<div class="notice notice-bad">${icon('alert')}<span>${[broken && `${num(broken)} وظیفه خودکار در آخرین اجرا ناموفق بود`, late && 'پیام‌هایی بیشتر از ۱۰ دقیقه در صف مانده‌اند', d.issues.length && `${num(d.issues.length)} مشکل پرداخت باز است`].filter(Boolean).join('؛ ')}.</span></div>`
        : html`<div class="notice">${icon('checkCircle')}<span>وظیفه‌ها، صف پیام و پرداخت‌ها مشکل بازی ندارند.</span></div>`}
      <div class="stats">${stat('خطای ۲۴ ساعت', num(h.errorCount), h.calls ? `${percent(h.errorCount / h.calls)} از ${compact(h.calls)} درخواست` : 'تعداد درخواست معلوم نیست')}${stat('در صف ارسال', num(h.waiting), h.oldestWaiting ? `قدیمی‌ترین ${ago(h.oldestWaiting)}` : '')}</div>
      ${group('مشکل‌های پرداخت', d.issues.map((x, i) => cell({ icon: 'star', tone: 'red', title: ISSUE[x.kind] ?? x.kind, sub: `${x.code}${x.amount ? ` · ${num(x.amount)} Stars` : ''} · ${ago(x.createdAt)}`, ...(manage ? { act: 'issue', data: { i }, chevron: false } : {}) })))}
      ${group('خطاهای برنامه در ۲۴ ساعت', h.errors.map((e) => cell({ icon: 'alert', tone: e.temporary ? 'orange' : 'red', title: `${AREA[e.area] ?? e.area}: ${e.code}`, sub: `${e.source} · ${ago(e.lastAt)}${e.temporary ? ' · گذرا' : ''}`, value: num(e.count) })))}
      ${group('اعلان‌ها', [
        ...d.notifications.slice(0, view.all ? 30 : 5).map((n) => cell({ icon: 'bell', tone: n.read ? 'gray' : 'orange', title: n.title, sub: `${clip(n.body, 160)} · ${ago(n.createdAt)}`, lines: 2 })),
        !view.all && d.notifications.length > 5 && cell({ icon: 'more', tone: 'gray', title: 'همه اعلان‌ها', act: 'all' }),
        unread > 0 && cell({ icon: 'check', tone: 'blue', title: `علامت خوانده‌شده برای ${num(unread)} اعلان`, act: 'read', chevron: false }),
      ])}
      ${section('وظیفه‌های خودکار', Object.entries(TASKS).map(([name, [title, sub]]) => {
        const run_ = d.lastRuns.find((r) => r.taskName === name);
        const canRun = manage && ['maintenanceTick', 'drainOutbox', 'dailyMaintenance'].includes(name);
        return cell({ icon: 'refresh', tone: run_?.status === 'failed' ? 'red' : run_ ? 'green' : 'gray', title, sub: run_ ? `${ago(run_.startedAt)} · ${duration(run_.durationMs)}${run_.error ? ` · ${clip(run_.error, 80)}` : ''}` : sub || 'هنوز اجرا نشده', badge: run_?.status === 'failed' ? ['ناموفق', 'bad'] : null, ...(canRun ? { act: 'task', data: { name } } : {}) });
      }), { foot: manage ? 'برای اجرای دستی روی سه مورد اول بزنید.' : null })}
      ${section('صف پیام‌ها', Object.keys(d.outbox).length ? Object.entries(d.outbox).map(([k, v]) => html`<div class="cell"><span class="cell-label">${badge(OUTBOX[k] ?? [k, 'mute'])}</span><span class="cell-value strong">${num(v)}</span></div>`) : html`<div class="cell">صف خالی است</div>`)}
      ${group('پیام‌های مشکل‌دار', d.problems.map((p, i) => cell({ icon: 'mail', tone: 'red', title: `گیرنده ${p.chatId}`, sub: `${FAILURE[p.failureKind] ? `${FAILURE[p.failureKind]} · ` : ''}${p.lastError ? clip(p.lastError, 90) : p.method} · ${ago(p.updatedAt)}`, badge: OUTBOX[p.status], lines: 2, ...(manage ? { act: 'problem', data: { i }, chevron: false } : {}) })))}
      ${group('خطاهای اخیر وظیفه‌ها', d.failedRuns.map((r) => cell({ icon: 'alert', tone: 'red', title: TASKS[r.taskName]?.[0] ?? r.taskName, sub: `${clip(r.error, 160)} · ${ago(r.startedAt)}`, lines: 2 })))}
      ${section('اطلاعات ربات', [d.info.botUsername && kv('ربات', `@${d.info.botUsername}`, { ltr: true }), d.info.webappUrl && kv('آدرس پنل', d.info.webappUrl, { ltr: true, copy: d.info.webappUrl }), kv('نسخه ربات', d.info.botVersion, { ltr: true }), kv('نسخه پایگاه داده', d.info.schemaVersion, { ltr: true })])}`);
    Object.assign(view.actions, {
      all: () => { view.all = true; return view.reload({ quiet: true }); },
      read: async () => { await callEndpoint('manageSystem', { action: 'mark_read' }); await changed('خوانده شد'); },
      task: ({ name }) => confirmSheet({ title: TASKS[name][0], message: `${TASKS[name][1]}. این وظیفه همین حالا اجرا شود؟`, submit: 'اجرا', onConfirm: async () => { await callEndpoint('manageSystem', { action: 'run_task', task: name }); await changed('وظیفه در صف اجرا قرار گرفت'); } }),
      issue: ({ i }) => {
        const x = d.issues[Number(i)];
        menu(ISSUE[x.kind] ?? x.kind, [
          x.userId && can('users.view') && { icon: 'user', tone: 'blue', label: 'پروفایل کاربر', run: () => open('user', { id: x.userId }) },
          { icon: 'check', tone: 'green', label: 'بررسی شد', sub: 'از این فهرست برداشته می‌شود', run: async () => { await callEndpoint('manageSystem', { action: 'resolve_issue', id: x.id }); await changed('بسته شد'); } },
        ]);
      },
      problem: ({ i }) => {
        const p = d.problems[Number(i)];
        menu(`پیام ${num(p.id)}`, [
          p.status !== 'ambiguous' && { icon: 'refresh', tone: 'blue', label: 'ارسال دوباره', run: async () => { await callEndpoint('manageSystem', { action: 'retry_message', id: p.id }); await changed('در صف ارسال قرار گرفت'); } },
          { icon: 'trash', tone: 'red', label: 'حذف از صف', sub: p.status === 'ambiguous' ? 'شاید به کاربر رسیده باشد، پس دوباره ارسال نمی‌شود' : '', danger: true, run: () => confirmSheet({ title: 'حذف پیام از صف', message: 'این پیام دیگر ارسال نمی‌شود.', submit: 'حذف', danger: true, onConfirm: async () => { await callEndpoint('manageSystem', { action: 'dismiss_message', id: p.id }); await changed('حذف شد'); } }) },
        ]);
      },
    });
  },
});
