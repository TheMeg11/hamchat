// Queues that need a decision: reports, tickets, withdrawals, payments, bans.
import {
  ago, callEndpoint, can, clip, dateTime, html, icon, num, PAYMENT_STATUS, raw, REASONS, reasonText, REFUND_STATUS, REPORT_STATUS, session, TICKET_STATUS, WITHDRAW_STATUS,
} from '../core.js';
import {
  avatar, badge, cell, changed, definePage, empty, formSheet, group, kv, listPage, moneySheet, open, run, section, sheet,
} from '../ui.js';
import { bubbles, mediaActions, mediaList } from '../media.js';
import { amount, unbanSheet } from './users.js';

definePage('work', {
  title: 'رسیدگی',
  async render(view) {
    const b = session.badges;
    const row = (ic, tone, title, page, count, when, extra = {}) => when && cell({ icon: ic, tone, title, value: count ? num(count) : null, act: 'open', data: { page, ...extra } });
    view.set(html`
      ${group('منتظر تصمیم', [
        row('flag', 'red', 'گزارش‌های کاربران', 'reports', b.reports, can('reports.view')),
        row('support', 'blue', 'پشتیبانی', 'support', b.support, can('support.view')),
        row('bank', 'green', 'درخواست‌های برداشت', 'withdrawals', b.withdrawals, can('withdrawals.manage')),
        row('undo', 'orange', 'پرداخت و بازگشت Stars', 'payments', b.payments, can('payments.view')),
      ])}
      ${group('نظارت', [
        row('image', 'blue', 'بررسی پروفایل‌ها', 'profiles', b.profiles, can('moderation.manage')),
        row('alert', 'orange', 'مشکوک به اسپم', 'spam', b.spam, can('moderation.manage')),
        row('ban', 'gray', 'مسدودهای فعال', 'bans', 0, can('users.ban')),
        row('shield', 'violet', 'تخلف‌های ثبت‌شده', 'violations', 0, can('moderation.manage')),
      ])}`);
  },
});

// -------------------------------------------------------------- reports ----
definePage('reports', {
  title: 'گزارش‌ها',
  render: (view) => listPage(view, {
    segments: [['pending', 'در انتظار'], ['banned', 'مسدود'], ['warned', 'اخطار'], ['dismissed', 'رد شده'], ['all', 'همه']],
    fetch: (q) => callEndpoint('getReports', { status: q.segment, page: q.page, limit: 20 }),
    row: (r) => cell({
      avatar: avatar(r.reportedId, r.reported?.displayName), title: r.reported?.displayName || `کاربر #${r.reportedId}`,
      sub: `${reasonText(r.reason)} · ${ago(r.createdAt)}${r.reported?.reportsReceived > 1 ? ` · ${num(r.reported.reportsReceived)} گزارش` : ''}`,
      badge: REPORT_STATUS[r.status], act: 'open', data: { page: 'report', id: r.id },
    }),
    blank: (st) => empty('checkCircle', st.segment === 'pending' ? 'گزارش بازی نیست' : 'موردی نیست'),
  }),
});

const DECISIONS = {
  warn: ['اخطار رسمی', 'alert', 'اخطار برای کاربر ارسال می‌شود.'],
  temp_ban: ['مسدودی ۲۴ ساعته', 'clock', 'کاربر ۲۴ ساعت از ربات کنار گذاشته می‌شود.'],
  perm_ban: ['مسدودی دائمی', 'ban', 'کاربر برای همیشه مسدود می‌شود.'],
  dismiss: ['رد گزارش', 'x', 'گزارش بدون اقدام بسته می‌شود.'],
  false_report: ['گزارش فیک', 'userX', 'برای گزارش‌دهنده گزارش نادرست ثبت می‌شود.'],
};

definePage('report', {
  title: (p) => `گزارش ${num(p.id)}`,
  async render(view, { id }) {
    // Reading the conversation needs its own permission and is audited.
    const d = can('chats.view_reported') ? await callEndpoint('getReportConversation', { reportId: Number(id) }) : null;
    const r = d?.report ?? await findReport(Number(id));
    const people = d?.participants ?? [r.reporter, r.reported].filter(Boolean);
    const person = (uid, sub) => { const p = people.find((x) => x.id === uid); return cell({ avatar: avatar(uid, p?.displayName), title: p?.displayName || `کاربر #${uid}`, sub, ...(can('users.view') ? { act: 'open', data: { page: 'user', id: uid } } : {}) }); };
    view.set(html`
      ${section(null, [person(r.reportedId, 'گزارش‌شده'), person(r.reporterId, 'گزارش‌دهنده')])}
      ${section('گزارش', [
        html`<div class="cell"><span class="cell-label">وضعیت</span><span class="cell-value">${badge(REPORT_STATUS[r.status])}</span></div>`,
        kv('دلیل', REASONS[r.reason] ?? r.reason), kv('زمان', dateTime(r.createdAt)),
        r.moderatorNote && kv('یادداشت ناظر', r.moderatorNote), r.resolvedAt && kv('رسیدگی', dateTime(r.resolvedAt)),
      ])}
      ${r.status === 'pending' && can('reports.resolve') ? section('تصمیم', Object.entries(DECISIONS).map(([key, [title, ic, sub]]) => cell({ icon: ic, tone: { warn: 'orange', temp_ban: 'red', perm_ban: 'red', dismiss: 'gray', false_report: 'violet' }[key], title, sub, act: 'decide', data: { key }, danger: key === 'perm_ban', lines: 2 }))) : ''}
      ${!d ? html`<div class="notice">${icon('lock')}<span>نقش شما اجازه دیدن متن گفتگو را ندارد.</span></div>`
        : d.messages.length ? html`<div class="group-head"><h3>${d.kind === 'chat' ? 'گفتگو تا لحظه گزارش' : 'پیام گزارش‌شده'}</h3></div>${bubbles(d.messages, d.participants, r.reporterId)}`
          : d.kind === 'profile' ? '' : empty('messages', 'پیامی ذخیره نشده')}
      ${d?.kind === 'profile' && d.profile ? section('پروفایل گزارش‌شده', [
        d.profile.mediaHidden && html`<div class="cell">بعد از چند گزارش، عکس و ویدیو از دید بقیه پنهان شده است. رد کردن همه گزارش‌ها دوباره نمایشش می‌دهد.</div>`,
        html`<div class="cell prewrap">${d.profile.bio || 'بیو ندارد'}</div>`,
        ...mediaList(d.profile.media),
      ]) : ''}`);
    Object.assign(view.actions, mediaActions, {
      decide: ({ key }) => formSheet({
        title: DECISIONS[key][0], intro: html`<p class="lead">${DECISIONS[key][2]}</p>`, danger: key.endsWith('ban'), submit: DECISIONS[key][0],
        fields: [{ name: 'note', label: 'یادداشت داخلی (اختیاری)', type: 'textarea', rows: 2, max: 1000 }],
        onSubmit: async (v) => { await callEndpoint('decideReport', { reportId: Number(id), action: key, note: v.note }); await changed(`ثبت شد: ${DECISIONS[key][0]}`); },
      }),
    });
  },
});
async function findReport(id) {
  for (let page = 1; page <= 10; page += 1) {
    const data = await callEndpoint('getReports', { status: 'all', page, limit: 50 });
    const found = data.items.find((r) => r.id === id);
    if (found) return found;
    if (page * 50 >= data.total) break;
  }
  return { id, status: 'dismissed', reason: '—' };
}

// -------------------------------------------------------------- support ----
definePage('support', {
  title: 'پشتیبانی',
  render: (view) => listPage(view, {
    segments: [['open', 'باز'], ['answered', 'پاسخ داده'], ['closed', 'بسته'], ['all', 'همه']],
    filters: [{ key: 'kind', options: [['all', 'همه موضوع‌ها'], ['general', 'عمومی'], ['payment', 'پرداخت']] }],
    fetch: (q) => callEndpoint('getSupport', { status: q.segment, kind: q.kind, page: q.page }),
    row: (t) => cell({ avatar: avatar(t.userId, t.userName), title: t.userName || t.userPublicId || `کاربر #${t.userId}`, sub: `${t.kind === 'payment' ? 'پرداخت · ' : ''}${clip(t.lastBody || t.subject, 70)}`, value: ago(t.updatedAt), badge: view.list.segment === 'all' ? TICKET_STATUS[t.status] : null, act: 'open', data: { page: 'ticket', id: t.id }, chevron: false }),
    blank: (st) => empty('support', st.segment === 'open' ? 'تیکت بازی نیست' : 'موردی نیست'),
  }),
});
definePage('ticket', {
  title: (p) => `تیکت ${num(p.id)}`,
  async render(view, { id }) {
    const d = await callEndpoint('getSupport', { ticketId: Number(id) });
    const messages = d.messages.map((m) => ({ id: m.id, senderId: m.senderRole === 'admin' ? 0 : d.ticket.userId, msgType: 'text', text: m.body, createdAt: m.createdAt }));
    view.set(html`
      ${section(null, [
        cell({ avatar: avatar(d.ticket.userId, d.user?.displayName), title: d.user?.displayName || 'کاربر حذف‌شده', sub: `${d.ticket.kind === 'payment' ? 'موضوع: پرداخت' : 'موضوع: عمومی'} · ${dateTime(d.ticket.createdAt)}`, badge: TICKET_STATUS[d.ticket.status], ...(d.user && can('users.view') ? { act: 'open', data: { page: 'user', id: d.user.id } } : {}) }),
      ])}
      ${d.user?.botBlocked ? html`<div class="notice notice-warn">${icon('alert')}<span>کاربر ربات را بسته است؛ پاسخ به او نمی‌رسد.</span></div>` : ''}
      ${bubbles(messages, [{ id: 0, displayName: 'پشتیبانی' }, { id: d.ticket.userId, displayName: d.user?.displayName || 'کاربر' }], 0)}
      ${d.ticket.status !== 'closed' && can('support.reply') ? html`<button class="btn" data-act="reply">${icon('send')} پاسخ</button>` : ''}`);
    view.actions.reply = () => formSheet({
      title: 'پاسخ به کاربر', submit: 'ارسال پاسخ',
      fields: [{ name: 'body', label: 'متن پاسخ', type: 'textarea', rows: 5, required: true, max: 2000 }, { name: 'close', label: 'بستن تیکت پس از پاسخ', type: 'toggle', value: true }],
      onSubmit: async (v) => { await callEndpoint('replySupport', { ticketId: Number(id), ...v }); await changed('پاسخ ارسال شد'); },
    });
  },
});

// ---------------------------------------------------------- withdrawals ----
definePage('withdrawals', {
  title: 'برداشت‌ها',
  render: (view) => listPage(view, {
    segments: [['pending', 'در انتظار'], ['paid', 'پرداخت شد'], ['rejected', 'رد شد'], ['all', 'همه']],
    fetch: (q) => callEndpoint('getWithdrawals', { status: q.segment, page: q.page }),
    row: (w, i) => cell({ avatar: avatar(w.userId, w.user?.displayName), title: `${num(w.amountToman)} تومان`, sub: `${w.user?.displayName || `کاربر #${w.userId}`} · ${ago(w.createdAt)}`, badge: WITHDRAW_STATUS[w.status], act: 'withdraw', data: { i } }),
    blank: () => empty('bank', 'درخواستی نیست'),
    actions: { withdraw: ({ i }) => withdrawSheet(view.items[Number(i)]) },
  }),
});
function withdrawSheet(w) {
  const kind = { card: 'شماره کارت', iban: 'شماره شبا', sheba: 'شماره شبا' }[w.destType] ?? 'مقصد';
  const s = sheet({
    title: 'درخواست برداشت',
    body: html`${amount(num(w.amountToman), 'تومان')}${section(null, [
      kv('کاربر', w.user?.displayName || `#${w.userId}`),
      html`<div class="cell" data-dest><span class="cell-label">${kind}</span><span class="cell-value strong" dir="ltr">${w.destMasked}</span></div>`,
      cell({ icon: 'eye', tone: 'blue', title: 'نمایش کامل شماره', sub: 'در گزارش عملیات ثبت می‌شود', act: 'reveal', chevron: false }),
      kv('ثبت', dateTime(w.createdAt)), w.handledAt && kv('رسیدگی', dateTime(w.handledAt)), w.trackingCode && kv('کد پیگیری', w.trackingCode, { ltr: true, copy: w.trackingCode }), w.adminNote && kv('توضیح', w.adminNote),
    ])}`,
    foot: w.status === 'pending' ? html`<div class="btn-row"><button class="btn btn-soft btn-danger" data-act="reject">رد درخواست</button><button class="btn" data-act="pay">پرداخت شد</button></div>` : null,
    actions: {
      reveal: (_d, button) => run(button, async () => {
        const res = await callEndpoint('getWithdrawals', { revealId: w.id });
        s.el.querySelector('[data-dest]').outerHTML = kv(kind, res.destFull, { ltr: true, copy: res.destFull }).value;
        button.remove();
      }),
      pay: () => { s.close(); decide(w, 'pay'); },
      reject: () => { s.close(); decide(w, 'reject'); },
    },
  });
}
function decide(w, action) {
  const pay = action === 'pay';
  moneySheet({
    title: pay ? 'ثبت پرداخت برداشت' : 'رد درخواست برداشت',
    intro: html`<p class="lead">${pay ? 'اول مبلغ را به حساب کاربر واریز کنید، بعد اینجا ثبت کنید. ربات خودش پولی واریز نمی‌کند.' : 'مبلغ به کیف پول دعوت کاربر برمی‌گردد.'}</p>`,
    fields: pay ? [{ name: 'trackingCode', label: 'کد پیگیری بانکی (اختیاری)', max: 64, dir: 'ltr' }] : [],
    call: (v, extra) => callEndpoint('decideWithdrawal', { requestId: w.id, action, ...v, ...extra }),
    summary: (p, v) => html`${amount(num(p.amountToman), pay ? 'تومان، پرداخت‌شده' : 'تومان، برگشت به کیف پول')}${section(null, [kv('کاربر', p.user?.displayName || `#${w.userId}`), kv('مقصد', p.destMasked, { ltr: true }), pay && v.trackingCode && kv('کد پیگیری', v.trackingCode, { ltr: true })])}`,
    finalLabel: pay ? 'تأیید پرداخت' : 'رد درخواست', danger: !pay, done: () => (pay ? 'پرداخت ثبت شد' : 'درخواست رد شد'),
  });
}

// ------------------------------------------------------------- payments ----
const needsReview = (p) => p.refundAmbiguous || p.coinAdjustment === 'manual_review' || p.commissionAdjustment === 'manual_review';
definePage('payments', {
  title: 'پرداخت‌های Stars',
  render: (view) => listPage(view, {
    segments: [['payments', 'پرداخت‌ها'], ['refunds', 'بازگشت‌ها', session.badges.payments]],
    search: 'شناسه کاربر یا شناسه پرداخت',
    filters: [
      { key: 'status', options: [['all', 'همه'], ['succeeded', 'موفق'], ['refunded', 'بازگشت خورده']], when: (st) => st.segment !== 'refunds' },
      { key: 'review', options: [['all', 'همه'], ['review', 'نیازمند بررسی دستی']], when: (st) => st.segment === 'refunds' },
    ],
    fetch: (q) => callEndpoint('getPayments', { tab: q.segment, page: q.page, q: q.q, status: q.segment === 'refunds' ? q.review : q.status }),
    row: (p, i) => cell({ avatar: avatar(p.userId, p.userName), title: `${num(p.amount)} Stars`, sub: `${p.userName || `کاربر #${p.userId}`} · ${ago(p.refundRequestedAt ?? p.createdAt)}`, badge: needsReview(p) ? ['بررسی دستی', 'bad'] : p.refundId ? REFUND_STATUS[p.refundStatus] : p.status === 'succeeded' && p.deliveryStatus === 'failed' ? ['تحویل نشده', 'bad'] : PAYMENT_STATUS[p.status], act: 'payment', data: { i } }),
    blank: () => empty('star', 'پرداختی پیدا نشد'),
    actions: { payment: ({ i }) => paymentSheet(view.items[Number(i)], view.data.canRefund) },
  }),
});
function paymentSheet(p, canRefund) {
  const adjust = { manual_review: 'نیازمند بررسی دستی', completed: 'انجام شد', not_applicable: 'لازم نیست', pending: 'در انتظار', none: 'لازم نیست' };
  const refundable = canRefund && p.status === 'succeeded' && !p.refundAmbiguous;
  const s = sheet({
    title: 'جزئیات پرداخت',
    body: html`${amount(num(p.amount), `Stars برای ${p.coins ? `${num(p.coins)} سکه` : p.packageId}`)}
      ${needsReview(p) ? html`<div class="notice notice-bad">${icon('alert')}<span>نتیجه این بازگشت کامل روشن نیست. پیش از هر اقدام، تراکنش‌های Stars ربات و موجودی کاربر را بررسی کنید.</span></div>` : ''}
      ${section(null, [
        can('users.view') ? cell({ avatar: avatar(p.userId, p.userName), title: p.userName || `کاربر #${p.userId}`, sub: p.userPublicId, act: 'profile' }) : kv('کاربر', p.userName),
        kv('وضعیت', badge(PAYMENT_STATUS[p.status])), kv('تحویل', badge(p.deliveryStatus === 'delivered' || !p.deliveryStatus ? ['تحویل شد', 'good'] : p.status === 'refunded' ? ['لغو شد', 'mute'] : ['تحویل نشده', 'bad'])), kv('زمان', dateTime(p.createdAt)), kv('شناسه تراکنش', clip(p.chargeId, 26), { ltr: true, copy: p.chargeId }),
      ])}
      ${p.refundId ? section('بازگشت', [
        kv('وضعیت', badge(REFUND_STATUS[p.refundStatus])), kv('دلیل', p.refundReason ?? '—'), kv('زمان', dateTime(p.refundRequestedAt)),
        kv('کسر سکه', adjust[p.coinAdjustment] ?? p.coinAdjustment ?? '—'), kv('کسر پورسانت', adjust[p.commissionAdjustment] ?? p.commissionAdjustment ?? '—'), p.refundError && kv('خطا', p.refundError),
      ]) : ''}`,
    foot: refundable ? html`<button class="btn btn-soft btn-danger" data-act="refund">${icon('undo')} بازگشت Stars</button>` : null,
    actions: {
      profile: () => { s.close(); open('user', { id: p.userId }); },
      refund: () => { s.close(); refund(p); },
    },
  });
}
function refund(p) {
  moneySheet({
    title: 'بازگشت Stars',
    intro: html`<p class="lead">Stars از موجودی ربات به خریدار برمی‌گردد و سکه‌های این خرید کسر می‌شود. این کار برگشت‌پذیر نیست.</p>`,
    call: (v, extra) => callEndpoint('refundPayment', { paymentId: p.id, ...v, ...extra }),
    summary: (r) => html`${amount(num(r.payment.amount), 'Stars به خریدار برمی‌گردد')}
      ${r.coinsRecoverable ? '' : html`<div class="notice notice-warn">${icon('alert')}<span>کاربر بخشی از سکه‌ها را خرج کرده است. Stars برمی‌گردد ولی کسر سکه به بررسی دستی می‌رود.</span></div>`}
      ${section(null, [kv('خریدار', r.payer.displayName || r.payer.publicId), r.reversesCoins && kv('سکه قابل کسر', num(r.payment.coins)), r.recipient && kv('موجودی گیرنده', num(r.recipient.coinBalance)), kv('تاریخ خرید', dateTime(r.payment.createdAt)), r.previousAttempts > 0 && kv('تلاش‌های قبلی', num(r.previousAttempts))])}`,
    finalLabel: 'بازگشت Stars', done: (r) => (r.duplicate ? 'این بازگشت قبلاً انجام شده بود' : r.coinAdjustment === 'manual_review' ? 'Stars برگشت؛ کسر سکه نیاز به بررسی دستی دارد' : 'Stars به خریدار برگشت'),
  });
}

// ------------------------------------------------------ bans, violations ----
definePage('bans', {
  title: 'مسدودهای فعال',
  render: (view) => listPage(view, {
    search: 'نام کاربر',
    fetch: (q) => callEndpoint('getModeration', { tab: 'bans', page: q.page, q: q.q }),
    row: (b, i) => cell({ avatar: avatar(b.userId, b.userName), title: b.userName || `کاربر #${b.userId}`, sub: `${reasonText(b.reason)} · ${b.expiresAt ? `تا ${dateTime(b.expiresAt)}` : 'دائمی'}`, act: 'ban-row', data: { i }, lines: 2 }),
    blank: () => empty('checkCircle', 'کسی مسدود نیست'),
    actions: { 'ban-row': ({ i }) => {
      const b = view.items[Number(i)];
      const s = sheet({
        title: b.userName || `کاربر #${b.userId}`, body: section(null, [kv('دلیل', reasonText(b.reason)), kv('شروع', dateTime(b.createdAt)), kv('پایان', b.expiresAt ? dateTime(b.expiresAt) : 'دائمی'), kv('مسدودکننده', b.createdById ? String(b.createdById) : 'خودکار', { ltr: Boolean(b.createdById) })]),
        foot: html`<div class="btn-row">${can('users.view') ? html`<button class="btn btn-soft" data-act="profile">پروفایل</button>` : ''}<button class="btn" data-act="unban">رفع مسدودی</button></div>`,
        actions: { profile: () => { s.close(); open('user', { id: b.userId }); }, unban: () => { s.close(); unbanSheet({ id: b.userId, displayName: b.userName }); } },
      });
    } },
  }),
});
const review = (userId, input) => callEndpoint('reviewProfile', { userId, action: 'review', ...input });
definePage('profiles', {
  title: 'بررسی پروفایل‌ها',
  render: (view) => listPage(view, {
    search: 'نام کاربر',
    fetch: (q) => callEndpoint('getModeration', { tab: 'profiles', page: q.page, q: q.q, pageSize: 20 }),
    row: (p, i) => cell({ avatar: avatar(p.userId, p.userName), title: p.userName || `کاربر #${p.userId}`, sub: [p.media.length && `${num(p.media.length)} عکس یا ویدیو`, p.bio && 'درباره من'].filter(Boolean).join(' · '), act: 'review', data: { i } }),
    blank: () => empty('checkCircle', 'پروفایلی منتظر بررسی نیست'),
    actions: { review: ({ i }) => reviewSheet(view.items[Number(i)]) },
  }),
});
// Every item gets its own answer; what is left out stays under review.
function reviewSheet(p) {
  const canSee = can('chats.view_reported');
  const choice = (name) => html`<div class="choices">${[['', 'بعداً'], ['ok', 'تأیید'], ['no', 'رد']].map(([value, label]) => html`<label class="choice"><input type="radio" name="${name}" value="${value}" ${value ? '' : raw('checked')}><span>${label}</span></label>`)}</div>`;
  const s = sheet({
    title: p.userName || `کاربر #${p.userId}`,
    body: html`${canSee ? '' : html`<div class="notice">${icon('lock')}<span>نقش شما اجازه دیدن عکس و ویدیو را ندارد.</span></div>`}
      ${canSee ? p.media.map((m) => section(null, [...mediaList([m]), html`<div class="cell">${choice(`m${m.id}`)}</div>`])) : ''}
      ${p.bio ? section('درباره من', [html`<div class="cell prewrap" dir="auto">${p.bio}</div>`, html`<div class="cell">${choice('bio')}</div>`]) : ''}`,
    foot: html`<div class="btn-row"><button class="btn btn-soft" data-act="all">تأیید همه</button><button class="btn" data-act="save">ثبت</button></div>`,
    actions: {
      ...mediaActions,
      all: (_d, button) => run(button, () => send(canSee ? p.media.map((m) => ({ id: m.id, ok: true })) : [], p.bio ? { ok: true, text: p.bio } : null)),
      save: (_d, button) => run(button, () => {
        const picked = (name) => s.el.querySelector(`[name="${name}"]:checked`)?.value;
        const media = canSee ? p.media.filter((m) => picked(`m${m.id}`)).map((m) => ({ id: m.id, ok: picked(`m${m.id}`) === 'ok' })) : [];
        const bio = p.bio && picked('bio') ? { ok: picked('bio') === 'ok', text: p.bio } : null;
        if (!media.length && !bio) { s.error('برای حداقل یک مورد، تأیید یا رد را انتخاب کنید.'); return null; }
        return send(media, bio);
      }),
    },
  });
  async function send(media, bio) {
    try {
      const r = await review(p.userId, { media, bio });
      s.close();
      await changed(r.skipped ? 'ثبت شد؛ بعضی موارد در این فاصله تغییر کرده بودند' : 'بررسی ثبت شد');
    } catch (error) { s.error(error.message); }
  }
}

const SPAM_LEVELS = { 2: ['کند شده', 'info'], 3: ['متوقف', 'warn'], 4: ['نیاز به بررسی', 'bad'] };
const SPAM_RULES = { flood: 'پیام‌های پشت سر هم', repeat: 'متن تکراری', strangers: 'پیام به افراد زیاد', contact: 'لینک، آیدی یا شماره' };
definePage('spam', {
  title: 'مشکوک به اسپم',
  render: (view) => listPage(view, {
    search: 'نام کاربر',
    fetch: (q) => callEndpoint('getModeration', { tab: 'spam', page: q.page, q: q.q }),
    row: (x, i) => cell({ avatar: avatar(x.userId, x.userName), title: x.userName || `کاربر #${x.userId}`, sub: `${SPAM_RULES[x.rule] ?? x.rule} · ${num(x.score)} امتیاز · ${ago(x.createdAt)}`, badge: SPAM_LEVELS[x.level], act: 'spam', data: { i }, lines: 2, chevron: false }),
    blank: () => empty('checkCircle', 'مورد مشکوکی نیست'),
    actions: { spam: ({ i }) => {
      const x = view.items[Number(i)];
      const s = sheet({
        title: x.userName || `کاربر #${x.userId}`,
        body: section(null, [kv('وضعیت', badge(SPAM_LEVELS[x.level])), kv('آخرین مورد', SPAM_RULES[x.rule] ?? x.rule), kv('امتیاز', num(x.score)), x.restrictedUntil && kv('توقف تا', dateTime(x.restrictedUntil))], { foot: 'این بخش خودش کسی را مسدود نمی‌کند. برای مسدود کردن از پروفایل کاربر استفاده کنید.' }),
        foot: html`<div class="btn-row">${can('users.view') ? html`<button class="btn btn-soft" data-act="profile">پروفایل</button>` : ''}<button class="btn" data-act="clear">مشکلی نیست</button></div>`,
        actions: {
          profile: () => { s.close(); open('user', { id: x.userId }); },
          clear: (_d, button) => run(button, async () => { try { await callEndpoint('reviewProfile', { userId: x.userId, action: 'clear_spam' }); s.close(); await changed('امتیاز اسپم صفر شد'); } catch (error) { s.error(error.message); } }),
        },
      });
    } },
  }),
});
definePage('violations', {
  title: 'تخلف‌های ثبت‌شده',
  render: (view) => listPage(view, {
    search: 'نام کاربر',
    fetch: (q) => callEndpoint('getModeration', { tab: 'violations', page: q.page, q: q.q }),
    row: (v) => cell({ avatar: avatar(v.userId, v.userName), title: v.userName || `کاربر #${v.userId}`, sub: `${reasonText(v.kind)}: ${clip(v.snippet || v.matched, 80)} · ${ago(v.createdAt)}`, lines: 2, ...(can('users.view') ? { act: 'open', data: { page: 'user', id: v.userId } } : {}) }),
    blank: () => empty('shield', 'تخلفی ثبت نشده'),
  }),
});
