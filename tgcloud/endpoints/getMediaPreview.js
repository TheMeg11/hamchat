import { api, EndpointError } from 'sdk';
import { requireEndpointAdmin, logAuditStrict } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { inspectFileId } from '../lib/mediaInspect.js';
import { allowAction } from '../lib/rateGate.js';
import { sendMedia } from '../lib/outbox.js';
import { bytesToBase64 } from '../lib/backup.js';

const INLINE_MAX_BYTES = 3 * 1024 * 1024;

// The extension reported by Telegram is not reliable; sniff the content.
function sniffMime(b) {
  const ascii = (from, to) => String.fromCharCode(...b.slice(from, to));
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (ascii(0, 3) === 'GIF') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(4, 8) === 'ftyp') return ascii(8, 11) === 'M4A' ? 'audio/mp4' : 'video/mp4';
  if (b[0] === 0x1a && b[1] === 0x45) return 'video/webm';
  return null;
}

// mode: info (metadata) | inline (bytes for the panel) | send (to the admin's own chat with the bot)
export default endpoint('getMediaPreview', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'chats.view_reported');
  const allowed = await allowAction('media_preview', admin.tgId, 30, 60);
  if (!allowed) throw new EndpointError('Rate limit exceeded (30/min)', { code: 'RATE_LIMITED' });

  const mode = String(input?.mode ?? 'info');
  const fileId = String(input?.fileId ?? '').trim();
  const info = await inspectFileId(fileId);
  if (!info.ok) throw new EndpointError(info.reason, { code: info.reason });
  await logAuditStrict(admin.tgId, admin.role, 'chats.media_viewed', 'file', info.fileUniqueId ?? 'unknown', { kind: info.kind, mode });

  const meta = { fileId: info.fileId, fileUniqueId: info.fileUniqueId, kind: info.kind, fileSize: info.fileSize };
  if (mode === 'send') {
    const kind = String(input?.kind ?? info.kind);
    try {
      await sendMedia(admin.tgId, kind, info.fileId);
    } catch {
      await sendMedia(admin.tgId, 'document', info.fileId);
    }
    return { ...meta, sent: true };
  }
  if (mode === 'inline') {
    if (!(info.fileSize > 0) || info.fileSize > INLINE_MAX_BYTES) throw new EndpointError('TOO_LARGE', { code: 'TOO_LARGE' });
    const bytes = await api.getFileContent(info.fileId);
    const mime = sniffMime(bytes);
    if (!mime) throw new EndpointError('NOT_PREVIEWABLE', { code: 'NOT_PREVIEWABLE' });
    return { ...meta, mime, data: bytesToBase64(bytes) };
  }
  return meta;
});
