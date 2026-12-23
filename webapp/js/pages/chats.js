// Owner-only conversation reader. Every list and conversation view is audited.
import { ago, callEndpoint, dateTime, END_REASONS, html, icon, num } from '../core.js';
import { avatar, cell, changed, confirmSheet, definePage, empty, kv, listPage, run, section } from '../ui.js';
import { bubbles, mediaActions } from '../media.js';

definePage('chats', {
  title: (p) => (p.user ? `گفتگوهای ${p.name || 'کاربر'}` : 'گفتگوها'),
  render: (view, params) => listPage(view, {
    top: html`<div class="notice">${icon('eye')}<span>فقط شما به این بخش دسترسی دارید و هر مشاهده در گزارش عملیات ثبت می‌شود.</span></div>`,
    segments: [['chats', 'گفتگوها'], ['anon', 'پیام ناشناس'], !params.user && ['queue', 'صف جستجو']].filter(Boolean),
    search: params.user ? null : 'شناسه یا آیدی کاربر',
    filters: [
      { key: 'status', options: [['all', 'همه'], ['active', 'فعال'], ['ended', 'پایان‌یافته']], when: (st) => st.segment === 'chats' },
      { key: 'kind', options: [['all', 'همه نوع‌ها'], ['anon', 'ناشناس'], ['friend', 'دوستان']], when: (st) => st.segment === 'chats' },
    ],
    fetch: (q) => callEndpoint('getChats', { tab: q.segment, page: q.page, q: q.q, status: q.status, kind: q.kind, ...(params.user ? { userId: Number(params.user) } : {}) }),
    row: (c, i) => {
      if (view.list.segment === 'queue') return cell({ avatar: avatar(c.userId, c.userName), title: c.userName || `کاربر #${c.userId}`, sub: `از ${ago(c.createdAt)}${c.genderFilter && c.genderFilter !== 'everyone' ? ' · با فیلتر جنسیت' : ''}`, act: 'dequeue', data: { i }, chevron: false, value: 'خارج کردن' });
      const anon = view.list.segment === 'anon';
      return cell({
        avatar: avatar(c.userAId, c.userAName), title: `${c.userAName || `#${c.userAId}`} و ${c.userBName || `#${c.userBId}`}`,
        sub: `${num(c.messageCount)} پیام · ${ago(c.lastMessageAt ?? c.startedAt)}`, badge: c.status === 'active' ? ['فعال', 'good'] : null,
        act: 'open', data: { page: 'chat', id: c.id, kind: anon ? 'anon' : 'chat' },
      });
    },
    blank: (st) => empty('messages', st.segment === 'queue' ? 'کسی در صف نیست' : 'گفتگویی پیدا نشد'),
    actions: { dequeue: ({ i }) => {
      const c = view.items[Number(i)];
      confirmSheet({ title: 'خارج کردن از صف', message: `جستجوی ${c.userName || 'کاربر'} لغو می‌شود.`, submit: 'خارج کن', danger: true, onConfirm: async () => { await callEndpoint('manageChat', { action: 'dequeue', id: c.userId }); await changed('جستجو لغو شد'); } });
    } },
  }),
});

definePage('chat', {
  title: (p) => (p.kind === 'anon' ? `پیام ناشناس ${num(p.id)}` : `گفتگوی ${num(p.id)}`),
  async render(view, { id, kind = 'chat' }) {
    const load = (beforeId) => callEndpoint('getChatMessages', { id: Number(id), kind, limit: 60, ...(beforeId ? { beforeId } : {}) });
    const d = await load();
    let { messages, hasMore } = d;
    const [a, b] = d.participants;
    const person = (p) => cell({ avatar: avatar(p.id, p.displayName), title: p.displayName || p.publicId, sub: p.publicId, act: 'open', data: { page: 'user', id: p.id } });
    const paint = () => view.set(html`
      ${section(null, [person(a), person(b), kv('شروع', dateTime(d.chat.startedAt)), d.chat.endedAt && kv('پایان', `${dateTime(d.chat.endedAt)} · ${END_REASONS[d.chat.endReason] ?? d.chat.endReason ?? ''}`)])}
      ${d.chat.status === 'active' ? html`<button class="btn btn-soft btn-danger" data-act="end">پایان دادن به گفتگو</button>` : ''}
      ${hasMore ? html`<button class="btn btn-soft" data-act="older">پیام‌های قبلی</button>` : ''}
      ${messages.length ? bubbles(messages, d.participants, a.id) : empty('messages', 'پیامی ذخیره نشده', 'پیام‌های قدیمی پس از مدت نگهداری حذف می‌شوند.')}`);
    Object.assign(view.actions, mediaActions, {
      older: (_d, button) => run(button, async () => {
        const height = document.documentElement.scrollHeight;
        const more = await load(messages[0].id);
        messages = [...more.messages, ...messages]; hasMore = more.hasMore;
        paint();
        window.scrollBy(0, document.documentElement.scrollHeight - height);
      }),
      end: () => confirmSheet({ title: 'پایان گفتگو', message: 'گفتگو برای هر دو نفر بسته می‌شود و هر دو پیام پایان گفتگو می‌گیرند.', submit: 'پایان بده', danger: true, onConfirm: async () => { await callEndpoint('manageChat', { action: 'end', id: Number(id) }); await changed('گفتگو بسته شد'); } }),
    });
    paint();
  },
});
