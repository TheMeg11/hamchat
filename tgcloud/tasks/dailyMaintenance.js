// Daily bounded retention and operational cleanup.
import { db } from 'sdk';
import { and, sql } from 'sdk/db';
import { outboundMessages, invoiceOrders, shopQuotes, recentPairs } from '../schema.js';
import { destroyExpiredBackups } from '../lib/backup.js';
import { closedForRestore, getSetting } from '../lib/config.js';
import { pruneProfileViews } from '../lib/discover.js';
import { withTaskObservability } from '../lib/taskObservability.js';

async function daily() {
  if (await closedForRestore()) return { ok: true, skipped: true };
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

  await pruneProfileViews();
  const backupsExpired = await destroyExpiredBackups();
  // Nothing reads these any more; they would only grow.
  await db.run(sql`DELETE FROM task_runs WHERE id IN (SELECT id FROM task_runs WHERE started_at < ${nowSec - 30 * 86400} AND id NOT IN (SELECT MAX(id) FROM task_runs GROUP BY task_name) LIMIT 5000)`);
  await db.run(sql`DELETE FROM queue_entries WHERE status NOT IN ('waiting', 'matching') AND updated_at < ${nowSec - 7 * 86400}`);
  await db.run(sql`DELETE FROM admin_notifications WHERE created_at < ${nowSec - 90 * 86400}`);
  await db.run(sql`DELETE FROM security_events WHERE kind = 'runtime_error' AND created_at < ${nowSec - 30 * 86400}`);
  await db.run(sql`DELETE FROM member_notices WHERE created_at < ${nowSec - 90 * 86400}`);

  // Reports go back 90 days; retention needs another 30 after the sign-up.
  await db.run(sql`DELETE FROM analytics_events WHERE id IN (SELECT id FROM analytics_events WHERE created_at < ${nowSec - 120 * 86400} LIMIT 5000)`);
  await db.run(sql`DELETE FROM activity_days WHERE id IN (SELECT id FROM activity_days WHERE day < date('now', '-180 days') LIMIT 5000)`);

  return { ok: true, backupsExpired };
}

export default async function (_input, _ctx) {
  return await withTaskObservability('dailyMaintenance', daily);
}
