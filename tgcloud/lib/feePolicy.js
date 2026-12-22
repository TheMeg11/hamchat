// Server-only fee exemptions for configured Telegram owner IDs.
// IMPORTANT (v2.22 invariant): `message_cost` is deliberately NOT exempt so the
// partner sees real wallet deductions in active chats. Owners acquire free
// coins via economy.grantFreeCoins() instead.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { getOwnerIds } from './config.js';

export const FREE_FEE_TYPES = new Set([
  'gender_filter_cost',
  'name_change',
  'age_change',
  'game_entry',
  'reconnect_cost',
  'shop_purchase',
]);

export const FREE_PRODUCTS = new Set(['games', 'theme_ocean', 'theme_garden']);

export async function isSuperadminByTgId(tgId) {
  const num = Number(tgId);
  if (!Number.isSafeInteger(num) || num <= 0) return false;
  const owners = await getOwnerIds();
  return owners.includes(num);
}

export async function isSuperadminUser(userId) {
  const row = await db.select({
    id: users.id,
    tgId: users.tgId,
    status: users.status,
    botBlocked: users.botBlocked,
  }).from(users).where(eq(users.id, Number(userId))).get();
  if (!row || row.status !== 'active' || row.botBlocked) return false;
  return await isSuperadminByTgId(row.tgId);
}

export async function feeAmount(userId, amount, feeType) {
  if (amount > 0 && FREE_FEE_TYPES.has(feeType) && await isSuperadminUser(userId)) {
    return 0;
  }
  return amount;
}
