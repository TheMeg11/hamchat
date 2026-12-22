import { db, EndpointError } from 'sdk';
import { eq, sql } from 'sdk/db';
import { users, bans, adminNotes, adminTags } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { creditCoins, debitCoins } from '../lib/economy.js';
import { addSeconds, nowDate } from '../lib/text.js';

export default async function (input, ctx) {
  const action = String(input?.action ?? '');
  const userId = Number(input?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new EndpointError('Valid userId required', { code: 'INVALID_USER_ID' });
  }

  if (action === 'ban') {
    const admin = await requireEndpointAdmin(ctx, 'users.ban');
    const hours = Number(input?.hours ?? 0);
    const reason = String(input?.reason ?? 'Banned via admin Mini App').trim().slice(0, 300);
    const expiresAt = hours > 0 ? addSeconds(nowDate(), hours * 3600) : null;
    await db.insert(bans).values({ userId, reason, createdById: admin.tgId, expiresAt, active: true }).run();
    await db.update(users).set({ status: 'banned', banCount: sql`${users.banCount} + 1` }).where(eq(users.id, userId)).run();
    await logAudit(admin.tgId, admin.role, 'users.banned', 'user', String(userId), { hours, reason });
    return { ok: true, status: 'banned' };
  }

  if (action === 'unban') {
    const admin = await requireEndpointAdmin(ctx, 'users.ban');
    await db.update(bans).set({ active: false, revokedAt: nowDate() }).where(eq(bans.userId, userId)).run();
    await db.update(users).set({ status: 'active' }).where(eq(users.id, userId)).run();
    await logAudit(admin.tgId, admin.role, 'users.unbanned', 'user', String(userId));
    return { ok: true, status: 'active' };
  }

  if (action === 'adjust_coins') {
    const admin = await requireEndpointAdmin(ctx, 'users.coins');
    const delta = Math.trunc(Number(input?.delta));
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1000000) {
      throw new EndpointError('Delta must be a non-zero integer', { code: 'INVALID_DELTA' });
    }
    const note = String(input?.note ?? `Mini App by ${admin.tgId}`).slice(0, 200);
    const res = delta > 0
      ? await creditCoins(userId, delta, 'admin_adjust', { note })
      : await debitCoins(userId, -delta, 'admin_adjust', { note, applyFeePolicy: false });
    if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
    await logAudit(admin.tgId, admin.role, 'users.coins_adjusted', 'user', String(userId), { delta, balance: res.balance });
    return { ok: true, balance: res.balance };
  }

  if (action === 'add_note') {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const body = String(input?.body ?? '').trim().slice(0, 1000);
    if (!body) throw new EndpointError('Note body required', { code: 'EMPTY_NOTE' });
    const [note] = await db.insert(adminNotes).values({ userId, authorTgId: admin.tgId, body }).returning();
    await logAudit(admin.tgId, admin.role, 'users.note_added', 'user', String(userId));
    return { ok: true, note };
  }

  if (action === 'add_tag') {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const tag = String(input?.tag ?? '').trim().slice(0, 32);
    if (!tag) throw new EndpointError('Tag required', { code: 'EMPTY_TAG' });
    await db.insert(adminTags).values({ userId, tag, authorTgId: admin.tgId }).onConflictDoNothing().run();
    return { ok: true, tag };
  }

  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
}
