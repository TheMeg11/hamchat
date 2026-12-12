// v2.21 — one-shot media preview for the super-admin web panel.
//
// The panel used to print only a truncated file_id, so a photo/video/voice in
// a transcript was effectively invisible. Two things now happen:
//
//   * the FULL file_id is rendered (the API no longer cuts it at 24 chars) so
//     it can be copied into the bot, which resolves it and sends the content;
//   * «نمایش رسانه» fetches the bytes from `/…/media` — ON CLICK ONLY.
//
// Resource management (the «یک‌بارمصرف» requirement):
//   * nothing is stored anywhere — the endpoint answers `Cache-Control:
//     no-store` and keeps no copy on disk or in the database;
//   * the element is not even created until the admin clicks, so a 300-message
//     transcript performs ZERO media requests;
//   * images use `loading="lazy"`, video/audio use `preload="none"` so the
//     browser does not pull a second byte until the admin actually plays it.
//
// Deliberately inline-styled: the chats screen (Tailwind-ish tokens) and the
// anonymous-messages card (`um-*` classes) do not share a stylesheet.

export const MEDIA_KIND_LABEL = {
  text: 'متن', photo: 'عکس', voice: 'ویس', video: 'ویدیو', animation: 'گیف',
  audio: 'موزیک', sticker: 'استیکر', document: 'فایل',
  video_note: 'ویدیوی دایره‌ای', location: 'موقعیت', contact: 'مخاطب',
};

export function mediaKindLabel(type) {
  return MEDIA_KIND_LABEL[type] || type || 'رسانه';
}

function mediaNode(u, url, kind) {
  const box = { maxWidth: '100%', maxHeight: '300px', borderRadius: '12px', display: 'block' };
  if (kind === 'photo' || kind === 'sticker')
    return u.jsx('img', { src: url, alt: mediaKindLabel(kind), loading: 'lazy', style: box });
  if (kind === 'video' || kind === 'animation' || kind === 'video_note')
    return u.jsx('video', { src: url, controls: true, preload: 'none', style: box });
  if (kind === 'voice' || kind === 'audio')
    return u.jsx('audio', { src: url, controls: true, preload: 'none', style: { width: '100%' } });
  return u.jsx('a', {
    href: url, target: '_blank', rel: 'noreferrer',
    style: { color: '#8fd0f5', fontSize: '11px', textDecoration: 'underline' },
  }, '⬇️ باز کردن / دانلود فایل');
}

export function createMediaPreview({ u }) {
  function MediaPreview({ meta, type, open, onToggle }) {
    if (!meta || !meta.mediaUrl) return null;
    const chip = {
      cursor: 'pointer', fontSize: '10px', fontWeight: 700, padding: '4px 10px',
      borderRadius: '999px', border: '1px solid #2a3042', background: '#161925',
      color: open ? '#f5a3bb' : '#8fd0f5',
    };
    return u.jsxs('div', { style: { marginTop: '6px' }, children: [
      u.jsx('button', { type: 'button', style: chip, onClick: onToggle },
        open ? '🙈 پنهان کردن رسانه' : '🔍 نمایش رسانه (یک‌بارمصرف)'),
      open && u.jsxs('div', {
        style: {
          marginTop: '6px', padding: '8px', borderRadius: '12px',
          border: '1px solid #2a3042', background: '#12141c',
        },
        children: [
          u.jsx('p', {
            style: { fontSize: '10px', color: '#687189', marginBottom: '6px', direction: 'ltr' },
          }, 'fetched once · not stored'),
          mediaNode(u, meta.mediaUrl, type || 'document'),
        ],
      }),
    ] });
  }
  return { MediaPreview, mediaKindLabel };
}
