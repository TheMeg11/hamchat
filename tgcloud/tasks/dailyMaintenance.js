// Daily bounded retention, birthday rewards, and operational cleanup.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { chatMessages, outboundMessages, users, invoiceOrders, shopQuotes, recentPairs } from '../schema.js';
import { getSetting } from '../lib/config.js';
import { maybeAwardBirthday } from '../lib/users.js';
import { sendText } from '../lib/outbox.js';
import { tehranMonthDay } from '../lib/dates.js';
import { tr } from '../lib/i18n.js';
import { withTaskObservability } from '../lib/taskObservability.js';

async function daily() {
  const nowSec = Math.floor(Date.now() / 1000);
  await db.delete(outboundMessages).where(and(
    sql`${outboundMessages.status} IN ('sent', 'failed', 'dead_letter', 'dead')`,
    sql`${outboundMessages.createdAt} < ${nowSec - 7 * 86400}`,
  )).run();
  await db.delete(invoiceOrders).where(and(
    sql`${invoiceOrders.paidAt} IS NULL`, sql`${invoiceOrders.expiresAt} < ${nowSec - 7 * 86400}`,
  )).run();
  await db.delete(shopQuotes).where(and(
    sql`${shopQuotes.status} IN ('quoted', 'expired')`, sql`${shopQuotes.expiresAt} < ${nowSec - 7 * 86400}`,
  )).run();
  await db.delete(recentPairs).where(sql`${recentPairs.endedAt} < ${nowSec - 86400}`).run();

  const privacy = await getSetting('privacy');
  const retentionDays = Math.max(7, Number(privacy?.chatRetentionDays ?? 30));
  const cutoffSec = nowSec - retentionDays * 86400;
  await db.run(sql`DELETE FROM chat_messages WHERE id IN (SELECT id FROM chat_messages WHERE created_at < ${cutoffSec} LIMIT 5000)`);

  const today = tehranMonthDay();
  const bdayUsers = await db.select().from(users).where(and(
    eq(users.status, 'active'), eq(users.botBlocked, false), eq(users.birthdayRewarded, false),
    eq(users.birthMonth, today.month), eq(users.birthDay, today.day),
  )).limit(15).all();
  for (const user of bdayUsers) {
    const result = await maybeAwardBirthday(user);
    if (result && result.coins > 0) {
      await sendText(user.tgId, tr(user.language, 'birthday_greet', { name: user.displayName, coins: result.coins }));
    }
  }
  return { ok: true };
}

export default async function (_input, _ctx) {
  return await withTaskObservability('dailyMaintenance', daily);
}
