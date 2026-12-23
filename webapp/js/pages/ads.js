// Advertising links: how many people each campaign brought, and at what price.
import { ago, callEndpoint, compact, dateOnly, html, icon, newOpId, num, percent, tg, touch } from '../core.js';
import { avatar, back, badge, barChart, cell, changed, confirmSheet, definePage, empty, formSheet, kv, menu, open, section, stat, toast } from '../ui.js';

const call = (action, input) => callEndpoint('manageAd', { action, ...input });
const rate = (part, whole) => (whole ? percent(part / whole) : '—');
const price = (cost, people) => (cost && people ? `${compact(Math.round(cost / people))} تومان` : '—');

const fields = (c = {}) => [
  { name: 'costToman', label: 'هزینه تبلیغ به تومان (اختیاری)', type: 'number', min: 0, maxValue: 100000000000, value: c.costToman || '', hint: 'برای حساب کردن هزینه هر استارت و هر ثبت‌نام.' },
  { name: 'giftCoins', label: 'سکه هدیه (اختیاری)', type: 'number', min: 0, maxValue: 10000, value: c.giftCoins || '', hint: 'به هر عضو تازه این لینک، بعد از کامل شدن ثبت‌نام و جدا از هدیه معمول.' },
  { name: 'note', label: 'یادداشت (اختیاری)', max: 200, value: c.note ?? '', placeholder: 'مثلاً: کانال فلان، پست شنبه' },
];
const amounts = (v) => ({ ...v, costToman: v.costToman ?? 0, giftCoins: v.giftCoins ?? 0 });

// The first cost of a link and everything entered later.
const costOf = (c) => c.costToman + c.stats.spent;
const spendSheet = (c) => {
  const opId = newOpId();
  formSheet({
    title: 'ثبت هزینه تازه', submit: 'ثبت',
    fields: [
      { name: 'amountToman', label: 'مبلغ به تومان', type: 'number', required: true, min: 1, maxValue: 100000000000 },
      { name: 'day', label: 'روز', type: 'date', required: true, value: new Date().toLocaleDateString('en-CA') },
      { name: 'note', label: 'یادداشت (اختیاری)', max: 200 },
    ],
    onSubmit: async (v) => { await call('add_spend', { id: c.id, ...v, opId }); await changed('هزینه ثبت شد'); },
  });
};

const createSheet = () => formSheet({
  title: 'لینک تبلیغاتی تازه', submit: 'ساختن لینک',
  fields: [{ name: 'code', label: 'نام لینک', required: true, max: 40, dir: 'ltr', placeholder: 'test', hint: 'حروف انگلیسی، عدد، - و _. بعداً عوض نمی‌شود، چون لینک منتشر می‌شود.' }, ...fields()],
  onSubmit: async (v) => { const r = await call('create', amounts(v)); await changed('لینک ساخته شد'); open('ad', { id: r.id }); },
});

definePage('ads', {
  title: 'لینک‌های تبلیغاتی',
  async render(view) {
    const { items } = await callEndpoint('getAds');
    const sum = (key) => items.reduce((total, c) => total + c.stats[key], 0);
    const cost = items.reduce((total, c) => total + costOf(c), 0);
    // Free links would make paid advertising look cheaper than it is.
    const paidMembers = items.reduce((total, c) => total + (costOf(c) ? c.stats.registered : 0), 0);
    const list = (title, rows) => rows.length ? section(title, rows.map((c) => cell({
      icon: 'link', tone: c.active ? 'green' : 'gray', title: c.code, lines: 2,
      sub: `${num(c.stats.people)} استارت · ${num(c.stats.registered)} ثبت‌نام${costOf(c) ? ` · هر ثبت‌نام ${price(costOf(c), c.stats.registered)}` : ''}${c.note ? ` · ${c.note}` : ''}`,
      act: 'open', data: { page: 'ad', id: c.id },
    }))) : '';
    view.set(html`
      ${items.length ? html`<div class="stats">${stat('استارت', num(sum('people')), `${num(sum('newUsers'))} کاربر تازه`)}${stat('ثبت‌نام کامل', num(sum('registered')), `${rate(sum('registered'), sum('newUsers'))} از کاربران تازه`)}${stat('هزینه کل', cost ? compact(cost) : '—', cost ? 'تومان' : '')}${stat('هزینه هر ثبت‌نام', price(cost, paidMembers))}</div>` : ''}
      <button class="btn" data-act="create">${icon('plus')} لینک تازه</button>
      ${items.length ? '' : empty('link', 'هنوز لینکی نساخته‌اید', 'برای هر تبلیغ یک لینک جدا بسازید تا معلوم شود هر کدام چند کاربر آورده است.')}
      ${list('فعال', items.filter((c) => c.active))}
      ${list('متوقف‌شده', items.filter((c) => !c.active))}`);
    view.actions.create = createSheet;
  },
});

definePage('ad', {
  title: 'آمار لینک',
  async render(view, { id }) {
    const { campaign: c, daily, spending, people } = await callEndpoint('getAds', { id: Number(id) });
    const s = c.stats;
    const label = (day) => new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
    const paint = () => {
      const day = daily[view.day];
      view.set(html`
        <div class="profile"><h2 dir="ltr">${c.code}</h2><div class="badges">${badge(c.active ? ['فعال', 'good'] : ['متوقف', 'mute'])}</div></div>
        ${section('لینک', [
          kv('آدرس', c.link.replace('https://', ''), { ltr: true, copy: c.link }),
          cell({ icon: 'copy', tone: 'blue', title: 'کپی لینک', act: 'copy', data: { text: c.link }, chevron: false }),
          tg?.openTelegramLink && cell({ icon: 'send', tone: 'blue', title: 'ارسال در تلگرام', act: 'share', chevron: false }),
          cell({ icon: 'ellipsis', tone: 'gray', title: 'ویرایش و توقف', act: 'more', chevron: false }),
        ])}
        <div class="stats">${stat('استارت', num(s.people), `${num(s.opens)} بار باز شده`)}${stat('ثبت‌نام کامل', num(s.registered), `${rate(s.registered, s.newUsers)} از کاربران تازه`)}${stat('هزینه هر استارت', price(costOf(c), s.people))}${stat('هزینه هر ثبت‌نام', price(costOf(c), s.registered))}</div>
        <div class="card pad"><div class="chart-head"><b>${num(day ? day.starts : daily.reduce((t, x) => t + x.starts, 0))} <small>استارت</small></b><span>${num(day ? day.registered : daily.reduce((t, x) => t + x.registered, 0))} ثبت‌نام · ${day ? label(day.day) : '۳۰ روز گذشته'}</span></div>${barChart(daily.map((x) => x.starts), daily.map((x) => label(x.day)))}</div>
        ${section('چه کسانی استارت زدند', [
          kv('کاربر تازه', num(s.newUsers)),
          kv('از قبل در ربات بودند', num(Math.max(0, s.people - s.newUsers))),
          kv('ثبت‌نام را نیمه‌کاره گذاشتند', num(s.newUsers - s.registered)),
        ], { foot: 'هر نفر یک بار شمرده می‌شود. کاربر تازه برای اولین لینکی حساب می‌شود که او را آورده است.' })}
        ${section('کیفیت اعضای تازه', [
          kv('چت کرده‌اند', `${num(s.chatted)} (${rate(s.chatted, s.registered)})`),
          kv('فعال در ۷ روز گذشته', `${num(s.active7)} (${rate(s.active7, s.registered)})`),
          kv('پسر و دختر', `${num(s.male)} و ${num(s.female)}`),
          kv('ربات را بسته‌اند', num(s.blocked)),
          kv('خرید', s.buyers ? `${num(s.stars)} Stars از ${num(s.buyers)} نفر` : '—'),
        ])}
        ${section('هزینه‌ها', [
          kv('جمع', costOf(c) ? `${num(costOf(c))} تومان` : 'ثبت نشده'),
          c.costToman && spending.length && kv('هزینه اول', `${num(c.costToman)} تومان`),
          kv('هزینه هر خریدار', price(costOf(c), s.buyers)),
          ...spending.map((x) => cell({ title: `${num(x.amountToman)} تومان`, sub: `${label(x.day)}${x.note ? ` · ${x.note}` : ''}`, act: 'spend', data: { id: x.id } })),
          cell({ icon: 'plus', tone: 'blue', title: 'ثبت هزینه تازه', act: 'add-spend', chevron: false }),
        ])}
        ${section('مشخصات', [
          kv('سکه هدیه', c.giftCoins ? num(c.giftCoins) : 'ندارد'),
          c.note && kv('یادداشت', c.note), kv('ساخته شده', dateOnly(c.createdAt)),
        ])}
        ${people.length ? section('آخرین کاربران تازه', people.map((u) => cell({
          avatar: avatar(u.id, u.displayName), title: u.displayName || u.publicId, sub: `${ago(u.registeredAt)}${u.registrationCompletedAt ? ` · ${num(u.totalChats)} چت` : ''}`,
          badge: u.registrationCompletedAt ? ['ثبت‌نام کامل', 'good'] : ['نیمه‌کاره', 'mute'], act: 'open', data: { page: 'user', id: u.id },
        }))) : ''}`);
    };
    Object.assign(view.actions, {
      'chart-tip': (x) => { view.day = view.day === Number(x.i) ? undefined : Number(x.i); paint(); },
      'add-spend': () => spendSheet(c),
      spend: (x) => confirmSheet({ title: 'باطل کردن هزینه', message: 'این هزینه دیگر حساب نمی‌شود. سابقه‌اش در گزارش عملیات می‌ماند.', submit: 'باطل شود', danger: true, onConfirm: async () => { await call('void_spend', { id: c.id, spendId: Number(x.id) }); await changed('هزینه باطل شد'); } }),
      share: () => tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(c.link)}`),
      more: () => menu(c.code, [
        { icon: 'edit', tone: 'blue', label: 'ویرایش هزینه، هدیه و یادداشت', run: () => formSheet({ title: c.code, fields: fields(c), onSubmit: async (v) => { await call('update', { id: c.id, ...amounts(v) }); await changed('ذخیره شد'); } }) },
        { icon: c.active ? 'power' : 'check', tone: 'orange', label: c.active ? 'توقف لینک' : 'فعال کردن', sub: c.active ? 'لینک باز می‌شود ولی دیگر شمرده نمی‌شود' : '', run: async () => { await call('set_active', { id: c.id, active: !c.active }); await changed(c.active ? 'شمارش متوقف شد' : 'لینک فعال شد'); } },
        !s.people && !spending.length && { icon: 'trash', tone: 'red', label: 'حذف لینک', danger: true, run: () => confirmSheet({ title: 'حذف لینک', message: `لینک ${c.code} حذف می‌شود. اگر جایی منتشر شده، دیگر شمرده نمی‌شود.`, submit: 'حذف', danger: true, onConfirm: async () => { await call('delete', { id: c.id }); touch(); toast('لینک حذف شد'); setTimeout(back); } }) },
      ]),
    });
    paint();
  },
});
