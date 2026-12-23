import { db, EndpointError } from 'sdk';
import { eq, desc } from 'sdk/db';
import { withdrawalRequests, users } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { clampInt } from '../lib/validators.js';

export default endpoint('getWithdrawals', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'withdrawals.manage');

  // Optional audited reveal of full card/IBAN destination for one request
  if (input?.revealId) {
    const req = await db.select().from(withdrawalRequests)
      .where(eq(withdrawalRequests.id, Number(input.revealId))).get();
    if (!req) throw new EndpointError('Withdrawal not found', { code: 'NOT_FOUND' });
    await logAudit(admin.tgId, admin.role, 'withdrawals.destination_revealed', 'withdrawal', String(req.id));
    return { id: req.id, destType: req.destType, destFull: req.destFull };
  }

  const status = String(input?.status ?? 'pending');
  const page = clampInt(input?.page, 1, 500, 1);
  const pageSize = 25;
  const where = status === 'all' ? undefined : eq(withdrawalRequests.status, status);
  let query = db.select().from(withdrawalRequests).orderBy(desc(withdrawalRequests.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
  if (where) query = query.where(where);
  const [rows, total] = await Promise.all([query.all(), db.$count(withdrawalRequests, where)]);

  const items = [];
  for (const r of rows) {
    const u = await db.select({ id: users.id, publicId: users.publicId, displayName: users.displayName, tgId: users.tgId })
      .from(users).where(eq(users.id, r.userId)).get();
    const { destFull: _hidden, ...safe } = r;
    items.push({ ...safe, user: u ?? null });
  }
  return { items, total, page, pageSize };
});
