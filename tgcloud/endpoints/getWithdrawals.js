import { db, EndpointError } from 'sdk';
import { eq, desc } from 'sdk/db';
import { withdrawalRequests, users } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';

export default async function (input, ctx) {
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
  const rows = status === 'all'
    ? await db.select().from(withdrawalRequests).orderBy(desc(withdrawalRequests.createdAt)).limit(50).all()
    : await db.select().from(withdrawalRequests).where(eq(withdrawalRequests.status, status)).orderBy(desc(withdrawalRequests.createdAt)).limit(50).all();

  const items = [];
  for (const r of rows) {
    const u = await db.select({ id: users.id, publicId: users.publicId, displayName: users.displayName, tgId: users.tgId })
      .from(users).where(eq(users.id, r.userId)).get();
    const { destFull: _hidden, ...safe } = r;
    items.push({ ...safe, user: u ?? null });
  }
  return { items };
}
