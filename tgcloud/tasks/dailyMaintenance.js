// Daily bounded retention and operational cleanup.
import { db } from 'sdk';
import { and, sql } from 'sdk/db';
import { chatMessages, outboundMessages, invoiceOrders, shopQuotes, recentPairs } from '../schema.js';
import { getSetting } from '../lib/config.js';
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

  return { ok: true };
}

export default async function (_input, _ctx) {
  return await withTaskObservability('dailyMaintenance', daily);
}
