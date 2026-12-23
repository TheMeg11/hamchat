import { callEndpoint, can, compact, dayMonth, html, icon, isOwner, num, percent, ROLES, session } from '../core.js';
import { barChart, cell, definePage, group, segmented, stat } from '../ui.js';

const SERIES = { registrations: ['عضو جدید', 'عضو'], chats: ['گفتگوی تازه', 'گفتگو'], stars: ['درآمد Stars', 'Stars'] };

function chartCard(view, trends) {
  const keys = Object.keys(SERIES).filter((k) => trends[k]);
  const key = keys.includes(view.series) ? view.series : keys[0];
  const values = trends[key];
  const picked = view.day;
  const total = values.reduce((a, b) => a + b, 0);
  return html`<div class="card pad" id="trend">
    ${segmented(keys.map((k) => [k, SERIES[k][0]]), key, 'series')}
    <div class="chart-head" style="margin-top:14px"><b>${num(picked === undefined ? total : values[picked])} <small>${SERIES[key][1]}</small></b><span>${picked === undefined ? '۱۴ روز گذشته' : dayMonth(trends.days[picked])}</span></div>
    ${barChart(values, trends.days.map(dayMonth))}</div>`;
}

definePage('home', {
  title: 'هم‌چت',
  async render(view) {
    // The first paint reuses the response that opened the panel.
    const dash = session.dashboard ?? await callEndpoint('getDashboard');
    delete session.dashboard;
    document.dispatchEvent(new CustomEvent('panel:session', { detail: dash }));
    const { stats: s, badges: b, alerts, trends } = dash;
    const pending = [
      b.reports && cell({ icon: 'flag', tone: 'red', title: 'گزارش‌های بررسی‌نشده', value: num(b.reports), act: 'open', data: { page: 'reports' } }),
      b.support && cell({ icon: 'support', tone: 'blue', title: 'تیکت‌های بی‌پاسخ', value: num(b.support), act: 'open', data: { page: 'support' } }),
      b.withdrawals && cell({ icon: 'bank', tone: 'green', title: 'درخواست‌های برداشت', value: num(b.withdrawals), act: 'open', data: { page: 'withdrawals' } }),
      b.profiles && cell({ icon: 'image', tone: 'violet', title: 'پروفایل‌های بررسی‌نشده', value: num(b.profiles), act: 'open', data: { page: 'profiles' } }),
      b.spam && cell({ icon: 'alert', tone: 'orange', title: 'مشکوک به اسپم', value: num(b.spam), act: 'open', data: { page: 'spam' } }),
      b.payments && cell({ icon: 'undo', tone: 'orange', title: 'بازگشت‌های نامشخص', value: num(b.payments), act: 'open', data: { page: 'payments', segment: 'refunds' } }),
      b.system && cell({ icon: 'bell', tone: 'gray', title: 'اعلان‌های سیستم', value: num(b.system), act: 'open', data: { page: 'system' } }),
    ];
    const paint = () => view.set(html`
      ${alerts.maintenance ? html`<div class="notice notice-warn">${icon('alert')}<span>حالت تعمیر روشن است و ربات به کاربران عادی پاسخ نمی‌دهد.</span></div>` : ''}
      ${alerts.registrationsClosed ? html`<div class="notice notice-warn">${icon('lock')}<span>ثبت‌نام کاربران جدید بسته است.</span></div>` : ''}
      ${alerts.stuckOutbox ? html`<div class="notice notice-bad">${icon('mail')}<span>${num(alerts.stuckOutbox)} پیام ارسال نشده و نیاز به بررسی دارد.</span></div>` : ''}
      <div class="stats">
        ${stat('کل کاربران', compact(s.users.total), `${num(s.users.new24h)} نفر امروز`)}
        ${stat('فعال امروز', compact(s.users.dau), `${percent(s.users.mau ? s.users.dau / s.users.mau : 0)} از فعالان ماه`)}
        ${stat('گفتگوی زنده', num(s.chats.active), `${num(s.chats.queue)} نفر در صف`)}
        ${s.economy ? stat('Stars این ماه', compact(s.economy.stars30d), `${compact(s.economy.starsTotal)} در کل`) : stat('کاربر VIP', num(s.users.vip), '')}
      </div>
      ${pending.some(Boolean) ? group('نیازمند رسیدگی', pending) : html`<div class="card">${cell({ icon: 'checkCircle', tone: 'green', title: 'مورد باز ندارید', sub: 'همه موارد رسیدگی شده‌اند' })}</div>`}
      ${chartCard(view, trends)}
      ${can('users.view') ? group('کاربران', [
        cell({ icon: 'user', tone: 'blue', title: 'جدید این هفته', value: num(s.users.new7d), act: 'open', data: { page: 'users-list', status: 'new7d' } }),
        cell({ icon: 'activity', tone: 'green', title: 'فعال این هفته', value: num(s.users.wau), act: 'open', data: { page: 'users-list', status: 'active7d' } }),
        cell({ icon: 'crown', tone: 'orange', title: 'اعضای VIP', value: num(s.users.vip), act: 'open', data: { page: 'users-list', status: 'vip' } }),
        cell({ icon: 'edit', tone: 'gray', title: 'ثبت‌نام ناتمام', value: num(s.users.incomplete), act: 'open', data: { page: 'users-list', status: 'incomplete' } }),
        cell({ icon: 'ban', tone: 'red', title: 'مسدود', value: num(s.users.banned), act: 'open', data: { page: 'users-list', status: 'banned' } }),
      ]) : ''}`);
    view.title(`سلام${dash.me.name ? ` ${dash.me.name}` : ''}`);
    view.actions.series = (d) => { view.series = d.key; view.day = undefined; paint(); };
    view.actions['chart-tip'] = (d) => { view.day = view.day === Number(d.i) ? undefined : Number(d.i); paint(); };
    paint();
  },
});

definePage('more', {
  title: 'بیشتر',
  async render(view) {
    const go = (icon_, tone, title, page, sub, when = true, extra = {}) => when && cell({ icon: icon_, tone, title, sub, act: 'open', data: { page, ...extra } });
    view.set(html`
      ${group('ارتباط', [
        go('messages', 'blue', 'گفتگوها', 'chats', 'خواندن و پایان دادن به گفتگوها', isOwner()),
        go('megaphone', 'orange', 'پخش همگانی', 'broadcasts', 'ارسال پیام به گروهی از کاربران', can('broadcast.send')),
        go('link', 'green', 'لینک‌های تبلیغاتی', 'ads', 'آمار جذب کاربر از هر تبلیغ', can('ads.manage')),
      ])}
      ${group('مالی', [
        go('wallet', 'violet', 'هزینه‌ها و قیمت‌ها', 'costs', 'پیام، فیلتر، VIP، قالب‌ها، هدیه‌ها', can('economy.configure') || can('store.manage')),
        go('store', 'green', 'فروشگاه', 'store', 'بسته‌های سکه، کد تخفیف، نرخ سکه', can('store.manage')),
        go('star', 'orange', 'پرداخت‌ها', 'payments', 'پرداخت‌های Stars و بازگشت‌ها', can('payments.view')),
        go('book', 'teal', 'دفتر تراکنش‌ها', 'ledger', 'سکه، کیف پول دعوت، هدیه‌ها', can('economy.view')),
        go('coins', 'violet', 'سلامت اقتصاد', 'economy', 'سکه در گردش و جریان ۳۰ روزه', can('economy.view')),
        go('chart', 'blue', 'تحلیل عملکرد', 'analytics', 'رشد، بازگشت کاربران، جفت‌یابی', can('economy.view')),
      ])}
      ${group('تنظیمات ربات', [
        go('settings', 'gray', 'عمومی', 'settings', 'تعمیر، ثبت‌نام، قابلیت‌ها', can('settings.manage'), { section: 'general' }),
        go('coins', 'orange', 'پاداش و پورسانت', 'settings', 'هدیه‌ها، پاداش روزانه، دعوت دوستان', can('economy.configure'), { section: 'economy' }),
        go('users', 'teal', 'جفت‌یابی', 'settings', 'صف، زمان جستجو، فاصله تکرار', can('matching.configure'), { section: 'matching' }),
        go('shield', 'red', 'نظارت خودکار', 'settings', 'فیلترها و مسدودی خودکار', can('moderation.manage'), { section: 'moderation' }),
        go('book', 'violet', 'کلمه‌های ممنوع', 'words', 'واژه‌نامه و آزمایش فیلتر', can('moderation.manage')),
        go('image', 'blue', 'انواع پیام', 'media', 'رسانه‌های مجاز و سقف حجم', can('media.configure')),
      ])}
      ${group('مدیریت و سیستم', [
        go('lock', 'violet', 'مدیران و دسترسی‌ها', 'admins', 'افزودن مدیر و دسترسی هر نفر', isOwner()),
        go('history', 'gray', 'گزارش عملیات', 'audit', 'چه کسی چه کاری انجام داده', can('audit.view')),
        go('activity', 'green', 'وضعیت سیستم', 'system', 'صف ارسال، وظیفه‌ها، اعلان‌ها', can('monitoring.view')),
        go('database', 'teal', 'پشتیبان‌گیری', 'backups', 'ساخت و فهرست پشتیبان‌ها', can('backups.view')),
      ])}
      <p class="count">${session.me?.name ?? ''} · ${ROLES[session.role] ?? session.role}${session.botUsername ? ` · @${session.botUsername}` : ''}</p>`);
  },
});
