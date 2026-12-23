import {
  ago, callEndpoint, can, clip, compact, dateOnly, dateTime, GENDER, html, icon, isOwner, LANGS, num, PanelError, PAYMENT_STATUS,
  reasonText, REPORT_STATUS, ROLES, signed, txText, WITHDRAW_STATUS, bytes,
} from '../core.js';
import {
  avatar, back, badge, cell, changed, confirmSheet, definePage, empty, formSheet, group, kv, listPage, menu, moneySheet, section, segmented, stat, toast,
} from '../ui.js';
import { mediaActions, mediaList } from '../media.js';

const STATUS_OPTIONS = [
  ['all', 'همه'], ['online', 'آنلاین'], ['active24h', 'فعال امروز'], ['active7d', 'فعال هفته'], ['new24h', 'جدید امروز'], ['new7d', 'جدید هفته'], ['new30d', 'جدید ماه'],
  ['vip', 'VIP'], ['pinned', 'سنجاق‌شده'], ['banned', 'مسدود'], ['blocked', 'ربات را بسته'], ['incomplete', 'ناتمام'],
];
const SORTS = [['seen', 'آخرین بازدید'], ['newest', 'تازه‌ترین'], ['coins', 'بیشترین سکه'], ['chats', 'بیشترین گفتگو'], ['reports', 'بیشترین گزارش']];

export const userCell = (u, extra = {}) => cell({
  avatar: avatar(u.id, u.displayName), title: u.displayName || 'بدون نام',
  sub: `${u.publicId ?? `#${u.id}`} · ${ago(u.lastSeenAt)}`,
  badge: u.status === 'banned' ? ['مسدود', 'bad'] : u.botBlocked ? ['ربات را بسته', 'mute'] : null,
  act: 'open', data: { page: 'user', id: u.id }, ...extra,
});

function renderUsers(view, params) {
  const tag = params.tag;
  return listPage(view, {
    search: 'نام، شناسه یا آیدی تلگرام',
    filters: tag ? [{ key: 'sort', options: SORTS }] : [{ key: 'status', options: STATUS_OPTIONS }, { key: 'sort', options: SORTS }],
    fetch: (q) => callEndpoint('getUsers', { ...q, ...(tag ? { status: 'tagged', tag } : {}) }),
    row: (u) => userCell(u, view.list.filters.sort === 'coins' ? { value: num(u.coinBalance) } : view.list.filters.sort === 'chats' ? { value: num(u.totalChats) } : view.list.filters.sort === 'reports' ? { value: num(u.reportsReceived) } : {}),
    blank: (st) => empty('users', 'کاربری پیدا نشد', st.q ? 'نام یا شناسه را بررسی کنید.' : 'برای این فیلتر کاربری نیست.'),
  });
}
definePage('users', { title: 'کاربران', render: renderUsers });
definePage('users-list', { title: (p) => (p.tag ? `برچسب ${p.tag}` : STATUS_OPTIONS.find(([k]) => k === p.status)?.[1] ?? 'کاربران'), render: renderUsers });

// ---------------------------------------------------------- operations ----
const update = (userId, action, input = {}) => callEndpoint('updateUser', { userId, action, ...input });
const delivery = (notice) => (notice && notice.delivered === false ? ' اطلاع‌رسانی به کاربر تحویل نشد.' : '');
export const amount = (value, label) => html`<div class="amount"><b>${value}</b><span>${label}</span></div>`;

export function banSheet(user) {
  formSheet({
    title: `مسدود کردن ${user.displayName || ''}`,
    intro: html`<p class="lead">گفتگو و جستجوی فعال کاربر بسته می‌شود و دلیل برای او ارسال می‌شود.</p>`,
    fields: [
      { name: 'hours', label: 'مدت', type: 'choice', value: '24', options: [['24', '۱ روز'], ['72', '۳ روز'], ['168', '۷ روز'], ['720', '۳۰ روز'], ['0', 'دائمی'], ['custom', 'دلخواه']] },
      { name: 'custom', label: 'مدت دلخواه (ساعت)', type: 'number', min: 1, maxValue: 87600, hint: 'فقط وقتی «دلخواه» انتخاب شده باشد استفاده می‌شود.' },
      { name: 'reason', label: 'دلیل', type: 'textarea', rows: 2, required: true, minLength: 3, max: 300 },
    ],
    submit: 'مسدود کن', danger: true,
    async onSubmit(v) {
      if (v.hours === 'custom' && !v.custom) throw new Error('مدت دلخواه را به ساعت وارد کنید.');
      const res = await update(user.id, 'ban', { hours: v.hours === 'custom' ? v.custom : Number(v.hours), reason: v.reason });
      await changed(`کاربر مسدود شد.${delivery(res.notice)}`);
    },
  });
}
export function unbanSheet(user) {
  formSheet({
    title: 'رفع مسدودی', intro: html`<p class="lead">${user.displayName || 'کاربر'} دوباره می‌تواند از ربات استفاده کند.</p>`,
    fields: [{ name: 'reason', label: 'دلیل (اختیاری)', type: 'textarea', rows: 2, max: 300 }], submit: 'رفع مسدودی',
    async onSubmit(v) { const res = await update(user.id, 'unban', v); await changed(`مسدودی برداشته شد.${delivery(res.notice)}`); },
  });
}
function coinSheet(user) {
  moneySheet({
    title: 'تغییر سکه', intro: html`<div class="card">${kv('موجودی فعلی', `${num(user.coinBalance)} سکه`)}</div>`,
    fields: [
      { name: 'kind', label: 'نوع تغییر', type: 'choice', options: [['add', 'افزایش'], ['sub', 'کاهش']] },
      { name: 'amount', label: 'تعداد سکه', type: 'number', required: true, min: 1, maxValue: 1000000 },
    ],
    call: (v, extra) => update(user.id, 'adjust_coins', { delta: v.kind === 'sub' ? -v.amount : v.amount, reason: v.reason, ...extra }),
    summary: (p) => html`${amount(html`<span class="${p.delta > 0 ? 'up' : 'down'}" dir="ltr">${signed(p.delta)}</span>`, 'سکه')}${section(null, [kv('کاربر', user.displayName || user.publicId), kv('موجودی فعلی', num(p.balance)), kv('موجودی پس از تغییر', num(p.nextBalance))])}`,
    finalLabel: 'اعمال تغییر', danger: false,
    done: (r) => (r.duplicate ? 'این تغییر قبلاً ثبت شده بود' : `موجودی جدید: ${num(r.balance)} سکه`),
  });
}
function grantSheet(user) {
  const label = { vip: 'اشتراک VIP', pass: 'پیام بی‌نهایت' };
  moneySheet({
    title: 'VIP و پیام بی‌نهایت',
    fields: [
      { name: 'kind', label: 'نوع', type: 'choice', options: [['vip', 'VIP'], ['pass', 'پیام بی‌نهایت']] },
      { name: 'days', label: 'تعداد روز', type: 'number', required: true, min: 0, maxValue: 3650, value: 30, hint: 'به زمان باقی‌مانده اضافه می‌شود. عدد ۰ اشتراک را لغو می‌کند.' },
    ],
    call: (v, extra) => update(user.id, 'grant', { ...v, ...extra }),
    summary: (p, v) => html`${amount(p.days ? `${num(p.days)} روز` : 'لغو', label[v.kind])}${section(null, [kv('کاربر', user.displayName || user.publicId), kv('اعتبار فعلی', p.current ? dateOnly(p.current) : 'ندارد'), kv('اعتبار جدید', p.next ? dateOnly(p.next) : 'لغو می‌شود')])}`,
    finalLabel: 'ثبت', danger: false, done: (r) => (r.duplicate ? 'این مورد قبلاً ثبت شده بود' : 'اشتراک کاربر به‌روز شد'),
  });
}
export function messageSheet(user) {
  formSheet({
    title: `پیام به ${user.displayName || 'کاربر'}`, intro: html`<p class="lead">پیام از طرف ربات و با عنوان مدیریت ارسال می‌شود.</p>`,
    fields: [{ name: 'body', label: 'متن پیام', type: 'textarea', rows: 5, required: true, max: 3000 }], submit: 'ارسال',
    async onSubmit(v) { const res = await update(user.id, 'send_message', v); await changed(res.queued ? 'پیام در صف ارسال قرار گرفت' : 'پیام ارسال شد'); },
  });
}

const DELETE_REASONS = [['user_request', 'درخواست خود کاربر'], ['legal', 'الزام قانونی'], ['abuse', 'سوءاستفاده'], ['test_account', 'حساب آزمایشی'], ['other', 'دلیل دیگر']];
async function deleteSheet(user) {
  const p = await callEndpoint('deleteUser', { userId: user.id });
  const stop = p.blockers[0];
  if (stop) { toast(new PanelError(stop).message, 'bad'); return; }
  formSheet({
    title: 'حذف دائمی حساب', submit: 'برای همیشه حذف کن', danger: true,
    intro: html`<div class="notice notice-bad">${icon('alert')}<span>این کار برگشت ندارد. پروفایل، دوستان و متن همه گفتگوهای این کاربر پاک می‌شود، برای طرف مقابل هم.</span></div>
      ${section(null, [
        kv('کاربر', user.displayName || user.publicId), kv('پیام و گفتگو', `${num(p.messages)} پیام در ${num(p.chats)} گفتگو`),
        kv('سکه و کیف پول دعوت', `${num(p.coins)} سکه · ${num(p.refBalance)} تومان`), kv('پرداخت‌ها', `${num(p.payments)} مورد، بدون نام می‌ماند`),
        p.banned && kv('مسدودی', 'با حذف حساب، مسدودی هم پاک می‌شود'), p.backupsClearAt && kv('پاک شدن از پشتیبان‌ها', dateOnly(p.backupsClearAt)),
      ])}<p class="lead">برای تأیید بنویسید: <b dir="auto">${p.phrase}</b></p>`,
    fields: [
      { name: 'phrase', label: 'عبارت تأیید', required: true, max: 60 },
      { name: 'reason', label: 'دلیل', type: 'select', options: DELETE_REASONS },
      { name: 'expireBackups', label: 'پایان دادن به پشتیبان‌های قبلی', type: 'toggle', hint: 'یک پشتیبان تازه بدون این کاربر ساخته می‌شود و قبلی‌ها یک روز بعد دیگر باز نمی‌شوند.' },
    ],
    async onSubmit(v) {
      const r = await callEndpoint('deleteUser', { userId: user.id, confirm: true, ...v });
      setTimeout(async () => { back(); await changed(r.completed ? 'حساب برای همیشه حذف شد' : 'حذف شروع شد و تا چند دقیقه دیگر کامل می‌شود'); }, 0);
    },
  });
}

function moreMenu(d) {
  const u = d.user;
  const reset = (field, label) => ({
    icon: 'undo', tone: 'orange', label: `پاک کردن ${label}`, run: () => confirmSheet({
      title: `پاک کردن ${label}`, message: `${label} فعلی کاربر حذف می‌شود. کاربر بعداً می‌تواند مقدار تازه‌ای وارد کند.`, submit: 'پاک کن', danger: true,
      onConfirm: async () => { await update(u.id, 'reset_profile', { field }); await changed(`${label} پاک شد`); },
    }),
  });
  menu('عملیات بیشتر', [
    { icon: d.pinned ? 'pinOff' : 'pin', tone: 'blue', label: d.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', sub: 'فقط در فهرست خودتان', run: async () => { await update(u.id, 'pin', { pinned: !d.pinned }); await changed(d.pinned ? 'سنجاق برداشته شد' : 'سنجاق شد'); } },
    can('users.edit') && reset('name', 'نام'),
    can('users.edit') && u.bio && reset('bio', 'بیو'),
    can('users.edit') && d.media.length && reset('photo', 'عکس و ویدیو'),
    can('users.ban') && {
      icon: 'x', tone: 'red', label: 'پایان گفتگو و جستجو', run: () => confirmSheet({
        title: 'پایان گفتگو و جستجو', message: 'گفتگوی فعال کاربر بسته و از صف جستجو خارج می‌شود.', submit: 'پایان بده', danger: true,
        onConfirm: async () => { const r = await update(u.id, 'end_activity'); await changed(r.closed ? 'گفتگوی کاربر بسته شد' : 'گفتگوی فعالی نبود؛ جستجو پاک شد'); },
      }),
    },
    isOwner() && !d.adminRole && { icon: 'trash', tone: 'red', danger: true, label: 'حذف دائمی حساب', sub: 'برگشت‌پذیر نیست', run: () => deleteSheet(u) },
    isOwner() && {
      icon: 'download', tone: 'gray', label: 'خروجی همه پیام‌ها', sub: 'فایل به چت شما با ربات ارسال و در گزارش ثبت می‌شود', run: () => confirmSheet({
        title: 'خروجی پیام‌های کاربر', message: 'همه پیام‌های ذخیره‌شده این کاربر در یک فایل به چت شما با ربات ارسال می‌شود. این کار در گزارش عملیات ثبت می‌شود.', submit: 'ساخت و ارسال',
        onConfirm: async () => { const r = await callEndpoint('exportUserMessages', { userId: u.id }); toast(`فایل ارسال شد (${bytes(r.bytes)})`); },
      }),
    },
  ]);
}

// --------------------------------------------------------------- detail ----
const memberUntil = (value) => (value && new Date(value).getTime() > Date.now() ? `تا ${dateOnly(value)}` : 'ندارد');
const activeBan = (d) => d.bans.find((b) => b.active);

function overview(d) {
  const u = d.user;
  const ban = u.status === 'banned' ? activeBan(d) : null;
  return html`
    ${ban ? html`<div class="notice notice-bad">${icon('ban')}<span>${ban.expiresAt ? `مسدود تا ${dateTime(ban.expiresAt)}` : 'مسدود دائمی'}<br>${reasonText(ban.reason)}</span></div>` : ''}
    <div class="stats">
      ${stat('سکه', num(u.coinBalance))}${stat('گفتگو', num(u.totalChats), `${compact(u.totalMessages)} پیام`)}
      ${stat('گزارش دریافتی', num(u.reportsReceived), `${num(u.reportsSent)} ارسالی`)}${stat('دعوت', num(u.referralCount), `${compact(u.refBalance)} تومان`)}
    </div>
    ${section('مشخصات', [
      kv('شناسه عمومی', u.publicId ?? '—', { ltr: true, copy: u.publicId ?? '' }),
      kv('شناسه تلگرام', String(u.tgId), { ltr: true, copy: u.tgId }),
      u.username && kv('نام کاربری', `@${u.username}`, { ltr: true, copy: `@${u.username}` }),
      kv('سن و جنسیت', `${u.age ? `${num(u.age)} ساله` : 'سن نامشخص'} · ${GENDER[u.gender] ?? 'نامشخص'}`),
      kv('زبان و شهر', `${LANGS[u.language] ?? u.language ?? '—'}${u.city ? ` · ${u.city}` : ''}`),
      kv('عضویت', dateOnly(u.registeredAt)), kv('آخرین بازدید', ago(u.lastSeenAt)),
      kv('VIP', memberUntil(d.profile?.vipUntil)), kv('پیام بی‌نهایت', memberUntil(d.profile?.messagePassUntil)),
      d.adCampaign && cell({ icon: 'link', tone: 'green', title: d.adCampaign.code, sub: 'با این لینک تبلیغاتی آمده', ...(can('ads.manage') ? { act: 'open', data: { page: 'ad', id: d.adCampaign.id } } : {}) }),
      d.referrer && cell({ icon: 'gift', tone: 'green', title: d.referrer.displayName || d.referrer.publicId, sub: 'معرف این کاربر', act: 'open', data: { page: 'user', id: d.referrer.id } }),
    ])}
    ${u.bio ? section('بیو', html`<div class="cell prewrap">${u.bio}</div>`) : ''}
    ${u.mediaHidden ? html`<div class="notice notice-warn">${icon('alert')}<span>عکس و ویدیوی این کاربر بعد از چند گزارش از دید بقیه پنهان شده است.</span></div>` : ''}
    ${section('عکس و ویدیوی پروفایل', [
      ...(can('chats.view_reported') ? mediaList(d.media) : d.media.length ? [kv('تعداد', num(d.media.length))] : []),
      !d.media.length && html`<div class="cell">چیزی نگذاشته است</div>`,
      u.mediaHidden && can('reports.resolve') && cell({ icon: 'check', tone: 'green', title: 'مشکلی ندارد، دوباره نمایش بده', act: 'restore-media', chevron: false }),
    ])}
    ${isOwner() ? section('گفتگوها', [
      d.activeChatId && cell({ icon: 'messages', tone: 'green', title: 'گفتگوی فعال', sub: 'هم‌اکنون در حال گفتگو', act: 'open', data: { page: 'chat', id: d.activeChatId } }),
      cell({ icon: 'history', tone: 'blue', title: 'تاریخچه گفتگوها', act: 'open', data: { page: 'chats', user: u.id, name: u.displayName ?? '' } }),
    ]) : ''}
    ${section('برچسب‌ها', html`<div class="tags">${d.tags.map((t) => html`<span class="tag"><button data-act="open" data-page="users-list" data-tag="${t}">${t}</button>${can('users.edit') ? html`<button data-act="untag" data-tag="${t}" aria-label="حذف برچسب ${t}">${icon('x')}</button>` : ''}</span>`)}
      ${can('users.edit') ? html`<button class="tag tag-add" data-act="tag">${icon('plus')} افزودن</button>` : d.tags.length ? '' : 'برچسبی ندارد'}</div>`)}
    ${section('یادداشت مدیران', [
      ...d.notes.map((n) => html`<div class="cell"><span class="cell-main"><span class="prewrap">${n.body}</span><span class="cell-sub">${ago(n.createdAt)} · ${n.authorTgId}</span></span>${can('users.edit') ? html`<button class="icon-btn" data-act="unnote" data-id="${n.id}" aria-label="حذف یادداشت">${icon('trash')}</button>` : ''}</div>`),
      can('users.edit') ? cell({ icon: 'plus', tone: 'blue', title: 'افزودن یادداشت', act: 'note', chevron: false }) : !d.notes.length && html`<div class="cell">یادداشتی ندارد</div>`,
    ])}`;
}

function finance(d) {
  const tx = (rows, unit) => rows.map((t) => cell({ title: txText(t.txType), sub: [clip(t.note, 60), dateTime(t.createdAt)].filter(Boolean).join(' · '), value: html`<span class="${(t.amount ?? t.amountToman) > 0 ? 'up' : 'down'}" dir="ltr">${signed(t.amount ?? t.amountToman)}</span>${unit}` }));
  const blocks = [
    group('پرداخت‌های Stars', d.payments.map((p) => cell({ icon: 'star', tone: 'orange', title: `${num(p.amount)} Stars`, sub: `${num(p.coins)} سکه · ${dateTime(p.createdAt)}`, badge: PAYMENT_STATUS[p.status] }))),
    group('برداشت‌ها', d.withdrawals.map((w) => cell({ icon: 'bank', tone: 'green', title: `${num(w.amountToman)} تومان`, sub: dateTime(w.createdAt), badge: WITHDRAW_STATUS[w.status] }))),
    group('تراکنش‌های سکه', tx(d.coinTransactions, '')),
    group('کیف پول دعوت (تومان)', tx(d.walletTransactions, '')),
  ];
  return blocks.some(Boolean) ? html`${blocks}` : empty('wallet', 'تراکنشی ندارد');
}

function conduct(d) {
  const report = (r, other) => cell({ icon: 'flag', tone: r.status === 'pending' ? 'red' : 'gray', title: reasonText(r.reason), sub: `${other} · ${ago(r.createdAt)}`, badge: REPORT_STATUS[r.status], act: 'open', data: { page: 'report', id: r.id } });
  const blocks = [
    group('مسدودی‌ها', d.bans.map((b) => cell({ icon: 'ban', tone: b.active ? 'red' : 'gray', title: reasonText(b.reason), sub: `${dateTime(b.createdAt)} · ${b.expiresAt ? `تا ${dateTime(b.expiresAt)}` : 'دائمی'}`, badge: b.active ? ['فعال', 'bad'] : ['پایان یافته', 'mute'], lines: 2 }))),
    group('گزارش‌های دریافتی', d.reportsReceived.map((r) => report(r, 'علیه این کاربر'))),
    group('گزارش‌های ارسالی', d.reportsSent.map((r) => report(r, 'از طرف این کاربر'))),
    group('تخلف‌های فیلتر', d.violations.map((v) => cell({ icon: 'shield', tone: 'orange', title: reasonText(v.kind), sub: `${clip(v.snippet || v.matched, 80)} · ${ago(v.createdAt)}`, lines: 2 }))),
  ];
  return blocks.some(Boolean) ? html`${blocks}` : empty('shield', 'سابقه‌ای ندارد', 'گزارش، مسدودی یا تخلفی ثبت نشده است.');
}

definePage('user', {
  title: 'پروفایل کاربر',
  async render(view, { id }) {
    const d = await callEndpoint('getUserDetail', { userId: Number(id) });
    const u = d.user;
    view.tab ??= 'overview';
    const banned = u.status === 'banned';
    const quick = [
      can('users.edit') && ['message', 'send', 'پیام'], can('users.coins') && ['coins', 'coins', 'سکه'], can('users.coins') && ['grant', 'crown', 'اشتراک'],
      can('users.ban') && (banned ? ['unban', 'check', 'رفع مسدودی'] : ['ban', 'ban', 'مسدود', true]), ['more', 'ellipsis', 'بیشتر'],
    ].filter(Boolean);
    const paint = () => view.set(html`
      <div class="profile">${avatar(u.id, u.displayName, true)}<h2>${u.displayName || 'بدون نام'}</h2>
        <div class="badges">${d.adminRole ? badge([ROLES[d.adminRole] ?? d.adminRole, 'info']) : ''}${banned ? badge(['مسدود', 'bad']) : u.status === 'active' ? badge(['فعال', 'good']) : badge([u.status, 'mute'])}${u.botBlocked ? badge(['ربات را بسته', 'mute']) : ''}${d.pinned ? badge(['سنجاق‌شده', 'warn']) : ''}</div></div>
      <div class="quick" style="grid-template-columns:repeat(${quick.length},1fr)">${quick.map(([act, ic, label, danger]) => html`<button data-act="${act}" class="${danger ? 'danger' : ''}">${icon(ic)}<span>${label}</span></button>`)}</div>
      ${segmented([['overview', 'نمای کلی'], ['finance', 'مالی'], ['conduct', 'سوابق']], view.tab)}
      ${view.tab === 'finance' ? finance(d) : view.tab === 'conduct' ? conduct(d) : overview(d)}`);
    Object.assign(view.actions, mediaActions, {
      segment: (x) => { view.tab = x.key; paint(); },
      'restore-media': async () => { await update(u.id, 'restore_media'); await changed('عکس و ویدیوی کاربر دوباره نمایش داده می‌شود'); },
      message: () => messageSheet(u), coins: () => coinSheet(u), grant: () => grantSheet(u), ban: () => banSheet(u), unban: () => unbanSheet(u), more: () => moreMenu(d),
      tag: () => formSheet({ title: 'افزودن برچسب', fields: [{ name: 'tag', label: 'برچسب', required: true, max: 32, placeholder: 'مثلاً: مشتری وفادار' }], submit: 'افزودن', onSubmit: async (v) => { await update(u.id, 'add_tag', v); await changed('برچسب اضافه شد'); } }),
      untag: async (x) => { await update(u.id, 'remove_tag', { tag: x.tag }); await changed('برچسب حذف شد'); },
      note: () => formSheet({ title: 'یادداشت تازه', fields: [{ name: 'body', label: 'یادداشت', type: 'textarea', required: true, max: 1000, hint: 'فقط مدیران می‌بینند.' }], onSubmit: async (v) => { await update(u.id, 'add_note', v); await changed('یادداشت ثبت شد'); } }),
      unnote: (x) => confirmSheet({ title: 'حذف یادداشت', message: 'این یادداشت برای همه مدیران حذف می‌شود.', submit: 'حذف', danger: true, onConfirm: async () => { await update(u.id, 'remove_note', { noteId: Number(x.id) }); await changed('یادداشت حذف شد'); } }),
    });
    paint();
  },
});
