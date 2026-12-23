// What a member is told when something of theirs changed: by an administrator or
// as a gift. No reason, no name of the administrator, nothing internal.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { memberNotices } from '../schema.js';
import { liveTime, tr } from './i18n.js';
import { enqueueOutbound, sendText } from './outbox.js';
import { nowDate } from './text.js';

const TEXT = {
  coins_added: 'change_coins_added', coins_removed: 'change_coins_removed',
  vip_added: 'change_vip_added', vip_removed: 'change_vip_removed',
  pass_added: 'change_pass_added', pass_removed: 'change_pass_removed',
  gift_got: 'benefit_gift_got',
};

// Call it only after the change succeeded. Once per operation: the row is the
// claim, so a repeated confirmation finds it and reports the first delivery.
export async function notifyChange(user, kind, opKey, params) {
  try {
    const [notice] = await db.insert(memberNotices).values({ opKey: `${kind}:${opKey}`, userId: user.id, kind })
      .onConflictDoNothing({ target: memberNotices.opKey }).returning();
    if (!notice) {
      const earlier = await db.select().from(memberNotices).where(eq(memberNotices.opKey, `${kind}:${opKey}`)).get();
      return { status: earlier?.status ?? 'pending' };
    }
    const status = await deliver(user, kind, params);
    await db.update(memberNotices).set({ status, updatedAt: nowDate() }).where(eq(memberNotices.id, notice.id)).run();
    return { status };
  } catch (error) {
    // The change itself stands; only the notice is missing.
    console.warn('notifyChange failed:', kind, error?.message);
    return { status: 'failed' };
  }
}

async function deliver(user, kind, { until, ...params }) {
  if (user.botBlocked) return 'blocked';
  const text = tr(user.language, TEXT[kind], { ...params, ...(until ? { until: liveTime(user.language, until) } : {}) });
  try {
    const result = await sendText(user.tgId, text, { parse_mode: 'HTML' });
    return result?.blocked ? 'blocked' : result?.queued ? 'queued' : 'sent';
  } catch (error) {
    // Telegram answered with a server error, so nothing was delivered: the outbox tries again.
    if (Number(error?.code) >= 500) {
      await enqueueOutbound(user.tgId, 'sendMessage', { chat_id: user.tgId, text, parse_mode: 'HTML' }, { delaySec: 30, lastError: `http ${error.code}` });
      return 'queued';
    }
    return 'failed';
  }
}
