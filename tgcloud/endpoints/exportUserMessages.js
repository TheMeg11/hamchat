import { EndpointError } from 'sdk';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { exportUserTranscriptToChat } from '../lib/messageExport.js';

export default async function (input, ctx) {
  const admin = await requireEndpointAdmin(ctx, 'chats.view_all');
  const userId = Number(input?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new EndpointError('Valid userId required', { code: 'INVALID_USER_ID' });
  }
  const res = await exportUserTranscriptToChat(userId, admin.tgId, admin.role);
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  return res;
}
