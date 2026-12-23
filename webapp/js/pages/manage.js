// Configuration: settings, media rules, store, administrators, backups.
import { ago, bytes, callEndpoint, can, dateOnly, dateTime, ERRORS, html, icon, isOwner, MEDIA, num, PanelError, ROLES } from '../core.js';
import { avatar, back, badge, cell, changed, closeSheet, confirmSheet, definePage, empty, fieldBlock, formSheet, group, kv, menu, open, plain, readForm, run, section, sheet, switchInput, toast } from '../ui.js';

const n = (section_, name, label, min = 0, maxValue = undefined, hint = '') => ({ section: section_, name, label, type: 'number', min, maxValue, hint, required: true });
const t = (section_, name, label, hint = '') => ({ section: section_, name, label, type: 'toggle', hint });

// Only fields the bot actually reads are listed here.
const PAGES = {
  general: { title: 'تنظیمات عمومی', groups: [
    ['دسترسی', [t('app', 'maintenanceMode', 'حالت تعمیر', 'ربات فقط به مدیران پاسخ می‌دهد'), { section: 'app', name: 'maintenanceMessage', label: 'پیام حالت تعمیر', type: 'textarea', rows: 2, max: 500, hint: 'خالی باشد، متن آماده به زبان هر کاربر نشان داده می‌شود.' }, t('app', 'allowNewRegistrations', 'ثبت‌نام کاربران جدید')]],
    ['قابلیت‌ها', [t('app', 'enableReferralSystem', 'دعوت دوستان'), t('app', 'enableDailyRewards', 'پاداش روزانه'), t('app', 'enableGenderFilter', 'فیلتر جنسیت در جستجو'), t('app', 'paymentsTelegramEnabled', 'خرید با Stars')]],
    ['محدودیت‌ها', [n('app', 'maxMessageLength', 'حداکثر طول پیام', 100, 4096), n('growth', 'maxFriends', 'حداکثر تعداد دوست', 1), n('privacy', 'chatRetentionDays', 'نگهداری پیام‌ها (روز)', 7, 3650, 'پیام‌های قدیمی‌تر در نگهداری روزانه حذف می‌شوند.')]],
  ] },
  economy: { title: 'پاداش و پورسانت', groups: [
    ['پاداش‌ها (سکه)', [n('economy', 'initialReward', 'هدیه ثبت‌نام'), n('economy', 'dailyBonus', 'پاداش روزانه', 1), n('economy', 'dailyStreakMax', 'سقف پاداش اضافه روزهای پیاپی', 0, 9, 'هر ۳ روز پیاپی یک سکه بیشتر'), n('economy', 'dailyQuestionReward', 'جواب سؤال روز'), n('economy', 'birthdayReward', 'هدیه تولد'), n('economy', 'referralRewardPerParty', 'دعوت، برای هر طرف')]],
    ['VIP هدیه', [n('economy', 'trialVipDays', 'VIP آزمایشی کاربر تازه (روز)', 0, 365, 'عدد ۰ یعنی خاموش.'), n('economy', 'inviteVipCount', 'چند دعوت برای VIP هدیه', 0, 1000, 'دعوت‌شده باید اولین چتش را انجام داده باشد. هر نفر یک بار؛ عدد ۰ یعنی خاموش.'), n('economy', 'inviteVipDays', 'مدت VIP هدیه دعوت (روز)', 1, 365)]],
    ['پورسانت دعوت', [n('economy', 'referralCommissionPercent', 'درصد از خرید', 0, 100), n('economy', 'referralMinWithdrawToman', 'حداقل برداشت (تومان)')]],
  ] },
  matching: { title: 'جفت‌یابی', groups: [
    ['', [t('matching', 'enabled', 'چت رندوم')]],
    ['زمان و ظرفیت', [n('matching', 'maxQueueSize', 'ظرفیت صف', 1), n('matching', 'searchTimeoutSec', 'مهلت جستجو (ثانیه)', 60), n('matching', 'idleTimeoutSec', 'پایان گفتگوی بی‌فعالیت (ثانیه)', 120), n('matching', 'repeatMatchCooldownMin', 'فاصله جفت تکراری (دقیقه)'), n('matching', 'preferenceRelaxSec', 'انتظار برای جنس مخالف (ثانیه)', 0, 3600, 'فقط برای کسی که خودش انتخابی نکرده؛ بعد از این مدت همه برایش باز می‌شوند.')]],
  ] },
  moderation: { title: 'نظارت خودکار', groups: [
    ['فیلتر پیام', [t('moderation', 'blockUrls', 'مسدود کردن لینک'), t('moderation', 'blockTelegramHandles', 'مسدود کردن آیدی تلگرام'), t('moderation', 'blockPhoneNumbers', 'مسدود کردن شماره تلفن'), t('moderation', 'blockInstagramIds', 'مسدود کردن آیدی اینستاگرام'),
      { section: 'moderation', name: 'profanityEscalationHours', label: 'مدت مسدودی فحاشی (ساعت)', type: 'list', dir: 'ltr', required: true, hint: 'به ترتیب تکرار، با ویرگول. مورد آخر تکرار می‌شود. مسدودی دائمی فقط به دست مدیر است.' }]],
    ['بررسی پروفایل', [{ section: 'moderation', name: 'profileReview', label: 'عکس، ویدیو و «درباره من»', type: 'select', options: [['before', 'بعد از تأیید نمایش داده شود'], ['after', 'فوری نمایش داده شود، بعد بررسی شود']] }]],
    ['ضد اسپم', [t('antispam', 'enabled', 'ضد اسپم', 'با هر تخلف امتیاز اضافه می‌شود و با گذشت زمان کم می‌شود. خودش کسی را مسدود نمی‌کند.'), n('antispam', 'floodMessages', 'سقف پیام پشت سر هم', 1), n('antispam', 'floodSeconds', 'در بازه (ثانیه)', 1), n('antispam', 'repeatMessages', 'سقف ارسال یک متن تکراری در ۱۰ دقیقه', 1), n('antispam', 'strangersPerHour', 'سقف پیام به افراد تازه در ساعت', 1)]],
    ['پله‌های ضد اسپم (امتیاز)', [n('antispam', 'warnAt', 'تذکر از', 1), n('antispam', 'slowAt', 'کند شدن از', 1), n('antispam', 'slowSeconds', 'فاصله پیام‌ها در حالت کند (ثانیه)', 1), n('antispam', 'pauseAt', 'توقف موقت از', 1), n('antispam', 'pauseMinutes', 'مدت توقف (دقیقه)', 1), n('antispam', 'reviewAt', 'معرفی به مدیران از', 1), n('antispam', 'fadePerHour', 'کم شدن امتیاز در ساعت', 1)]],
    ['مسدودی خودکار با گزارش', [n('moderation', 'autoBanReportThreshold', 'تعداد گزارش معتبر', 2), n('moderation', 'autoBanWindowHours', 'در بازه (ساعت)', 1), n('moderation', 'autoBanDurationHours', 'مدت مسدودی (ساعت)', 1), n('moderation', 'autoBanMinReporterAgeHours', 'حداقل عمر حساب گزارش‌دهنده (ساعت)'), n('moderation', 'autoBanMinReporterChats', 'حداقل گفتگوی گزارش‌دهنده')]],
    ['شرط ثبت گزارش', [n('moderation', 'reportMinChatSeconds', 'حداقل مدت گفتگو (ثانیه)'), n('moderation', 'reportMinPartnerMessages', 'حداقل پیام طرف مقابل'), n('moderation', 'reportDailyLimit', 'سقف گزارش روزانه', 1), n('moderation', 'reportFalseLimit', 'گزارش فیک تا تعلیق', 1), n('moderation', 'reportSuspendDays', 'مدت تعلیق گزارش (روز)', 1)]],
  ] },
};

const inline = (field, value) => (field.type === 'number' ? html`<div class="field inline">${innerField(field, value)}</div>` : fieldBlock(field.type === 'list' ? { ...field, type: 'text' } : field, field.type === 'list' ? value.join(', ') : value));
function innerField(f, value) {
  return html`<label for="f-${f.name}">${f.label}</label><input id="f-${f.name}" name="${f.name}" type="text" inputmode="numeric" dir="ltr" value="${value ?? ''}">${f.hint ? html`<p class="hint">${f.hint}</p>` : ''}`;
}
const show = (field, v) => (field.type === 'select' ? field.options.find(([key]) => key === v)?.[1] ?? '—' : field.type === 'toggle' ? (v ? 'روشن' : 'خاموش') : Array.isArray(v) ? v.map(num).join('، ') : typeof v === 'number' ? num(v) : String(v || '—'));

// Shared editor: nothing is written until the list of changes is confirmed.
function editor(view, groups, values, foot = null, after = null) {
  const fields = groups.flatMap(([, list]) => list);
  view.set(html`<form class="form" data-submit="save">${groups.map(([title, list]) => section(title, list.map((f) => inline(f, values[f.section]?.[f.name] ?? f.value))))}</form>${foot}<button class="btn" data-act="save">بررسی و ذخیره</button>${after}`);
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
        ${section(null, changes.map(({ f, old, next }) => cell({ title: f.label, sub: html`<b>${show(f, next)}</b> به‌جای ${show(f, old)}`, lines: 2 })))}`,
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
  title: 'فروشگاه',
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
    const names = Object.fromEntries([...Object.entries(d.catalog.products), ...Object.entries(d.catalog.visualGifts)].map(([k, item]) => [k, plain(item.fa)]));
    const products = Object.keys(d.catalog.products).map((k) => [k, names[k]]);
    const live = (p) => p.active && !(p.expiresAt && new Date(p.expiresAt) < new Date()) && p.usedCount < p.maxUses;
    view.set(html`
      ${section('بسته‌های سکه', [
        ...d.packages.map((p, i) => cell({ icon: 'package', tone: p.active ? 'green' : 'gray', title: plain(p.labelFa), sub: `${num(p.coins)} سکه${p.active ? '' : ' · غیرفعال'}`, value: `${num(p.starsPrice)} Stars`, act: 'package', data: { i } })),
        cell({ icon: 'plus', tone: 'blue', title: 'بسته تازه', act: 'package', data: { i: -1 }, chevron: false }),
      ])}
      ${section('کدهای تخفیف', [
        ...d.promos.map((p, i) => cell({ icon: 'ticket', tone: live(p) ? 'orange' : 'gray', title: html`<span dir="ltr">${p.code}</span>`, sub: `${p.skuFilter ? `${names[p.skuFilter] ?? p.skuFilter} · ` : ''}${num(p.usedCount)} از ${num(p.maxUses)} استفاده${p.expiresAt ? ` · تا ${dateOnly(p.expiresAt)}` : ''}`, value: `${num(p.value)}٪`, badge: live(p) ? null : ['غیرفعال', 'mute'], act: 'promo', data: { i }, chevron: false })),
        cell({ icon: 'plus', tone: 'blue', title: 'کد تازه', act: 'promo-new', chevron: false }),
      ])}
      ${section('قیمت‌ها', [
        cell({ icon: 'gift', tone: 'violet', title: 'هزینه‌ها و قیمت‌ها', sub: 'VIP، پیام بی‌نهایت، قالب‌ها، هدیه‌ها', act: 'open', data: { page: 'costs' } }),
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
        fields: [{ name: 'code', label: 'کد', required: true, max: 32, dir: 'ltr', placeholder: 'NOWRUZ' }, { name: 'value', label: 'درصد تخفیف', type: 'number', required: true, min: 1, maxValue: 90 }, { name: 'maxUses', label: 'سقف استفاده', type: 'number', required: true, min: 1, maxValue: 100000, value: 100 }, { name: 'skuFilter', label: 'برای کدام خرید؟', type: 'select', options: [['', 'همهٔ محصول‌های فروشگاه'], ...products] }, { name: 'expiresAt', label: 'پایان اعتبار (اختیاری)', type: 'datetime' }],
        onSubmit: async (v) => { await callEndpoint('updateCommerce', { action: 'create_promo', ...v, expiresAt: v.expiresAt ? new Date(v.expiresAt).toISOString() : null }); await changed('کد ساخته شد'); },
      }),
    });
  },
});
// Every price a member can be charged, each group only for those who may edit it.
definePage('costs', {
  title: 'هزینه‌ها و قیمت‌ها',
  async render(view) {
    const [settings, commerce] = await Promise.all([
      can('economy.configure') ? callEndpoint('getSettings').then((r) => r.settings) : null,
      can('store.manage') ? callEndpoint('getCommerce') : null,
    ]);
    const groups = [];
    const values = {};
    if (settings) {
      values.economy = settings.economy;
      groups.push(['گفتگو و پیام (سکه)', [
        n('economy', 'messageCost', 'هر پیام در چت رندوم'), n('economy', 'anonMessageCost', 'هر پیام ناشناس'),
        n('economy', 'profileMessageCost', 'پیام به پروفایل‌ها', 0, undefined, 'بعد از تمام شدن پیام‌های رایگان روز'), n('economy', 'freeProfileMessages', 'پیام رایگان به پروفایل‌ها (در روز)'),
      ]]);
    }
    if (commerce) {
      const { catalog } = commerce;
      values.monetization = commerce.monetization;
      groups.push(
        ['محصول‌ها (سکه)', Object.entries(catalog.products).map(([k, p]) => ({ ...n('monetization', k, plain(p.fa)), value: p.defaultPrice }))],
        ['هدیه‌ها (سکه)', Object.entries(catalog.visualGifts).map(([k, g]) => n('monetization', k, `${g.emoji} ${g.fa}`))],
        ['موارد دیگر', [n('monetization', 'reconnectCoins', 'اتصال دوباره (سکه)'), n('monetization', 'emojiStars', 'ست ایموجی (Stars)', 1, 10000)]],
      );
    }
    editor(view, groups, values, html`<p class="group-foot">عدد ۰ یعنی رایگان. قیمت تازه بعد از ذخیره برای همه کاربران اعمال می‌شود.</p>`, commerce ? section('خرید سکه', [
        cell({ icon: 'package', tone: 'green', title: 'بسته‌های سکه و کد تخفیف', act: 'open', data: { page: 'store' } }),
        cell({ icon: 'sliders', tone: 'teal', title: 'نرخ سکه', act: 'open', data: { page: 'rates' } }),
      ]) : null);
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
  ['مالی', { 'payments.view': 'دیدن پرداخت‌ها', 'withdrawals.manage': 'رسیدگی به برداشت‌ها', 'store.manage': 'فروشگاه و قیمت محصول‌ها', 'economy.view': 'آمار مالی و تراکنش‌ها', 'economy.configure': 'هزینه پیام، پاداش و پورسانت' }],
  ['ربات', { 'broadcast.send': 'پخش همگانی', 'ads.manage': 'لینک‌های تبلیغاتی', 'settings.manage': 'تنظیمات عمومی', 'matching.configure': 'تنظیم جفت‌یابی', 'media.configure': 'انواع پیام مجاز' }],
  ['سیستم', { 'audit.view': 'گزارش عملیات', 'monitoring.view': 'وضعیت سیستم', 'monitoring.manage': 'اجرای وظیفه و صف پیام', 'backups.view': 'دیدن پشتیبان‌ها', 'backups.create': 'ساخت پشتیبان' }],
];
const ROLE_OPTIONS = ['senior_admin', 'moderator', 'support'].map((k) => [k, ROLES[k]]);
const roleField = (value, hint) => ({ name: 'role', label: 'نقش', type: 'choice', options: ROLE_OPTIONS, value, hint });
const adminCall = (action, input) => callEndpoint('manageAdmin', { action, ...input });

definePage('admins', {
  title: 'مدیران و دسترسی‌ها',
  async render(view) {
    const d = await callEndpoint('getAdmins');
    const name = (a) => a.user?.displayName || String(a.tgId);
    view.set(html`
      ${section('مالک', d.owners.map((o) => cell({ avatar: avatar(o.user?.id ?? o.tgId, name(o)), title: name(o), sub: String(o.tgId), badge: ['مالک', 'info'] })))}
      ${section('مدیران', [
        ...d.admins.map((a) => cell({ avatar: avatar(a.user?.id ?? a.tgId, name(a)), title: name(a), sub: `${ROLES[a.role] ?? a.role} · ${num(a.permissions.length - 1)} دسترسی${a.note ? ` · ${a.note}` : ''}`, badge: a.active ? null : ['غیرفعال', 'mute'], act: 'open', data: { page: 'access', id: a.id } })),
        cell({ icon: 'plus', tone: 'blue', title: 'افزودن مدیر', act: 'add', chevron: false }),
      ], { foot: 'برای روشن و خاموش کردن بخش‌های هر مدیر، روی نام او بزنید.' })}
      ${section('دسترسی پیش‌فرض نقش‌ها', ROLE_OPTIONS.map(([key, label]) => cell({ icon: 'shield', tone: 'violet', title: label, sub: `${num(d.roles[key].permissions.length - 1)} از ${num(d.assignable.length - 1)} دسترسی`, act: 'open', data: { page: 'role', role: key } })), { foot: 'بازگشت Stars، خواندن همه گفتگوها و مدیریت مدیران فقط در اختیار مالک است.' })}`);
    view.actions.add = () => formSheet({
      title: 'افزودن مدیر', submit: 'افزودن و تعیین دسترسی',
      fields: [{ name: 'user', label: 'شناسه تلگرام، @آیدی یا شناسه عمومی', required: true, dir: 'ltr', hint: 'اگر هنوز ربات را شروع نکرده، شناسه عددی تلگرام لازم است.' }, roleField('support', 'دسترسی‌های اولیه از نقش می‌آید و در صفحه بعد برای هر بخش قابل تغییر است.'), { name: 'note', label: 'توضیح (اختیاری)', max: 120 }],
      onSubmit: async (v) => {
        const r = await adminCall('add', v);
        await changed(r.notified ? 'مدیر اضافه شد و پیام دعوت گرفت' : 'مدیر اضافه شد؛ پیام دعوت به او نرسید');
        open('access', { id: r.id });
      },
    });
  },
});

// One administrator: every section has its own switch, saved as soon as it is tapped.
definePage('access', {
  title: 'دسترسی مدیر',
  async render(view, { id }) {
    const a = (await callEndpoint('getAdmins')).admins.find((x) => x.id === Number(id));
    if (!a) { view.set(empty('lock', 'این مدیر حذف شده است')); return; }
    const name = a.user?.displayName || String(a.tgId);
    const own = new Set(a.permissions);
    view.set(html`
      ${section(null, [
        cell({ avatar: avatar(a.user?.id ?? a.tgId, name), title: name, sub: `${a.tgId}${a.user ? ` · ${ago(a.user.lastSeenAt)}` : ''}` }),
        fieldBlock({ name: 'active', label: 'مدیر فعال است', type: 'toggle', hint: 'خاموش باشد، هیچ بخشی برای او باز نمی‌شود.', value: a.active }),
        cell({ icon: 'edit', tone: 'blue', title: 'نقش و توضیح', sub: a.note, value: ROLES[a.role] ?? a.role, act: 'edit' }),
      ])}
      ${PERMISSIONS.map(([title, list]) => section(title, Object.entries(list).map(([key, label]) => fieldBlock({ name: key, label, type: 'toggle', value: own.has(key) }))))}
      <p class="group-foot">هر تغییر همان لحظه ذخیره می‌شود. بازگشت Stars، خواندن همه گفتگوها و مدیریت مدیران فقط در اختیار مالک است.</p>
      ${section(null, [
        a.custom && cell({ icon: 'undo', tone: 'orange', title: 'بازگشت به دسترسی نقش', act: 'reset', chevron: false }),
        cell({ icon: 'trash', tone: 'red', title: 'حذف مدیر', act: 'remove', chevron: false, danger: true }),
      ])}`);
    const switches = () => [...view.el.querySelectorAll('input[type=checkbox]')];
    view.onChange = async (el) => {
      if (el.type !== 'checkbox') return;
      const on = el.checked;
      // One at a time: each answer carries the full list, including linked switches.
      switches().forEach((x) => { x.disabled = true; });
      try {
        await (el.name === 'active' ? adminCall('update', { id: a.id, active: on }) : adminCall('set_permission', { id: a.id, permission: el.name, on }));
        await changed(on ? 'روشن شد' : 'خاموش شد');
      } catch (error) {
        el.checked = !on;
        switches().forEach((x) => { x.disabled = false; });
        toast(error.message, 'bad');
      }
    };
    Object.assign(view.actions, {
      edit: () => formSheet({
        title: name, fields: [roleField(a.role, 'با تغییر نقش، دسترسی‌ها به پیش‌فرض نقش تازه برمی‌گردد.'), { name: 'note', label: 'توضیح', max: 120, value: a.note }],
        onSubmit: async (v) => { await adminCall('update', { id: a.id, ...v }); await changed('ذخیره شد'); },
      }),
      reset: () => confirmSheet({ title: 'بازگشت به دسترسی نقش', message: `دسترسی‌های ${name} مثل نقش «${ROLES[a.role]}» می‌شود.`, submit: 'بازگشت', onConfirm: async () => { await adminCall('reset_permissions', { id: a.id }); await changed('دسترسی‌ها به نقش برگشت'); } }),
      remove: () => confirmSheet({
        title: 'حذف مدیر', message: `دسترسی ${name} به پنل و دستورهای مدیریت قطع می‌شود.`, submit: 'حذف', danger: true,
        onConfirm: async (_v, s) => { await adminCall('remove', { id: a.id }); s.busy = false; s.close(); back(); await changed('مدیر حذف شد'); },
      }),
    });
  },
});
definePage('role', {
  title: (p) => `دسترسی پیش‌فرض ${ROLES[p.role]}`,
  async render(view, { role }) {
    const { roles } = await callEndpoint('getAdmins');
    const own = new Set(roles[role].permissions);
    view.set(html`<p class="lead">برای مدیرانی که دسترسی جداگانه ندارند.</p>${PERMISSIONS.map(([title, list]) => section(title, Object.entries(list).map(([key, label]) => fieldBlock({ name: key, label, type: 'toggle', value: own.has(key) }))))}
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
        ${section(null, [fieldBlock({ name: 'autoBackupEnabled', label: 'پشتیبان خودکار روزانه', type: 'toggle', hint: 'هر شب ساعت ۳ به وقت تهران', value: config.settings.backup?.autoBackupEnabled }), cell({ title: 'اعتبار هر پشتیبان', value: `${num(config.settings.backup?.retentionDays ?? 90)} روز`, act: 'retention' })], { foot: 'هر پشتیبان کلید جداگانه دارد. با پایان اعتبار، کلید آن نابود می‌شود و فایل دیگر باز نمی‌شود.' })}` : ''}
      ${isOwner() ? section(null, [cell({ icon: 'undo', tone: 'orange', title: 'بازگردانی', sub: 'بررسی فایل پشتیبان و برگرداندن داده‌ها', act: 'open', data: { page: 'restore' } })]) : ''}
      ${backups.length ? group('پشتیبان‌های اخیر', backups.map((b, i) => cell({ icon: 'database', tone: b.status === 'failed' ? 'red' : 'teal', title: dateTime(b.createdAt), sub: `${bytes(b.bytes)} · ${madeBy(b.triggeredBy)}`, badge: b.status === 'completed' && b.readable === false ? ['منقضی', 'mute'] : status[b.status], act: 'backup', data: { i }, chevron: false }))) : empty('database', 'هنوز پشتیبانی ساخته نشده')}`);
    view.onChange = async (el) => {
      if (el.name !== 'autoBackupEnabled') return;
      el.disabled = true;
      try { await callEndpoint('updateSettings', { section: 'backup', value: { autoBackupEnabled: el.checked } }); await changed(el.checked ? 'پشتیبان خودکار روشن شد' : 'پشتیبان خودکار خاموش شد'); } catch (error) { el.checked = !el.checked; el.disabled = false; toast(error.message, 'bad'); }
    };
    Object.assign(view.actions, {
      retention: () => formSheet({ title: 'اعتبار پشتیبان', fields: [{ name: 'retentionDays', label: 'روز', type: 'number', required: true, min: 1, maxValue: 3650, value: config.settings.backup?.retentionDays ?? 90, hint: 'فقط برای پشتیبان‌های بعدی.' }], onSubmit: async (v) => { await callEndpoint('updateSettings', { section: 'backup', value: v }); await changed('ذخیره شد'); } }),
      create: () => confirmSheet({ title: 'ساخت پشتیبان', message: 'فایل رمزنگاری‌شده پشتیبان ساخته و به چت شما با ربات ارسال می‌شود.', submit: 'بساز', onConfirm: async () => { await callEndpoint('triggerBackup', {}); await changed('ساخت پشتیبان شروع شد'); } }),
      backup: ({ i }) => {
        const b = backups[Number(i)];
        sheet({ title: `پشتیبان ${num(b.id)}`, body: section(null, [kv('وضعیت', badge(status[b.status])), kv('زمان', dateTime(b.createdAt)), kv('حجم', bytes(b.bytes)), kv('تعداد فایل', num(b.parts)), kv('رمزنگاری', b.encrypted ? 'دارد' : 'ندارد'), b.expiresAt && kv('پایان اعتبار', dateTime(b.expiresAt)), b.status === 'completed' && kv('قابل باز شدن', b.readable === false ? 'نه، کلیدش نابود شده' : 'بله'), b.sha256 && kv('SHA-256', `${b.sha256.slice(0, 16)}…`, { ltr: true, copy: b.sha256 }), b.error && kv('خطا', b.error)]) });
      },
    });
  },
});

const madeBy = (by) => ({ schedule: 'خودکار', after_deletion: 'بعد از حذف حساب', forwarded: 'فایل فرستاده‌شده' }[by] ?? (String(by).startsWith('before_restore') ? 'قبل از بازگردانی' : 'دستی'));
const RESTORE = { validating: ['در حال بررسی', 'warn'], validated: ['بررسی شد', 'info'], approved: ['در صف', 'warn'], running: ['در حال نوشتن', 'warn'], completed: ['کامل', 'good'], rolled_back: ['برگردانده شد', 'mute'], failed: ['ناموفق', 'bad'], cancelled: ['لغو شد', 'mute'] };
const RESTORED = { users: 'کاربر', chats: 'گفتگو', coinTransactions: 'تراکنش سکه', payments: 'پرداخت', withdrawalRequests: 'برداشت', reports: 'گزارش' };
definePage('restore', {
  title: 'بازگردانی',
  async render(view) {
    const act = (action, input = {}) => callEndpoint('restoreBackup', { action, ...input });
    const [d, { backups }] = await Promise.all([callEndpoint('restoreBackup'), callEndpoint('triggerBackup', { listOnly: true })]);
    const usable = backups.filter((b) => b.status === 'completed' && b.readable);
    const busy = d.runs.some((r) => ['validating', 'validated', 'approved', 'running'].includes(r.status));
    const why = (code) => ERRORS[String(code).split(':')[0]] ?? code;
    view.set(html`
      ${d.staging ? html`<div class="notice notice-warn">${icon('alert')}<span>این پایگاه داده برای بازگردانی علامت خورده است.</span></div>` : ''}
      ${section('بررسی فایل', [
        cell({ icon: 'database', tone: 'teal', title: 'از پشتیبان‌های همین ربات', sub: usable.length ? `${num(usable.length)} پشتیبان قابل باز شدن` : 'پشتیبان قابل باز شدنی نیست', ...(usable.length && !busy ? { act: 'pick' } : { chevron: false }) }),
        cell({ icon: 'mail', tone: 'blue', title: 'از فایل‌های فرستاده‌شده', sub: d.files.length ? `${num(d.files.length)} فایل رسیده است` : 'همه فایل‌های یک پشتیبان را برای ربات بفرستید', ...(d.files.length && !busy ? { act: 'forwarded' } : { chevron: false }) }),
      ], { foot: 'بررسی چیزی را عوض نمی‌کند: فایل دریافت، باز و شمرده می‌شود.' })}
      ${!d.staging ? section('نوشتن داده‌ها', [
        cell({ icon: 'lock', tone: 'gray', title: d.hasMembers ? 'روی این ربات ممکن نیست' : 'علامت زدن به‌عنوان پایگاه بازگردانی', sub: d.hasMembers ? 'کاربر واقعی یا پرداخت دارد و داده‌هایش از بین می‌رود' : 'فقط برای پایگاه خالی', lines: 2, ...(d.hasMembers ? { chevron: false } : { act: 'mark' }) }),
      ]) : ''}
      ${d.runs.length ? group('سابقه', d.runs.map((r, i) => cell({
        icon: 'undo', tone: 'orange', title: r.createdAtOfBackup ? `پشتیبان ${dateTime(r.createdAtOfBackup)}` : `بازگردانی ${num(r.id)}`, badge: RESTORE[r.status], lines: 2,
        sub: r.lastError ? why(r.lastError) : r.progress !== null ? `${num(r.progress)}٪` : dateTime(r.createdAt), act: 'run', data: { i },
      }))) : empty('undo', 'هنوز چیزی بررسی نشده')}`);
    const start = async (backupId) => { await act('validate', backupId ? { backupId } : {}); await changed('بررسی شروع شد؛ کمی بعد صفحه را تازه کنید'); };
    const doing = (s, action, input, message) => async (_d, button) => run(button, async () => {
      try { await act(action, input()); closeSheet(s()); await changed(message); } catch (error) { s().error(error.message); }
    });
    Object.assign(view.actions, {
      pick: () => menu('کدام پشتیبان؟', usable.map((b) => ({ icon: 'database', tone: 'teal', label: dateTime(b.createdAt), sub: bytes(b.bytes), run: () => start(b.id).catch((error) => toast(error.message, 'bad')) }))),
      forwarded: () => confirmSheet({ title: 'بررسی فایل‌ها', message: d.files.join('، '), submit: 'بررسی', onConfirm: () => start() }),
      mark: () => confirmSheet({ title: 'پایگاه بازگردانی', message: 'با بازگردانی، همه داده‌های فعلی این پایگاه با داده‌های پشتیبان عوض می‌شود. تا پایان کار، پیام خودکار و پخش همگانی فرستاده نمی‌شود.', submit: 'علامت بزن', onConfirm: async () => { await act('mark_staging'); await changed('علامت زده شد'); } }),
      run: ({ i }) => {
        const r = d.runs[Number(i)];
        const s = sheet({
          title: `بازگردانی ${num(r.id)}`,
          body: html`${section(null, [
            kv('وضعیت', badge(RESTORE[r.status])), r.lastError && kv('علت', why(r.lastError)), r.sha256 && kv('SHA-256', `${r.sha256.slice(0, 16)}…`, { ltr: true, copy: r.sha256 }),
            r.deleted > 0 && kv('حذف‌شده بعد از پشتیبان', `${num(r.deleted)} نفر برنمی‌گردند`),
          ])}
          ${r.rows ? section('تعداد در پشتیبان و الان', Object.entries(RESTORED).map(([key, label]) => kv(label, `${num(r.rows[key]?.[0] ?? 0)} در پشتیبان، ${num(r.rows[key]?.[1] ?? 0)} الان`))) : ''}
          ${r.settled ? section('متوقف شد تا تکرار نشود', [kv('گفتگوی باز', num(r.settled.chats)), kv('پیام در صف', num(r.settled.messages)), kv('پخش همگانی', num(r.settled.broadcasts)), kv('بازگشت Stars', num(r.settled.refunds)), kv('برداشت باز (بررسی کنید)', num(r.settled.withdrawals))]) : ''}
          ${r.status === 'validated' && d.staging ? html`<form class="form">${fieldBlock({ name: 'phrase', label: `برای شروع بنویسید: ${r.phrase}`, hint: 'همه داده‌های فعلی این پایگاه عوض می‌شود.' })}</form>` : ''}`,
          foot: r.status === 'validated' ? html`${d.staging ? html`<button class="btn btn-danger" data-act="approve">شروع بازگردانی</button>` : ''}<button class="btn btn-soft" data-act="cancel">بستن این بررسی</button>`
            : r.status === 'completed' && d.staging ? html`<button class="btn" data-act="accept">درست است، ربات باز شود</button><button class="btn btn-danger" data-act="rollback">برگرداندن به قبل</button>` : null,
          actions: {
            approve: doing(() => s, 'approve', () => ({ id: r.id, phrase: s.el.querySelector('[name="phrase"]').value }), 'بازگردانی شروع شد'),
            cancel: doing(() => s, 'cancel', () => ({ id: r.id }), 'بسته شد'),
            accept: doing(() => s, 'accept', () => ({ id: r.id }), 'ربات باز شد'),
            rollback: doing(() => s, 'rollback', () => ({ id: r.id }), 'برگرداندن شروع شد'),
          },
        });
      },
    });
  },
});
