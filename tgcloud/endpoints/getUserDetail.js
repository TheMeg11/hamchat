import { db, EndpointError } from 'sdk';
import { eq, desc } from 'sdk/db';
import {
  users,
  memberProfiles,
  coinTransactions,
  bans,
  reports,
  adminNotes,
  adminTags,
  payments,
} from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';

export default async function (input, ctx) {
  await requireEndpointAdmin(ctx, 'users.view');
  const userId = Number(input?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new EndpointError('Valid userId required', { code: 'INVALID_USER_ID' });
  }
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new EndpointError('User not found', { code: 'NOT_FOUND' });

  const [profile, txns, userBans, userReports, notes, tags, userPayments] = await Promise.all([
    db.select().from(memberProfiles).where(eq(memberProfiles.userId, userId)).get(),
    db.select().from(coinTransactions).where(eq(coinTransactions.userId, userId)).orderBy(desc(coinTransactions.createdAt)).limit(30).all(),
    db.select().from(bans).where(eq(bans.userId, userId)).orderBy(desc(bans.createdAt)).limit(10).all(),
    db.select().from(reports).where(eq(reports.reportedId, userId)).orderBy(desc(reports.createdAt)).limit(15).all(),
    db.select().from(adminNotes).where(eq(adminNotes.userId, userId)).orderBy(desc(adminNotes.createdAt)).limit(20).all(),
    db.select().from(adminTags).where(eq(adminTags.userId, userId)).all(),
    db.select().from(payments).where(eq(payments.userId, userId)).orderBy(desc(payments.createdAt)).limit(20).all(),
  ]);

  // Never expose internal state blobs unnecessarily
  const { state: _state, ...safeUser } = user;
  return {
    user: safeUser,
    profile: profile ?? null,
    coinTransactions: txns,
    bans: userBans,
    reportsReceived: userReports,
    notes,
    tags: tags.map((t) => t.tag),
    payments: userPayments,
  };
}
