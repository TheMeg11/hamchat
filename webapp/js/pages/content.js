// Broadcasts and the moderation word lists.
import { ago, BROADCAST_STATUS, callEndpoint, clip, dateTime, html, icon, num, PanelError, reasonText } from '../core.js';
import { badge, back, cell, changed, confirmSheet, definePage, empty, fieldBlock, formSheet, kv, listPage, plain, progress, readForm, run, section, sheet, toast } from '../ui.js';
import { amount } from './users.js';

const CANCELLABLE = ['scheduled', 'queued', 'running'];
definePage('broadcasts', {
  title: 'پخش همگانی',
  render: (view) => listPage(view, {
    top: html`<button class="btn" data-act="open" data-page="compose">${icon('edit')} پیام تازه</button>`,
    fetch: (q) => callEndpoint('getBroadcasts', { page: q.page }),
    row: (c, i) => cell({
      icon: c.kind === 'photo' ? 'image' : 'megaphone', tone: c.status === 'failed' ? 'red' : c.status === 'completed' ? 'green' : 'orange', title: clip(c.textContent, 60) || 'تصویر بدون متن',
      sub: c.status === 'scheduled' ? `ارسال: ${dateTime(c.scheduledAt)}` : `${num(c.sentCount)} از ${num(c.totalTarget)} · ${ago(c.createdAt)}`, badge: BROADCAST_STATUS[c.status], act: 'campaign', data: { i }, chevron: false,
    }),
    blank: () => empty('megaphone', 'هنوز پیامی پخش نشده', 'اولین پیام همگانی را بنویسید.'),
    actions: { campaign: ({ i }) => campaignSheet(view.items[Number(i)], view.data.audiences) },
  }),
});
function campaignSheet(c, audiences) {
  const s = sheet({
    title: `پخش ${num(c.id)}`,
    body: html`${c.textContent ? section('متن', html`<div class="cell prewrap" dir="auto">${c.textContent}</div>`) : ''}
      ${section('نتیجه', [
        html`<div class="cell"><span class="cell-main">${progress(c.sentCount + c.failedCount + c.blockedCount + c.ambiguousCount, c.totalTarget)}</span></div>`,
        kv('وضعیت', badge(BROADCAST_STATUS[c.status])), kv('مخاطب', `${plain(audiences[c.audience]?.fa ?? c.audience)} (${num(c.totalTarget)} نفر)`),
        kv('ارسال‌شده', num(c.sentCount)), c.blockedCount > 0 && kv('ربات را بسته‌اند', num(c.blockedCount)), c.failedCount > 0 && kv('ناموفق', num(c.failedCount)), c.ambiguousCount > 0 && kv('نتیجه نامشخص', num(c.ambiguousCount)),
        c.scheduledAt && kv('زمان‌بندی', dateTime(c.scheduledAt)), c.startedAt && kv('شروع', dateTime(c.startedAt)), c.finishedAt && kv('پایان', dateTime(c.finishedAt)), c.lastError && kv('خطا', c.lastError),
      ], { foot: c.ambiguousCount > 0 ? 'برای نتیجه‌های نامشخص دوباره ارسال نمی‌شود تا کسی پیام تکراری نگیرد.' : null })}`,
    foot: CANCELLABLE.includes(c.status) ? html`<button class="btn btn-soft btn-danger" data-act="cancel">لغو پخش</button>` : null,
    actions: { cancel: () => { s.close(); confirmSheet({ title: 'لغو پخش همگانی', message: 'ارسال برای بقیه مخاطبان متوقف می‌شود. پیام‌های ارسال‌شده پس گرفته نمی‌شوند.', submit: 'لغو پخش', danger: true, onConfirm: async () => { await callEndpoint('manageBroadcast', { action: 'cancel', campaignId: c.id }); await changed('پخش لغو شد'); } }); } },
  });
}

// Telegram accepts JPEG uploads; large pictures are scaled down on the device.
async function toJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    for (const [side, quality] of [[1600, 0.86], [1280, 0.8], [1024, 0.7]]) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const g = canvas.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length < 2_700_000) return dataUrl;
    }
    throw new PanelError('TOO_LARGE');
  } catch (error) {
    throw error instanceof PanelError ? error : new PanelError('INVALID_MEDIA');
  } finally { URL.revokeObjectURL(url); }
}

definePage('compose', {
  title: 'پیام همگانی تازه',
  async render(view) {
    // A background refresh must not discard a draft.
    if (view.draft) return;
    const { audiences, audienceCounts } = await callEndpoint('getBroadcasts', { withCounts: true });
    view.draft = { fileId: null, preview: null };
    const fields = [
      { name: 'audience', label: 'مخاطبان', type: 'choice', options: Object.entries(audiences).map(([k, v]) => [k, `${plain(v.fa)} (${num(audienceCounts[k])})`]) },
      { name: 'text', label: 'متن پیام', type: 'textarea', rows: 7, max: 4000, hint: 'تا ۴۰۰۰ حرف؛ همراه تصویر تا ۱۰۲۴ حرف.' },
      { name: 'when', label: 'زمان ارسال (اختیاری)', type: 'datetime', hint: 'خالی بماند، همین حالا ارسال می‌شود.' },
    ];
    const photo = () => html`${view.draft.preview ? html`<img class="thumb" src="${view.draft.preview}" alt="تصویر انتخاب‌شده"><button class="btn btn-soft btn-danger" data-act="drop-photo" style="margin-top:10px">حذف تصویر</button>` : html`<label class="btn btn-soft file-btn">${icon('image')} افزودن تصویر<input type="file" accept="image/*" name="photo" aria-label="انتخاب تصویر"></label>`}`;
    view.set(html`<form class="form" data-submit="review"><div class="card">${fieldBlock(fields[0])}</div><div class="card">${fieldBlock(fields[1])}<div class="pad" id="photo" style="padding-top:0">${photo()}</div></div><div class="card">${fieldBlock(fields[2])}</div></form>
      <div class="btn-row"><button class="btn btn-soft" data-act="test">آزمایش برای خودم</button><button class="btn" data-act="review">ادامه</button></div>`);
    const paintPhoto = () => { view.el.querySelector('#photo').innerHTML = photo().value; };
    view.onChange = async (el) => {
      if (el.name !== 'photo' || !el.files[0]) return;
      const button = el.closest('.btn');
      button.classList.add('is-busy'); el.disabled = true;
      try {
        const dataUrl = await toJpeg(el.files[0]);
        const res = await callEndpoint('manageBroadcast', { action: 'upload_photo', data: dataUrl.split(',')[1] });
        view.draft = { fileId: res.fileId, preview: dataUrl };
      } catch (error) { toast(error.message, 'bad'); }
      paintPhoto();
    };
    const read = () => {
      const v = readForm(view.el, fields);
      if (!v.text && !view.draft.fileId) throw new PanelError(null, 'متن پیام را بنویسید یا تصویر اضافه کنید.');
      if (view.draft.fileId && v.text.length > 1024) throw new PanelError(null, `متن همراه تصویر حداکثر ۱۰۲۴ حرف است (الان ${num(v.text.length)}).`);
      const at = v.when ? new Date(v.when) : null;
      if (at && !(at.getTime() > Date.now())) throw new PanelError('INVALID_SCHEDULE');
      return { text: v.text, audience: v.audience, mediaFileId: view.draft.fileId, scheduledAt: at?.toISOString() ?? null };
    };
    Object.assign(view.actions, {
      'drop-photo': () => { view.draft = { fileId: null, preview: null }; paintPhoto(); },
      test: (_d, button) => run(button, async () => { const v = read(); await callEndpoint('manageBroadcast', { action: 'test', text: v.text, mediaFileId: v.mediaFileId }); toast('نسخه آزمایشی به چت شما ارسال شد'); }),
      review: () => {
        const v = read();
        const count = audienceCounts[v.audience];
        formSheet({
          title: 'تأیید ارسال', fields: [], submit: v.scheduledAt ? 'زمان‌بندی' : `ارسال به ${num(count)} نفر`,
          intro: html`${amount(num(count), `نفر · ${plain(audiences[v.audience].fa)}`)}${section(null, [kv('زمان', v.scheduledAt ? dateTime(v.scheduledAt) : 'همین حالا'), kv('تصویر', v.mediaFileId ? 'دارد' : 'ندارد'), v.text && html`<div class="cell prewrap" dir="auto">${v.text}</div>`])}`,
          async onSubmit() {
            try { await callEndpoint('createBroadcast', v); } catch (error) {
              if (error.code === 'NETWORK') throw new PanelError(null, 'پاسخ سرور نرسید. پیش از تلاش دوباره، فهرست پخش‌ها را ببینید تا پیام دو بار ارسال نشود.');
              throw error;
            }
            setTimeout(async () => { back(); await changed(v.scheduledAt ? 'پخش زمان‌بندی شد' : 'ارسال شروع شد'); }, 0);
          },
        });
      },
    });
  },
});

definePage('words', {
  title: 'کلمه‌های ممنوع',
  render: (view) => listPage(view, {
    top: html`<div class="btn-row"><button class="btn" data-act="add">${icon('plus')} افزودن</button><button class="btn btn-soft" data-act="try">آزمایش فیلتر</button></div>`,
    segments: [['words', 'ممنوع'], ['phrases', 'عبارت‌های مجاز']],
    search: 'جستجو در فهرست',
    fetch: (q) => callEndpoint('getModeration', { tab: q.segment, page: q.page, q: q.q }),
    row: (w, i) => html`<div class="cell"><span class="cell-main"><span class="cell-title">${w.value}</span></span><button class="icon-btn" data-act="remove" data-i="${i}" aria-label="حذف ${w.value}">${icon('trash')}</button></div>`,
    blank: (st) => empty('book', st.q ? 'موردی پیدا نشد' : 'فهرست خالی است'),
    actions: {
      add: () => {
        const list = view.list.segment;
        formSheet({
          title: list === 'words' ? 'افزودن کلمه ممنوع' : 'افزودن عبارت مجاز', submit: 'افزودن',
          fields: [{ name: 'value', label: 'هر مورد در یک خط', type: 'textarea', rows: 6, required: true, hint: list === 'words' ? 'پیام‌هایی که این کلمه‌ها را دارند ارسال نمی‌شوند.' : 'این عبارت‌ها حتی با داشتن کلمه ممنوع رد نمی‌شوند.' }],
          onSubmit: async (v) => { const r = await callEndpoint('updateModeration', { action: 'add', list, value: v.value }); await changed(`${num(r.added)} مورد اضافه شد${r.skipped ? `، ${num(r.skipped)} تکراری بود` : ''}`); },
        });
      },
      remove: ({ i }) => {
        const w = view.items[Number(i)]; const list = view.list.segment;
        confirmSheet({ title: 'حذف از فهرست', message: `«${w.value}» حذف می‌شود.`, submit: 'حذف', danger: true, onConfirm: async () => { await callEndpoint('updateModeration', { action: 'remove', list, id: w.id }); await changed('حذف شد'); } });
      },
      try: () => {
        const s = sheet({
          title: 'آزمایش فیلتر', body: html`<form class="form" data-submit="check">${fieldBlock({ name: 'text', label: 'متن نمونه', type: 'textarea', rows: 3, max: 1000 })}</form><div id="verdict"></div>`, foot: html`<button class="btn" data-act="check">بررسی</button>`,
          actions: { check: (_d, button) => run(button, async () => {
            const r = await callEndpoint('updateModeration', { action: 'test', text: s.el.querySelector('textarea').value });
            s.el.querySelector('#verdict').innerHTML = html`<div class="notice ${r.allowed ? '' : 'notice-bad'}">${icon(r.allowed ? 'checkCircle' : 'ban')}<span>${r.allowed ? 'این متن ارسال می‌شود.' : `رد می‌شود: ${reasonText(r.reason)}${r.matched ? ` («${r.matched}»)` : ''}`}</span></div>`.value;
          }) },
        });
      },
    },
  }),
});
