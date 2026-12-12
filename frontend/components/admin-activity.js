// Private anonymous history is fetched only for the owner, never for a public bot user.
import {createMediaPreview} from "./media-preview.js";
export function createAdminActivity({ b, u, Te, Bt }) {
  const el = (tag, props, ...children) => u.jsx(tag, { ...props, children });
  const {MediaPreview, mediaKindLabel} = createMediaPreview({u});
  const num = (n) => new Intl.NumberFormat('fa-IR').format(n || 0);
  const when = (s) => s ? new Date(s).toLocaleString('fa-IR') : '—';
  const status = { succeeded: 'موفق', pending: 'در انتظار', refunded: 'بازپرداخت‌شده', paid: 'پرداخت‌شده', cancelled: 'لغوشده', delivered: 'تحویل‌شده', failed: 'تحویل ناموفق', stored: 'ذخیره‌شده؛ اعلان غیرفعال', legacy_snapshot: 'آخرین متن قدیمی' };
  function AnonymousMessages({ userId }) {
    const { isOwner, hasPermission } = Bt();
    const [page, setPage] = b.useState(1);
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState('');
    const [busy, setBusy] = b.useState(false);
    const [refresh, setRefresh] = b.useState(0);
    // v2.21: id of the ONE anonymous message whose media has been fetched —
    // a page of 25 performs zero media requests until a click happens.
    const [openMedia, setOpenMedia] = b.useState(null);
    b.useEffect(() => { setPage(1); }, [userId]);
    b.useEffect(() => {
      if (!isOwner || !hasPermission('chats.view_all')) return;
      let live = true;
      setBusy(true); setError('');
      const q = new URLSearchParams({ page: String(page), pageSize: '25' });
      if (userId) q.set('userId', userId);
      Te('/anonymous-messages?' + q).then(r => { if (live) setData(r); })
        .catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setBusy(false); });
      return () => { live = false; };
    }, [isOwner, hasPermission, userId, page, refresh]);
    if (!isOwner || !hasPermission('chats.view_all')) return null;
    const person = (p) => el('a', { className: 'um-link', href: '/users?q=' + encodeURIComponent(p.publicId || p.id) }, `${p.name} · ${p.publicId || p.id} · ${p.platform}`);
    return el('section', { className: 'um-section', 'aria-label': 'پیام‌های ناشناس' },
      el('div', { className: 'um-dossier-head' }, el('h2', { className: 'um-section-title' }, 'پیام‌های ناشناس' + (data ? ` · ${num(data.total)}` : '')),
        el('button', { className: 'um-chip', onClick: () => setRefresh(x => x + 1), disabled: busy }, 'به‌روزرسانی')),
      el('p', { className: 'um-muted' }, 'فقط سوپرادمین؛ مشاهده این اطلاعات در سابقه مدیریت ثبت می‌شود. از پیام‌های قبل از ثبت تاریخچه، فقط آخرین متن ذخیره‌شده هر رشته قابل بازیابی است.'),
      error && el('p', { role: 'alert', className: 'um-error' }, error),
      busy && el('p', { role: 'status' }, 'در حال دریافت…'),
      !busy && data?.items.length === 0 && el('p', null, 'پیامی ثبت نشده است.'),
      ...(data?.items || []).map(m => el('article', { className: 'um-chat-card', key: m.id },
        el('div', { className: 'um-chat-head' }, el('span', null, 'از: ', person(m.sender)), el('span', null, 'به: ', person(m.recipient))),
        // v2.21: a photo/voice used to render as a blank card — the API now
        // returns msgType + the FULL file_id, and «نمایش» fetches the bytes
        // once, on click, with nothing stored anywhere.
        m.mediaMeta && el('p', { className: 'um-muted', dir: 'ltr', style: { wordBreak: 'break-all' } },
          `${mediaKindLabel(m.msgType)} · ${m.mediaMeta.platform || ''} · ${m.mediaMeta.fileId}`),
        el('p', { className: 'um-msg-text', dir: 'auto' }, m.text || (m.mediaMeta ? '' : '—')),
        m.mediaMeta && el(MediaPreview, {
          meta: m.mediaMeta, type: m.msgType,
          open: openMedia === m.id,
          onToggle: () => setOpenMedia(openMedia === m.id ? null : m.id),
        }),
        el('p', { className: 'um-muted' }, `${when(m.createdAt)} · ${status[m.status] || m.status}${m.isReply ? ' · پاسخ' : ''}`))),
      data && el('div', { className: 'um-row-actions' },
        el('button', { className: 'um-chip', disabled: busy || page <= 1, onClick: () => setPage(x => x - 1) }, 'قبلی'),
        el('span', null, `صفحه ${num(page)} از ${num(Math.max(1, Math.ceil(data.total / 25)))}`),
        el('button', { className: 'um-chip', disabled: busy || page * 25 >= data.total, onClick: () => setPage(x => x + 1) }, 'بعدی')));
  }
  function WalletSupply() {
    const { hasPermission } = Bt();
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState('');
    const [refresh, setRefresh] = b.useState(0);
    b.useEffect(() => {
      if (!hasPermission('economy.view')) return;
      let live = true;
      Te('/economy').then(r => { if (live) { setData(r); setError(''); } }).catch(e => { if (live) setError(e.message); });
      return () => { live = false; };
    }, [refresh, hasPermission]);
    if (!hasPermission('economy.view')) return null;
    return el('section', { className: 'um-section' },
      el('h2', { className: 'um-section-title' }, 'مجموع سکه موجود در کیف پول تمام کاربران'),
      el('strong', { className: 'um-stat-value' }, data ? `${num(data.walletCoinsTotal)} سکه` : '…'),
      el('p', { className: 'um-muted' }, data ? `${num(data.walletHolders)} کیف پول با موجودی مثبت؛ مستقل از فیلترها و تعداد کاربران صفحه. این عدد موجودی فعلی است، نه مجموع صدور سکه.` : ''),
      error && el('p', { role: 'alert' }, error),
      el('div', { className: 'um-row-actions' },
        el('a', { className: 'um-chip', href: '/users?sort=coins:desc' }, 'مدیریت دارندگان سکه'),
        el('button', { className: 'um-chip', onClick: () => setRefresh(x => x + 1) }, 'محاسبه مجدد')));
  }
  function UserRecords({ userId }) {
    const [kind, setKind] = b.useState('payments');
    const [page, setPage] = b.useState(1);
    const [data, setData] = b.useState(null);
    const [error, setError] = b.useState('');
    b.useEffect(() => {
      let live = true; setData(null); setError('');
      Te(`/users/${userId}/records?kind=${kind}&page=${page}`).then(r => { if (live) setData(r); })
        .catch(e => { if (live) setError(e.message); });
      return () => { live = false; };
    }, [userId, kind, page]);
    return el('section', { className: 'um-section' },
      el('div', { className: 'um-chip-row' }, ...[['payments','پرداخت‌ها'],['gifts','هدیه‌ها'],['transactions','تمام گردش سکه']].map(([v, label]) =>
        el('button', { key: v, className: 'um-chip' + (kind === v ? ' is-on' : ''), 'aria-pressed': kind === v, onClick: () => { setKind(v); setPage(1); } }, label))),
      error && el('p', { role: 'alert' }, error),
      !data && !error && el('p', { role: 'status' }, 'در حال دریافت…'),
      data && el('p', null, `مجموع: ${num(data.total)} مورد`),
      ...(data?.items || []).map(r => el('article', { className: 'um-chat-card', key: r.id },
        el('p', null, `${when(r.createdAt)} · ${status[r.status] || r.status || r.type || ''}`),
        kind === 'payments' ? el('p', null, `${num(r.coins)} سکه · ${num(r.currency === 'IRR' ? r.amount / 10 : r.amount)} ${r.currency === 'IRR' ? 'تومان' : r.currency} · ${r.failureReason || ''}`)
        : kind === 'gifts' ? el('p', null, `از ${r.senderName} (${r.senderId}) به ${r.recipientName} (${r.recipientId}) · ${r.sku} · ${num(r.coins)} سکه`)
        : el('p', null, `${num(r.amount)} سکه · مانده: ${num(r.balanceAfter)} · ${r.description || ''}`))),
      data && el('div', { className: 'um-row-actions' },
        el('button', { className: 'um-chip', disabled: page <= 1, onClick: () => setPage(x => x - 1) }, 'قبلی'),
        el('span', null, `صفحه ${num(page)} از ${num(Math.max(1, Math.ceil(data.total / data.pageSize)))}`),
        el('button', { className: 'um-chip', disabled: page * data.pageSize >= data.total, onClick: () => setPage(x => x + 1) }, 'بعدی')));
  }
  return { AnonymousMessages, WalletSupply, UserRecords };
}
