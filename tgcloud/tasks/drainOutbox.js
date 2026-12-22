// Durable SQLite Outbox drainer (runs every minute via cron & can be chained).
// Processes up to 15 due messages per run to stay well under Telegram Serverless
// wall-time (~30s) and sequential Bot API call limits.
import { api, db, BotApiError } from 'sdk';
import { eq, and, asc, sql } from 'sdk/db';
import { outboundMessages } from '../schema.js';
import { markUserBlocked } from '../lib/outbox.js';
import { setChatCooldown, isChatCoolingDown } from '../lib/rateGate.js';
import { addSeconds, nowDate } from '../lib/text.js';

export default async function (_input, _ctx) {
  const nowSec = Math.floor(Date.now() / 1000);
  const due = await db.select().from(outboundMessages)
    .where(and(
      eq(outboundMessages.status, 'pending'),
      sql`${outboundMessages.nextAttemptAt} <= ${nowSec}`,
    ))
    .orderBy(asc(outboundMessages.priority), asc(outboundMessages.id))
    .limit(15)
    .all();

  for (const row of due) {
    if (await isChatCoolingDown(row.chatId)) continue;

    // Claim row atomically
    const claimed = await db.update(outboundMessages)
      .set({ status: 'sending', attempts: sql`${outboundMessages.attempts} + 1` })
      .where(and(eq(outboundMessages.id, row.id), eq(outboundMessages.status, 'pending')))
      .returning();
    if (!claimed.length) continue;

    try {
      await api[row.method](row.params);
      await db.update(outboundMessages)
        .set({ status: 'sent', lastError: null })
        .where(eq(outboundMessages.id, row.id))
        .run();
    } catch (e) {
      if (e instanceof BotApiError || typeof e?.code === 'number') {
        if (e.code === 403) {
          await markUserBlocked(row.chatId);
          await db.update(outboundMessages)
            .set({ status: 'dead', lastError: '403 blocked' })
            .where(eq(outboundMessages.id, row.id))
            .run();
          continue;
        }
        if (e.code === 429) {
          const retry = Math.max(2, Number(e.parameters?.retry_after ?? 5));
          await setChatCooldown(row.chatId, retry);
          await db.update(outboundMessages)
            .set({
              status: 'pending',
              nextAttemptAt: addSeconds(nowDate(), retry),
              lastError: `429 retry_after=${retry}`,
            })
            .where(eq(outboundMessages.id, row.id))
            .run();
          continue;
        }
      }
      const nextAttempts = row.attempts + 1;
      const dead = nextAttempts >= row.maxAttempts;
      const backoffSec = Math.min(3600, 15 * (2 ** Math.min(nextAttempts, 6)));
      await db.update(outboundMessages)
        .set({
          status: dead ? 'dead' : 'pending',
          nextAttemptAt: addSeconds(nowDate(), backoffSec),
          lastError: String(e?.message ?? e).slice(0, 200),
        })
        .where(eq(outboundMessages.id, row.id))
        .run();
    }
  }
}
