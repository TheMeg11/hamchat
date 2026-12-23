import { EndpointError } from 'sdk';
import { requireOwner, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { endChat } from '../lib/chat.js';
import { dequeueSearch } from '../lib/matching.js';

export default endpoint('manageChat', async (input, ctx) => {
  const admin = await requireOwner(ctx);
  const action = String(input?.action ?? '');
  const id = Number(input?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new EndpointError('Valid id required', { code: 'INVALID_CHAT_ID' });
  if (action === 'end') {
    if (!await endChat(id, null, 'admin_ended')) throw new EndpointError('NOT_ACTIVE', { code: 'NOT_ACTIVE' });
    await logAudit(admin.tgId, admin.role, 'chats.ended', 'chat', String(id));
    return { ok: true };
  }
  if (action === 'dequeue') {
    if (!await dequeueSearch(id)) throw new EndpointError('NOT_ACTIVE', { code: 'NOT_ACTIVE' });
    await logAudit(admin.tgId, admin.role, 'chats.dequeued', 'user', String(id));
    return { ok: true };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
