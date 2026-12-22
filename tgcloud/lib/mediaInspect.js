// v2.21: file_id inspection & superadmin lookup (Telegram-only).
import { api, BotApiError } from 'sdk';
import { looksLikeFileId } from './validators.js';
import { sendMedia, sendText } from './outbox.js';
import { tr } from './i18n.js';
import { formatBytes } from './text.js';

export { looksLikeFileId };

export function guessKindFromPath(filePath = '') {
  const p = String(filePath).toLowerCase();
  if (p.startsWith('photos/') || /\.(jpe?g|png|webp)$/.test(p)) return 'photo';
  if (p.startsWith('videos/') || /\.(mp4|mov|mkv)$/.test(p)) return 'video';
  if (p.startsWith('voice/') || /\.(oga|ogg|opus)$/.test(p)) return 'voice';
  if (p.startsWith('music/') || /\.(mp3|m4a|wav|flac)$/.test(p)) return 'audio';
  if (p.startsWith('animations/') || /\.gif$/.test(p)) return 'animation';
  if (p.startsWith('stickers/') || /\.tgs$/.test(p)) return 'sticker';
  if (p.startsWith('video_notes/')) return 'video_note';
  return 'document';
}

export async function inspectFileId(fileId) {
  if (!looksLikeFileId(fileId)) return { ok: false, reason: 'INVALID_FORMAT' };
  try {
    const info = await api.getFile({ file_id: fileId.trim() });
    const kind = guessKindFromPath(info?.file_path ?? '');
    return {
      ok: true,
      fileId: info?.file_id ?? fileId.trim(),
      fileUniqueId: info?.file_unique_id ?? null,
      fileSize: info?.file_size ?? 0,
      filePath: info?.file_path ?? '',
      kind,
    };
  } catch (e) {
    if (e instanceof BotApiError || typeof e?.code === 'number') {
      return { ok: false, reason: 'NOT_FOUND', description: e.description };
    }
    throw e;
  }
}

export async function sendFileLookup(chatId, lang, fileId) {
  const info = await inspectFileId(fileId);
  if (!info.ok) {
    await sendText(chatId, tr(lang, 'file_lookup_failed'));
    return false;
  }
  const caption = tr(lang, 'file_lookup_found', {
    kind: info.kind,
    size: formatBytes(info.fileSize),
    file_id: info.fileId,
  });
  try {
    await sendMedia(chatId, info.kind, info.fileId, { caption });
  } catch {
    await sendMedia(chatId, 'document', info.fileId, { caption });
  }
  return true;
}
