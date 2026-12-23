// Conversation bubbles with on-demand media (each view is audited server-side).
import { callEndpoint, dateOnly, html, icon, MEDIA, reasonText, timeOnly, toDate } from './core.js';
import { run, toast } from './ui.js';

export function bubbles(messages, participants, rightId) {
  const names = Object.fromEntries(participants.map((p) => [p.id, p.displayName || p.publicId || `#${p.id}`]));
  let previous = null;
  let day = '';
  return html`<div class="thread">${messages.map((m) => {
    const label = dateOnly(m.createdAt);
    const newDay = label !== day;
    const start = newDay || previous !== m.senderId;
    day = label; previous = m.senderId;
    const [kind, ic] = MEDIA[m.msgType] ?? [m.msgType, 'file'];
    return html`${newDay ? html`<div class="day">${label}</div>` : ''}<div class="msg ${m.senderId === rightId ? 'mine' : ''} ${start ? 'start' : ''}">
      ${start ? html`<div class="msg-name">${names[m.senderId] ?? `#${m.senderId}`}</div>` : ''}
      ${m.fileId ? html`<div class="msg-media" data-file="${m.fileId}" data-kind="${m.msgType}"><span>${icon(ic)} ${kind}</span><div><button class="btn btn-soft" data-act="media-show">نمایش</button><button class="btn btn-soft" data-act="media-send">ارسال به چت من</button></div></div>` : ''}
      ${m.text ? html`<div class="msg-text" dir="auto">${m.text}</div>` : !m.fileId ? html`<div class="msg-text">${icon(ic)} ${kind}</div>` : ''}
      <div class="msg-meta">${m.filtered ? html`<span class="down">فیلتر شد: ${reasonText(m.filterReason)}</span>` : ''}<time datetime="${toDate(m.createdAt)?.toISOString() ?? ''}">${timeOnly(m.createdAt)}</time></div></div>`;
  })}</div>`;
}

// Photos and videos of a profile, opened one by one like message media.
export function mediaList(items) {
  return items.map(({ kind, fileId }) => {
    const [label, ic] = MEDIA[kind] ?? [kind, 'file'];
    return html`<div class="cell"><div class="msg-media" data-file="${fileId}" data-kind="${kind}"><span>${icon(ic)} ${label}</span><div><button class="btn btn-soft" data-act="media-show">نمایش</button><button class="btn btn-soft" data-act="media-send">ارسال به چت من</button></div></div></div>`;
  });
}

export const mediaActions = {
  'media-show': (_d, button) => run(button, async () => {
    const box = button.closest('.msg-media');
    const res = await callEndpoint('getMediaPreview', { fileId: box.dataset.file, mode: 'inline' });
    const type = res.mime.split('/')[0];
    const el = document.createElement(type === 'image' ? 'img' : type === 'audio' ? 'audio' : 'video');
    if (type === 'image') el.alt = 'تصویر پیام'; else el.controls = true;
    el.src = `data:${res.mime};base64,${res.data}`;
    box.replaceChildren(el);
  }),
  'media-send': (_d, button) => run(button, async () => {
    const box = button.closest('.msg-media');
    await callEndpoint('getMediaPreview', { fileId: box.dataset.file, mode: 'send', kind: box.dataset.kind });
    toast('به چت شما با ربات ارسال شد');
  }),
};
