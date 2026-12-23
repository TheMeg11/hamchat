// Configuration: settings, media rules, store, administrators, backups.
import { ago, bytes, callEndpoint, can, dateOnly, dateTime, html, icon, MEDIA, num, PanelError, ROLES } from '../core.js';
import { avatar, badge, cell, changed, confirmSheet, definePage, empty, fieldBlock, formSheet, group, kv, menu, plain, readForm, run, section, sheet, switchInput, toast } from '../ui.js';

const n = (section_, name, label, min = 0, maxValue = undefined, hint = '') => ({ section: section_, name, label, type: 'number', min, maxValue, hint, required: true });
const t = (section_, name, label, hint = '') => ({ section: section_, name, label, type: 'toggle', hint });

// Only fields the bot actually reads are listed here.
const PAGES = {
  general: { title: 'تنظیمات عمومی', groups: [
    ['دسترسی', [t('app', 'maintenanceMode', 'حالت تعمیر', 'ربات فقط به مدیران پاسخ می‌دهد'), { section: 'app', name: 'maintenanceMessage', label: 'پیام حالت تعمیر', type: 'textarea', rows: 2, max: 500 }, t('app', 'allowNewRegistrations', 'ثبت‌نام کاربران جدید')]],
    ['قابلیت‌ها', [t('app', 'enableReferralSystem', 'دعوت دوستان'), t('app', 'enableDailyRewards', 'پاداش روزانه'), t('app', 'enableGenderFilter', 'فیلتر جنسیت در جستجو'), t('app', 'paymentsTelegramEnabled', 'خرید با Stars')]],
    ['محدودیت‌ها', [n('app', 'maxMessageLength', 'حداکثر طول پیام', 100, 4096), n('growth', 'maxFriends', 'حداکثر تعداد دوست', 1), n('privacy', 'chatRetentionDays', 'نگهداری پیام‌ها (روز)', 7, 3650, 'پیام‌های قدیمی‌تر در نگهداری روزانه حذف می‌شوند.')]],
  ] },
  economy: { title: 'سکه و پاداش', groups: [
    ['هزینه‌ها (سکه)', [n('economy', 'messageCost', 'هر پیام'), n('economy', 'genderFilterMatchCost', 'جستجو با فیلتر جنسیت'), n('economy', 'freeProfileMessages', 'پیام رایگان به پروفایل‌ها (در روز)')]],
    ['پاداش‌ها (سکه)', [n('economy', 'initialReward', 'هدیه ثبت‌نام'), n('economy', 'dailyBonus', 'پاداش روزانه'), n('economy', 'dailyQuestionReward', 'جواب سؤال روز'), n('economy', 'birthdayReward', 'هدیه تولد'), n('economy', 'referralRewardPerParty', 'دعوت، برای هر طرف')]],
    ['پورسانت دعوت', [n('economy', 'referralCommissionPercent', 'درصد از خرید', 0, 100), n('economy', 'referralMinWithdrawToman', 'حداقل برداشت (تومان)')]],
  ] },
  matching: { title: 'جفت‌یابی', groups: [
    ['', [t('matching', 'enabled', 'چت رندوم')]],
    ['زمان و ظرفیت', [n('matching', 'maxQueueSize', 'ظرفیت صف', 1), n('matching', 'searchTimeoutSec', 'مهلت جستجو (ثانیه)', 60), n('matching', 'idleTimeoutSec', 'پایان گفتگوی بی‌فعالیت (ثانیه)', 120), n('matching', 'repeatMatchCooldownMin', 'فاصله جفت تکراری (دقیقه)')]],
  ] },
  moderation: { title: 'نظارت خودکار', groups: [
    ['فیلتر پیام', [t('moderation', 'blockUrls', 'مسدود کردن لینک'), t('moderation', 'blockTelegramHandles', 'مسدود کردن آیدی تلگرام'), t('moderation', 'blockPhoneNumbers', 'مسدود کردن شماره تلفن'), t('moderation', 'blockInstagramIds', 'مسدود کردن آیدی اینستاگرام'),
      { section: 'moderation', name: 'profanityEscalationHours', label: 'مدت مسدودی فحاشی (ساعت)', type: 'list', dir: 'ltr', required: true, hint: 'به ترتیب تکرار، با ویرگول. عدد ۰ یعنی دائمی.' }]],
    ['مسدودی خودکار با گزارش', [n('moderation', 'autoBanReportThreshold', 'تعداد گزارش معتبر', 2), n('moderation', 'autoBanWindowHours', 'در بازه (ساعت)', 1), n('moderation', 'autoBanDurationHours', 'مدت مسدودی (ساعت)', 1), n('moderation', 'autoBanMinReporterAgeHours', 'حداقل عمر حساب گزارش‌دهنده (ساعت)'), n('moderation', 'autoBanMinReporterChats', 'حداقل گفتگوی گزارش‌دهنده')]],
    ['شرط ثبت گزارش', [n('moderation', 'reportMinChatSeconds', 'حداقل مدت گفتگو (ثانیه)'), n('moderation', 'reportMinPartnerMessages', 'حداقل پیام طرف مقابل'), n('moderation', 'reportDailyLimit', 'سقف گزارش روزانه', 1), n('moderation', 'reportFalseLimit', 'گزارش فیک تا تعلیق', 1), n('moderation', 'reportSuspendDays', 'مدت تعلیق گزارش (روز)', 1)]],
  ] },
};

const inline = (field, value) => (field.type === 'number' ? html`<div class="field inline">${innerField(field, value)}</div>` : fieldBlock(field.type === 'list' ? { ...field, type: 'text' } : field, field.type === 'list' ? value.join(', ') : value));
function innerField(f, value) {
  return html`<label for="f-${f.name}">${f.label}</label><input id="f-${f.name}" name="${f.name}" type="text" inputmode="numeric" dir="ltr" value="${value ?? ''}">${f.hint ? html`<p class="hint">${f.hint}</p>` : ''}`;
}
const show = (field, v) => (field.type === 'toggle' ? (v ? 'روشن' : 'خاموش') : Array.isArray(v) ? v.map(num).join('، ') : typeof v === 'number' ? num(v) : String(v || '—'));

// Shared editor: nothing is written until the list of changes is confirmed.
function editor(view, groups, values, foot = null) {
  const fields = groups.flatMap(([, list]) => list);
  view.set(html`<form class="form" data-submit="save">${groups.map(([title, list]) => section(title, list.map((f) => inline(f, values[f.section]?.[f.name] ?? f.value))))}</form>${foot}<button class="btn" data-act="save">بررسی و ذخیره</button>`);
  view.actions.save = () => {
    const input = readForm(view.el, fields);
    const changes = [];
    for (const f of fields) {
      let next = input[f.name];
      if (f.type === 'list') {
        next = next.split(/[,،\s]+/).filter(Boolean).map((x) => Number(x.replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 1776)));
        if (!next.length || next.some((x) => !Number.isSafeInteger(x) || x < 0)) throw new PanelError(null, `«${f.label}» باید فقط عدد باشد.`);
      }
      if (f.type === 'number' && !Number.isSafeInteger(next)) throw new PanelError(null, `«${f.label}» باید عدد صحیح باشد.`);
      const old = values[f.section]?.[f.name] ?? f.value;
      if (JSON.stringify(next) !== JSON.stringify(f.type === 'toggle' ? Boolean(old) : old ?? '')) changes.push({ f, old, next });
    }
    if (!changes.length) { toast('چیزی تغییر نکرده است'); return; }
    formSheet({
      title: 'تأیید تغییرات', fields: [], submit: 'ذخیره',
      intro: html`${changes.some((c) => c.f.name === 'maintenanceMode' && c.next) ? html`<div class="notice notice-warn">${icon('alert')}<span>با روشن شدن حالت تعمیر، کاربران عادی فقط پیام تعمیر را می‌بینند.</span></div>` : ''}
        ${section(null, changes.map(({ f, old, next }) => cell({ title: f.label, sub: html`${show(f, old)} ← <b>${show(f, next)}</b>`, lines: 2 })))}`,
      async onSubmit() {
        const bySection = {};
        for (const { f, next } of changes) (bySection[f.section] ??= {})[f.name] = next;
        for (const [key, value] of Object.entries(bySection)) await callEndpoint('updateSettings', { section: key, value });
        await changed('تنظیمات ذخیره شد');
      },
    });
  };
}

definePage('settings', {
  title: (p) => PAGES[p.section].title,
  async render(view, { section: key }) {
    const { settings } = await callEndpoint('getSettings');
    editor(view, PAGES[key].groups, settings);
  },
});

definePage('media', {
  title: 'انواع پیام',
  async render(view) {
    const { mediaTypes } = await callEndpoint('getSettings');
    view.set(section('در گفتگو مجاز است', mediaTypes.map((m) => {
      const [label, ic] = MEDIA[m.key] ?? [m.key, 'file'];
      return html`<div class="cell"><span class="tile tile-${m.enabled ? 'blue' : 'gray'}">${icon(ic)}</span><span class="cell-main"><span class="cell-title">${label}</span>${['text', 'location', 'contact', 'poll', 'sticker'].includes(m.key) ? '' : html`<button class="cell-sub" data-act="limit" data-key="${m.key}" style="color:var(--accent)">تا ${bytes(m.maxBytes)}</button>`}</span>${switchInput(m.key, m.enabled, `aria-label="${label}"`)}</div>`;
    }), { foot: 'برای تغییر سقف حجم روی مقدار آن بزنید.' }));
    view.onChange = async (el) => {
      if (el.type !== 'checkbox') return;
      el.disabled = true;
      try {
        await callEndpoint('updateSettings', { mediaType: { key: el.name, enabled: el.checked } });
        await changed(`${MEDIA[el.name]?.[0] ?? el.name} ${el.checked ? 'مجاز شد' : 'غیرفعال شد'}`);
      } catch (error) { el.checked = !el.checked; el.disabled = false; toast(error.message, 'bad'); }
    };
    view.actions.limit = ({ key }) => {
      const m = mediaTypes.find((x) => x.key === key);
      formSheet({ title: `سقف حجم ${MEDIA[key]?.[0] ?? key}`, fields: [{ name: 'mb', label: 'مگابایت', type: 'number', required: true, min: 0.01, maxValue: 50, value: Math.round((m.maxBytes / 1048576) * 100) / 100 }], onSubmit: async (v) => { await callEndpoint('updateSettings', { mediaType: { key, maxBytes: Math.round(v.mb * 1048576) } }); await changed('سقف حجم ذخیره شد'); } });
    };
  },
});

// ---------------------------------------------------------------- store ----
definePage('store', {
  title: 'فروشگاه و قیمت‌ها',
  async render(view) {
    const d = await callEndpoint('getCommerce');
    const packageForm = (p) => formSheet({
      title: p ? 'ویرایش بسته سکه' : 'بسته سکه تازه',
      fields: [
        ...(p ? [] : [{ name: 'id', label: 'شناسه انگلیسی', required: true, max: 32, dir: 'ltr', placeholder: 'coins_500' }]),
        { name: 'coins', label: 'تعداد سکه', type: 'number', required: true, min: 1, maxValue: 100000, value: p?.coins },
        { name: 'starsPrice', label: 'قیمت (Stars)', type: 'number', required: true, min: 1, maxValue: 100000, value: p?.starsPrice },
        { name: 'labelFa', label: 'عنوان فارسی', max: 64, value: p?.labelFa, hint: 'خالی بماند، خودکار ساخته می‌شود.' },
        { name: 'labelEn', label: 'عنوان انگلیسی', max: 64, dir: 'ltr', value: p?.labelEn }, { name: 'labelRu', label: 'عنوان روسی', max: 64, dir: 'ltr', value: p?.labelRu },
        { name: 'sortOrder', label: 'ترتیب نمایش', type: 'number', min: 0, maxValue: 999, value: p?.sortOrder ?? d.packages.length + 1 },
        { name: 'active', label: 'قابل خرید', type: 'toggle', value: p?.active ?? true },
      ],
      async onSubmit(v) {
        if (!p && d.packages.some((x) => x.id === v.id)) throw new PanelError(null, 'بسته‌ای با این شناسه وجود دارد.');
        const labels = Object.fromEntries(['labelFa', 'labelEn', 'labelRu'].filter((k) => v[k]).map((k) => [k, v[k]]));
        await callEndpoint('updateCommerce', { action: 'upsert_package', id: p?.id ?? v.id, coins: v.coins, starsPrice: v.starsPrice, sortOrder: v.sortOrder ?? 0, active: v.active, ...labels });
        await changed('بسته ذخیره شد');
      },
    });
    const live = (p) => p.active && !(p.expiresAt && new Date(p.expiresAt) < new Date()) && p.usedCount < p.maxUses;
    view.set(html`
      ${section('بسته‌های سکه', [
        ...d.packages.map((p, i) => cell({ icon: 'package', tone: p.active ? 'green' : 'gray', title: plain(p.labelFa), sub: `${num(p.coins)} سکه${p.active ? '' : ' · غیرفعال'}`, value: `${num(p.starsPrice)} Stars`, act: 'package', data: { i } })),
        cell({ icon: 'plus', tone: 'blue', title: 'بسته تازه', act: 'package', data: { i: -1 }, chevron: false }),
      ])}
      ${section('کدهای تخفیف', [
        ...d.promos.map((p, i) => cell({ icon: 'ticket', tone: live(p) ? 'orange' : 'gray', title: html`<span dir="ltr">${p.code}</span>`, sub: `${num(p.usedCount)} از ${num(p.maxUses)} استفاده${p.expiresAt ? ` · تا ${dateOnly(p.expiresAt)}` : ''}`, value: `${num(p.value)}٪`, badge: live(p) ? null : ['غیرفعال', 'mute'], act: 'promo', data: { i }, chevron: false })),
        cell({ icon: 'plus', tone: 'blue', title: 'کد تازه', act: 'promo-new', chevron: false }),
      ])}
      ${section('قیمت‌ها', [
        cell({ icon: 'gift', tone: 'violet', title: 'محصول‌ها و هدیه‌ها', sub: 'VIP، پاس پیام، قالب‌ها، هدیه‌ها', act: 'open', data: { page: 'prices' } }),
        cell({ icon: 'sliders', tone: 'teal', title: 'نرخ سکه', sub: `هر Star برابر ${num(d.store.coinsPerStar)} سکه`, act: 'open', data: { page: 'rates' } }),
      ])}`);
    Object.assign(view.actions, {
      package: ({ i }) => packageForm(d.packages[Number(i)]),
      promo: ({ i }) => {
        const p = d.promos[Number(i)];
        confirmSheet({ title: `کد ${p.code}`, message: p.active ? 'این کد غیرفعال شود؟ کاربران دیگر نمی‌توانند از آن استفاده کنند.' : 'این کد دوباره فعال شود؟', submit: p.active ? 'غیرفعال کن' : 'فعال کن', danger: p.active, onConfirm: async () => { await callEndpoint('updateCommerce', { action: 'toggle_promo', code: p.code, active: !p.active }); await changed(p.active ? 'کد غیرفعال شد' : 'کد فعال شد'); } });
      },
      'promo-new': () => formSheet({
        title: 'کد تخفیف تازه', submit: 'ساخت کد',
        fields: [{ name: 'code', label: 'کد', required: true, max: 32, dir: 'ltr', placeholder: 'NOWRUZ' }, { name: 'value', label: 'درصد تخفیف', type: 'number', required: true, min: 1, maxValue: 90 }, { name: 'maxUses', label: 'سقف استفاده', type: 'number', required: true, min: 1, maxValue: 100000, value: 100 }, { name: 'expiresAt', label: 'پایان اعتبار (اختیاری)', type: 'datetime' }],
        onSubmit: async (v) => { await callEndpoint('updateCommerce', { action: 'create_promo', ...v, expiresAt: v.expiresAt ? new Date(v.expiresAt).toISOString() : null }); await changed('کد ساخته شد'); },
      }),
    });
  },
});
definePage('prices', {
  title: 'قیمت محصول‌ها و هدیه‌ها',
  async render(view) {
    const { catalog, monetization } = await callEndpoint('getCommerce');
    const product = Object.entries(catalog.products).map(([k, p]) => ({ ...n('monetization', k, plain(p.fa)), value: p.defaultPrice }));
    const gift = Object.entries(catalog.visualGifts).filter(([k]) => k !== 'rose' && k !== 'teddy').map(([k, g]) => n('monetization', k, `${g.emoji} ${g.fa}`, 0, 49));
    editor(view, [['محصول‌ها (سکه)', product], ['هدیه‌ها (سکه)', gift], ['موارد دیگر', [n('monetization', 'reconnectToman', 'اتصال دوباره (تومان)', 0, undefined, 'با نرخ تومان هر سکه به سکه تبدیل می‌شود.'), n('monetization', 'emojiStars', 'ست ایموجی (Stars)', 1)]]], { monetization },
      html`<p class="group-foot">قیمت گل (${num(monetization.rose)} سکه) و عروسک خرسی (${num(monetization.teddy)} سکه) ثابت است و قیمت بقیه هدیه‌ها باید از عروسک خرسی کمتر باشد.</p>`);
  },
});
definePage('rates', {
  title: 'نرخ سکه',
  async render(view) {
    const { store } = await callEndpoint('getCommerce');
    editor(view, [['تبدیل', [n('store', 'coinsPerStar', 'سکه برای هر Star', 1), n('store', 'tomanPerCoin', 'تومان هر سکه', 1, undefined, 'برای محاسبه پورسانت دعوت و تبدیل کیف پول به سکه.')]], ['خرید دلخواه', [n('store', 'customMinCoins', 'حداقل سکه', 1), n('store', 'customMaxCoins', 'حداکثر سکه', 1)]]], { store });
  },
});

// --------------------------------------------------------------- admins ----
const PERMISSIONS = [
  ['کاربران', { 'users.view': 'دیدن کاربران', 'users.edit': 'یادداشت، برچسب، پیام و پاک کردن پروفایل', 'users.ban': 'مسدود و رفع مسدودی', 'users.coins': 'تغییر سکه و اشتراک' }],
  ['رسیدگی', { 'reports.view': 'دیدن گزارش‌ها', 'reports.resolve': 'تصمیم درباره گزارش‌ها', 'chats.view_reported': 'خواندن گفتگوی گزارش‌شده', 'moderation.manage': 'کلمه‌های ممنوع و نظارت خودکار', 'support.view': 'دیدن تیکت‌ها', 'support.reply': 'پاسخ به تیکت‌ها' }],
  ['مالی', { 'payments.view': 'دیدن پرداخت‌ها', 'withdrawals.manage': 'رسیدگی به برداشت‌ها', 'store.manage': 'فروشگاه و قیمت‌ها', 'economy.view': 'آمار مالی و تراکنش‌ها', 'economy.configure': 'تنظیم سکه و پاداش' }],
  ['ربات', { 'broadcast.send': 'پخش همگانی', 'settings.manage': 'تنظیمات عمومی', 'matching.configure': 'تنظیم جفت‌یابی', 'media.configure': 'انواع پیام مجاز' }],
  ['سیستم', { 'audit.view': 'گزارش عملیات', 'monitoring.view': 'وضعیت سیستم', 'monitoring.manage': 'اجرای وظیفه و صف پیام', 'backups.view': 'دیدن پشتیبان‌ها', 'backups.create': 'ساخت پشتیبان' }],
];
const ROLE_OPTIONS = ['senior_admin', 'moderator', 'support'].map((k) => [k, ROLES[k]]);
const adminCall = (action, input) => callEndpoint('manageAdmin', { action, ...input });

definePage('admins', {
  title: 'مدیران و دسترسی‌ها',
  async render(view) {
    const d = await callEndpoint('getAdmins');
    const name = (a) => a.user?.displayName || String(a.tgId);
    view.set(html`
      ${section('مالک', d.owners.map((o) => cell({ avatar: avatar(o.user?.id ?? o.tgId, name(o)), title: name(o), sub: String(o.tgId), badge: ['مالک', 'info'] })))}
      ${section('مدیران', [
        ...d.admins.map((a, i) => cell({ avatar: avatar(a.user?.id ?? a.tgId, name(a)), title: name(a), sub: `${ROLES[a.role] ?? a.role}${a.note ? ` · ${a.note}` : ''}${a.user ? ` · ${ago(a.user.lastSeenAt)}` : ''}`, badge: a.active ? null : ['غیرفعال', 'mute'], act: 'admin', data: { i }, chevron: false })),
        cell({ icon: 'plus', tone: 'blue', title: 'افزودن مدیر', act: 'add', chevron: false }),
      ])}
      ${section('دسترسی نقش‌ها', ROLE_OPTIONS.map(([key, label]) => cell({ icon: 'shield', tone: 'violet', title: label, sub: `${num(d.roles[key].permissions.length)} از ${num(d.assignable.length)} دسترسی`, act: 'open', data: { page: 'role', role: key } })), { foot: 'بازگشت Stars، خواندن همه گفتگوها و مدیریت مدیران فقط در اختیار مالک است.' })}`);
    const roleField = (value) => ({ name: 'role', label: 'نقش', type: 'choice', options: ROLE_OPTIONS, value });
    Object.assign(view.actions, {
      add: () => formSheet({
        title: 'افزودن مدیر', submit: 'افزودن',
        fields: [{ name: 'user', label: 'شناسه تلگرام، @آیدی یا شناسه عمومی', required: true, dir: 'ltr', hint: 'اگر هنوز ربات را شروع نکرده، شناسه عددی تلگرام لازم است.' }, roleField('support'), { name: 'note', label: 'توضیح (اختیاری)', max: 120 }],
        onSubmit: async (v) => { const r = await adminCall('add', v); await changed(r.notified ? 'مدیر اضافه شد و پیام دعوت گرفت' : 'مدیر اضافه شد؛ پیام دعوت به او نرسید'); },
      }),
      admin: ({ i }) => {
        const a = d.admins[Number(i)];
        menu(name(a), [
          { icon: 'edit', tone: 'blue', label: 'تغییر نقش و توضیح', run: () => formSheet({ title: name(a), fields: [roleField(a.role), { name: 'note', label: 'توضیح', max: 120, value: a.note }], onSubmit: async (v) => { await adminCall('update', { id: a.id, ...v }); await changed('ذخیره شد'); } }) },
          { icon: a.active ? 'lock' : 'check', tone: 'orange', label: a.active ? 'غیرفعال کردن موقت' : 'فعال کردن', run: async () => { await adminCall('update', { id: a.id, active: !a.active }); await changed(a.active ? 'دسترسی مدیر قطع شد' : 'مدیر فعال شد'); } },
          { icon: 'trash', tone: 'red', label: 'حذف مدیر', danger: true, run: () => confirmSheet({ title: 'حذف مدیر', message: `دسترسی ${name(a)} به پنل و دستورهای مدیریت قطع می‌شود.`, submit: 'حذف', danger: true, onConfirm: async () => { await adminCall('remove', { id: a.id }); await changed('مدیر حذف شد'); } }) },
        ]);
      },
    });
  },
});
definePage('role', {
  title: (p) => `دسترسی ${ROLES[p.role]}`,
  async render(view, { role }) {
    const { roles } = await callEndpoint('getAdmins');
    const own = new Set(roles[role].permissions);
    view.set(html`${PERMISSIONS.map(([title, list]) => section(title, Object.entries(list).map(([key, label]) => fieldBlock({ name: key, label, type: 'toggle', value: own.has(key) }))))}
      <button class="btn" data-act="save">ذخیره دسترسی‌ها</button><button class="btn btn-soft" data-act="reset">بازگشت به پیش‌فرض</button>`);
    view.actions.save = (_d, button) => run(button, async () => {
      const permissions = [...view.el.querySelectorAll('input:checked')].map((x) => x.name);
      await adminCall('set_permissions', { role, permissions });
      await changed(`دسترسی ${ROLES[role]} ذخیره شد`);
    });
    view.actions.reset = () => confirmSheet({ title: 'بازگشت به پیش‌فرض', message: `دسترسی‌های ${ROLES[role]} به حالت اولیه برمی‌گردد.`, submit: 'بازگشت', onConfirm: async () => { await adminCall('set_permissions', { role, reset: true }); await changed('به پیش‌فرض برگشت'); } });
  },
});

// -------------------------------------------------------------- backups ----
definePage('backups', {
  title: 'پشتیبان‌گیری',
  async render(view) {
    const allowed = can('backups.create');
    const [{ backups }, config] = await Promise.all([callEndpoint('triggerBackup', { listOnly: true }), allowed ? callEndpoint('getSettings') : null]);
    const status = { completed: ['کامل', 'good'], running: ['در حال ساخت', 'warn'], failed: ['ناموفق', 'bad'] };
    view.items = backups;
    view.set(html`
      ${allowed ? html`<button class="btn" data-act="create">${icon('database')} ساخت پشتیبان</button>
        ${section(null, fieldBlock({ name: 'autoBackupEnabled', label: 'پشتیبان خودکار روزانه', type: 'toggle', hint: 'هر شب ساعت ۳ به وقت تهران', value: config.settings.backup?.autoBackupEnabled }))}` : ''}
      ${backups.length ? group('پشتیبان‌های اخیر', backups.map((b, i) => cell({ icon: 'database', tone: b.status === 'failed' ? 'red' : 'teal', title: dateTime(b.createdAt), sub: `${bytes(b.bytes)} · ${b.triggeredBy === 'schedule' ? 'خودکار' : 'دستی'}`, badge: status[b.status], act: 'backup', data: { i }, chevron: false }))) : empty('database', 'هنوز پشتیبانی ساخته نشده')}`);
    view.onChange = async (el) => {
      if (el.name !== 'autoBackupEnabled') return;
      el.disabled = true;
      try { await callEndpoint('updateSettings', { section: 'backup', value: { autoBackupEnabled: el.checked } }); await changed(el.checked ? 'پشتیبان خودکار روشن شد' : 'پشتیبان خودکار خاموش شد'); } catch (error) { el.checked = !el.checked; el.disabled = false; toast(error.message, 'bad'); }
    };
    Object.assign(view.actions, {
      create: () => confirmSheet({ title: 'ساخت پشتیبان', message: 'فایل رمزنگاری‌شده پشتیبان ساخته و به چت شما با ربات ارسال می‌شود.', submit: 'بساز', onConfirm: async () => { await callEndpoint('triggerBackup', {}); await changed('ساخت پشتیبان شروع شد'); } }),
      backup: ({ i }) => {
        const b = backups[Number(i)];
        sheet({ title: `پشتیبان ${num(b.id)}`, body: section(null, [kv('وضعیت', badge(status[b.status])), kv('زمان', dateTime(b.createdAt)), kv('حجم', bytes(b.bytes)), kv('تعداد فایل', num(b.parts)), kv('رمزنگاری', b.encrypted ? 'دارد' : 'ندارد'), b.sha256 && kv('SHA-256', `${b.sha256.slice(0, 16)}…`, { ltr: true, copy: b.sha256 }), b.error && kv('خطا', b.error)]) });
      },
    });
  },
});
