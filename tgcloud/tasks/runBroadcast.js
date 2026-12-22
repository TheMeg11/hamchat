// Batched, resumable broadcast runner (self-chaining background task).
// - Sends at most 15 recipients per invocation (safe under Telegram Serverless's
//   ~30s wall time, ~3s CPU, and silent-kill threshold for long API loops).
// - Persists cursor_user_id in SQLite after every batch so progress survives errors.
// - On 429, reschedules itself with retry_after delay.
import { api, db, tasks, BotApiError } from 'sdk';
import { eq, sql } from 'sdk/db';
import { broadcastCampaigns } from '../schema.js';
import { listBroadcastAudienceIds } from '../lib/adminCore.js';
import { markUserBlocked, sendMedia, sendText } from '../lib/outbox.js';
import { nowDate } from '../lib/text.js';

const BATCH_SIZE = 15;

export default async function (input, ctx) {
  const campaignId = Number(input?.campaignId);
  if (!campaignId) return;

  const campaign = await db.select().from(broadcastCampaigns)
    .where(eq(broadcastCampaigns.id, campaignId)).get();
  if (!campaign || campaign.status === 'cancelled' || campaign.status === 'completed' || campaign.status === 'failed') {
    return;
  }

  if (campaign.status === 'queued') {
    await db.update(broadcastCampaigns)
      .set({ status: 'running', startedAt: nowDate() })
      .where(eq(broadcastCampaigns.id, campaignId))
      .run();
  }

  const batch = await listBroadcastAudienceIds(campaign.audience, {
    afterUserId: campaign.cursorUserId,
    limit: BATCH_SIZE,
  });

  if (!batch.length) {
    await db.update(broadcastCampaigns)
      .set({ status: 'completed', finishedAt: nowDate() })
      .where(eq(broadcastCampaigns.id, campaignId))
      .run();
    return;
  }

  let sent = 0;
  let failed = 0;
  let blocked = 0;
  let lastCursor = campaign.cursorUserId;
  let retryDelay = 1;

  for (const target of batch) {
    try {
      let res = null;
      if (campaign.kind === 'forward' && campaign.sourceChatId && campaign.sourceMessageId) {
        if (campaign.withAttribution) {
          try {
            await api.forwardMessage({
              chat_id: Number(target.tgId),
              from_chat_id: Number(campaign.sourceChatId),
              message_id: Number(campaign.sourceMessageId),
            });
          } catch (fwdErr) {
            // If source forward deleted/restricted, fall back to stored text/media copy
            if (campaign.mediaFileId && campaign.kind !== 'text') {
              res = await sendMedia(target.tgId, 'document', campaign.mediaFileId, {
                caption: campaign.textContent || undefined,
                bulk: true,
                queueOnThrottle: false,
              });
            } else if (campaign.textContent) {
              res = await sendText(target.tgId, campaign.textContent, { bulk: true, queueOnThrottle: false });
            } else {
              throw fwdErr;
            }
          }
        } else {
          await api.copyMessage({
            chat_id: Number(target.tgId),
            from_chat_id: Number(campaign.sourceChatId),
            message_id: Number(campaign.sourceMessageId),
          });
        }
      } else if (campaign.mediaFileId && campaign.kind !== 'text') {
        res = await sendMedia(target.tgId, campaign.kind, campaign.mediaFileId, {
          caption: campaign.textContent || undefined,
          bulk: true,
          queueOnThrottle: false,
        });
      } else {
        res = await sendText(target.tgId, campaign.textContent ?? '', {
          bulk: true,
          queueOnThrottle: false,
        });
      }
      if (res?.blocked) {
        blocked++;
        lastCursor = target.id;
        continue;
      }
      sent++;
      lastCursor = target.id;
    } catch (e) {
      if (e instanceof BotApiError || typeof e?.code === 'number') {
        if (e.code === 403) {
          await markUserBlocked(target.tgId);
          blocked++;
          lastCursor = target.id;
          continue;
        }
        if (e.code === 429) {
          retryDelay = Math.max(2, Number(e.parameters?.retry_after ?? 5));
          break; // Stop batch cleanly and resume from lastCursor
        }
      }
      failed++;
      lastCursor = target.id;
    }
  }

  await db.update(broadcastCampaigns)
    .set({
      cursorUserId: lastCursor,
      sentCount: sql`${broadcastCampaigns.sentCount} + ${sent}`,
      failedCount: sql`${broadcastCampaigns.failedCount} + ${failed}`,
      blockedCount: sql`${broadcastCampaigns.blockedCount} + ${blocked}`,
    })
    .where(eq(broadcastCampaigns.id, campaignId))
    .run();

  // Chain next batch
  const nextName = ctx?.task?.name || 'runBroadcast';
  await tasks.enqueue(nextName, { campaignId }, { delay: retryDelay });
}
