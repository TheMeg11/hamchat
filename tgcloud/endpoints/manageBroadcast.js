import { api, EndpointError, InputFile } from 'sdk';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { base64ToBytes } from '../lib/backup.js';
import { cancelBroadcast } from '../lib/broadcasts.js';
import { sendMedia, sendText } from '../lib/outbox.js';
import { allowAction } from '../lib/rateGate.js';
import { looksLikeFileId } from '../lib/validators.js';

const MAX_UPLOAD_CHARS = 2_800_000; // ~2 MB of image data after base64

export default endpoint('manageBroadcast', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'broadcast.send');
  const action = String(input?.action ?? '');

  if (action === 'cancel') {
    const res = await cancelBroadcast(Number(input?.campaignId), admin.tgId);
    if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
    await logAudit(admin.tgId, admin.role, 'broadcast.cancelled', 'broadcast', String(res.campaign.id));
    return { ok: true };
  }

  if (!await allowAction('broadcast_draft', admin.tgId, 10, 60)) throw new EndpointError('Rate limit exceeded', { code: 'RATE_LIMITED' });

  // Sends the draft to the administrator only.
  if (action === 'test') {
    const text = String(input?.text ?? '').trim();
    const fileId = input?.mediaFileId ? String(input.mediaFileId) : null;
    if (fileId && !looksLikeFileId(fileId)) throw new EndpointError('Invalid media file', { code: 'INVALID_MEDIA' });
    if ((!text && !fileId) || text.length > (fileId ? 1024 : 4000)) throw new EndpointError('Invalid text', { code: 'INVALID_TEXT' });
    const result = fileId ? await sendMedia(admin.tgId, 'photo', fileId, { caption: text || undefined }) : await sendText(admin.tgId, text);
    if (result?.blocked) throw new EndpointError('Start the bot first', { code: 'BOT_BLOCKED' });
    return { ok: true };
  }

  // Telegram stores the image: it is sent to the administrator's own chat and
  // the resulting file_id is reused for every recipient.
  if (action === 'upload_photo') {
    const data = String(input?.data ?? '');
    if (!data || data.length > MAX_UPLOAD_CHARS) throw new EndpointError('Image is too large', { code: 'TOO_LARGE' });
    let bytes;
    try { bytes = base64ToBytes(data); } catch { throw new EndpointError('Invalid image', { code: 'INVALID_MEDIA' }); }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new EndpointError('JPEG image expected', { code: 'INVALID_MEDIA' });
    let message;
    try {
      message = await api.sendPhoto({
        chat_id: admin.tgId, photo: new InputFile(bytes, 'broadcast.jpg', { type: 'image/jpeg' }), caption: '🖼 پیش‌نمایش تصویر پخش همگانی',
      });
    } catch (error) {
      throw new EndpointError('Telegram rejected the image', { code: error?.code === 403 ? 'BOT_BLOCKED' : 'UPLOAD_FAILED' });
    }
    const fileId = message?.photo?.at(-1)?.file_id;
    if (!fileId) throw new EndpointError('Upload failed', { code: 'UPLOAD_FAILED' });
    return { ok: true, fileId };
  }

  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
