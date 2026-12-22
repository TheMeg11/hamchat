// Daily UTC maintenance task: retention cleanup, birthday rewards, orphan sweeps.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import {
  chatMessages,
  outboundMessages,
  users,
  invoiceOrders,
  shopQuotes,
  recentPairs,
} from '../schema.js';
import { getSetting } from '../lib/config.js';
import { maybeAwardBirthday } from '../lib/users.js';
import { sendText } from '../lib/outbox.js';
import { tehranMonthDay } from '../lib/dates.js';

export default async function (_input, _ctx) {
  const nowSec = Math.floor(Date.now() / 1000);

  // 1) Clean old sent/dead outbox rows (> 7 days)
  await db.delete(outboundMessages)
    .where(and(
      sql`${outboundMessages.status} IN ('sent', 'dead')`,
      sql`${outboundMessages.createdAt} < ${nowSec - 7 * 86400}`,
    ))
    .run();

  // 2) Clean expired unpaid orders & quotes (> 7 days)
  await db.delete(invoiceOrders)
    .where(and(
      sql`${invoiceOrders.paidAt} IS NULL`,
      sql`${invoiceOrders.expiresAt} < ${nowSec - 7 * 86400}`,
    ))
    .run();
  await db.delete(shopQuotes)
    .where(and(
      sql`${shopQuotes.status} IN ('quoted', 'expired')`,
      sql`${shopQuotes.expiresAt} < ${nowSec - 7 * 86400}`,
    ))
    .run();

  // 3) Clean stale recent_pairs (> 24 h)
  await db.delete(recentPairs)
    .where(sql`${recentPairs.endedAt} < ${nowSec - 86400}`)
    .run();

  // 4) Chat message retention (bounded batch to respect SQLite 10,000 rows_written limit)
  const privacy = await getSetting('privacy');
  const retentionDays = Math.max(7, Number(privacy?.chatRetentionDays ?? 30));
  const cutoffSec = nowSec - retentionDays * 86400;
  await db.run(sql`
    DELETE FROM chat_messages
    WHERE id IN (
      SELECT id FROM chat_messages WHERE created_at < ${cutoffSec} LIMIT 5000
    )
  `);

  // 5) Birthday rewards (capped at 15 sends per run to avoid Bot API loop silent kills)
  const today = tehranMonthDay();
  const bdayUsers = await db.select().from(users)
    .where(and(
      eq(users.status, 'active'),
      eq(users.botBlocked, false),
      eq(users.birthdayRewarded, false),
      eq(users.birthMonth, today.month),
      eq(users.birthDay, today.day),
    ))
    .limit(15)
    .all();

  for (const u of bdayUsers) {
    const res = await maybeAwardBirthday(u);
    if (res && res.coins > 0) {
      await sendText(u.tgId, `🎂 تولدت مبارک! ${res.coins} سکه هدیه تولد به حسابت اضافه شد 🎉`);
    }
  }
}
