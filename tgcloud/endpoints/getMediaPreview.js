import { EndpointError } from 'sdk';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { inspectFileId } from '../lib/mediaInspect.js';
import { allowAction } from '../lib/rateGate.js';

export default async function (input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'chats.view_reported');
  const allowed = await allowAction('media_preview', admin.tgId, 30, 60);
  if (!allowed) throw new EndpointError('Rate limit exceeded (30/min)', { code: 'RATE_LIMITED' });

  const fileId = String(input?.fileId ?? '').trim();
  const info = await inspectFileId(fileId);
  if (!info.ok) throw new EndpointError(info.reason, { code: info.reason });

  await logAudit(admin.tgId, admin.role, 'chats.media_viewed', 'file', info.fileUniqueId ?? 'unknown', { kind: info.kind });
  return {
    fileId: info.fileId,
    fileUniqueId: info.fileUniqueId,
    kind: info.kind,
    fileSize: info.fileSize,
  };
}
