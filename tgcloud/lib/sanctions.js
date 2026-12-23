// Bans, whoever decides them: an administrator, trusted reports or the word filter.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { bans, users } from '../schema.js';
import { getAdminRole } from './adminCore.js';
import { endChat } from './chat.js';
import { tr } from './i18n.js';
import { dequeueSearch } from './matching.js';
import { addSeconds, nowDate } from './text.js';

// Reasons of automatic bans are stored as codes and shown in the reader's language.
const AUTO_REASONS = { auto_profanity: 'ban_auto_profanity', auto_reports: 'ban_auto_reports' };
export const banReasonText = (lang, reason) => (AUTO_REASONS[reason] ? tr(lang, AUTO_REASONS[reason]) : String(reason ?? ''));

// Owners cannot be sanctioned from any surface; other admins only by the owner.
export async function sanctionBlock(target, actorRole) {
  const role = await getAdminRole(target?.tgId);
  if (role === 'owner') return 'TARGET_IS_OWNER';
  if (role && actorRole !== 'owner') return 'TARGET_IS_ADMIN';
  return null;
}

export async function closeUserActivity(userId, reason) {
  await dequeueSearch(userId).catch((e) => console.warn('dequeue failed:', userId, e?.message));
  const active = await db.all(
    "SELECT id FROM chats WHERE status = 'active' AND (user_a_id = :uid OR user_b_id = :uid)", { ':uid': Number(userId) },
  );
  for (const chat of active) await endChat(chat.id, null, reason);
  return active.length;
}

// Bans the member and ends their search and chat. The new ban replaces an
// earlier one, unless `keepLonger` is set and the earlier one lasts longer.
export async function applyBan(target, { hours = 0, reason, createdById = null, keepLonger = false }) {
  const now = nowDate();
  const expiresAt = hours > 0 ? addSeconds(now, hours * 3600) : null;
  const active = await db.select().from(bans).where(and(eq(bans.userId, target.id), eq(bans.active, true))).all();
  const longer = active.some((ban) => !ban.expiresAt || (expiresAt && ban.expiresAt.getTime() >= expiresAt.getTime()));
  if (!(keepLonger && longer)) {
    await db.update(bans).set({ active: false, revokedAt: now }).where(and(eq(bans.userId, target.id), eq(bans.active, true))).run();
    await db.insert(bans).values({ userId: target.id, reason, createdById, expiresAt, active: true }).run();
    await db.update(users).set({ status: 'banned', banCount: sql`${users.banCount} + 1` }).where(eq(users.id, target.id)).run();
  }
  return { expiresAt, chatsClosed: await closeUserActivity(target.id, 'banned') };
}
