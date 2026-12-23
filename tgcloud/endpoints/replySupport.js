import { EndpointError } from 'sdk';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { resolveSupportTicket } from '../lib/support.js';

export default endpoint('replySupport', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'support.reply');
  const res = await resolveSupportTicket(Number(input?.ticketId), admin.tgId, input?.body, input?.close ? 'closed' : 'answered');
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  return { ok: true, ticket: res.ticket };
});
