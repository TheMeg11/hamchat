import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getSupportTicket, listSupportMessages } from '../lib/support.js';
import { clampInt } from '../lib/validators.js';

export default endpoint('getSupport', async (input, ctx) => {
  await requireEndpointAdmin(ctx, 'support.view');
  if (input?.ticketId) {
    const ticket = await getSupportTicket(input.ticketId);
    if (!ticket) throw new EndpointError('Ticket not found', { code: 'NOT_FOUND' });
    const [user, messages] = await Promise.all([
      db.select().from(users).where(eq(users.id, ticket.userId)).get(),
      listSupportMessages(ticket.id, 100),
    ]);
    return {
      ticket,
      messages,
      user: user ? { id: user.id, displayName: user.displayName, publicId: user.publicId, username: user.username, language: user.language, botBlocked: user.botBlocked } : null,
    };
  }
  const page = clampInt(input?.page, 1, 500, 1);
  const pageSize = clampInt(input?.pageSize, 1, 50, 20);
  const clauses = ['1=1'];
  const params = {};
  const status = String(input?.status ?? 'open');
  if (['open', 'answered', 'closed'].includes(status)) {
    clauses.push('t.status = :status');
    params[':status'] = status;
  }
  if (['general', 'payment'].includes(input?.kind)) {
    clauses.push('t.kind = :kind');
    params[':kind'] = input.kind;
  }
  const where = clauses.join(' AND ');
  const [count, items] = await Promise.all([
    db.get(`SELECT COUNT(*) AS total FROM support_tickets t WHERE ${where}`, params),
    db.all(
      `SELECT t.id AS id, t.user_id AS userId, t.kind AS kind, t.subject AS subject, t.status AS status,
              t.created_at AS createdAt, t.updated_at AS updatedAt, u.display_name AS userName, u.public_id AS userPublicId,
              (SELECT m.body FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS lastBody
       FROM support_tickets t LEFT JOIN users u ON u.id = t.user_id
       WHERE ${where} ORDER BY t.updated_at DESC, t.id DESC LIMIT :lim OFFSET :off`,
      { ...params, ':lim': pageSize, ':off': (page - 1) * pageSize },
    ),
  ]);
  return { items, total: Number(count?.total ?? 0), page, pageSize };
});
