// A friendly nudge for members who stopped coming: at most one a week, only in
// the evening, and off for good with one tap.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { users } from '../schema.js';
import { questionForDay } from './dailyQuestion.js';
import { tehranDateTime } from './dates.js';
import { countNewLikes } from './discover.js';
import { tr } from './i18n.js';
import { btn, inline } from './keyboards.js';
import { sendText } from './outbox.js';
import { escapeHtml } from './text.js';

const DAY = 86400;
const AWAY_AFTER = 3 * DAY;
const GIVE_UP_AFTER = 60 * DAY;

export async function sendInactiveReminders({ now = new Date(), limit = 10 } = {}) {
  const hour = Number(tehranDateTime(now).slice(11, 13));
  if (hour < 18 || hour > 21) return 0;
  const nowSec = Math.floor(now.getTime() / 1000);
  const due = await db.all(`SELECT id FROM users WHERE status = 'active' AND bot_blocked = 0 AND reminders_off = 0
    AND registration_completed_at IS NOT NULL AND last_seen_at < :away AND last_seen_at > :gone
    AND (last_reminder_at IS NULL OR last_reminder_at < :week) ORDER BY last_seen_at LIMIT :lim`,
  { ':away': nowSec - AWAY_AFTER, ':gone': nowSec - GIVE_UP_AFTER, ':week': nowSec - 7 * DAY, ':lim': limit });
  let sent = 0;
  for (const { id } of due) {
    // Claimed before sending: a crash skips one reminder instead of repeating it.
    const [user] = await db.update(users).set({ lastReminderAt: now }).where(and(
      eq(users.id, Number(id)), sql`(${users.lastReminderAt} IS NULL OR ${users.lastReminderAt} < ${nowSec - 7 * DAY})`,
    )).returning();
    if (!user) continue;
    const lang = user.language;
    const name = escapeHtml(user.displayName);
    const likes = await countNewLikes(user);
    const text = likes > 0
      ? tr(lang, 'remind_likes', { name, count: likes })
      : tr(lang, 'remind_question', { name, question: escapeHtml(questionForDay().text) });
    const action = likes > 0
      ? btn(tr(lang, 'btn_see_who'), 'likes:show')
      : lang === 'fa' ? btn(tr(lang, 'btn_dq_answer'), 'dq:answer') : btn(tr(lang, 'btn_search'), 'search');
    await sendText(user.tgId, text, {
      parse_mode: 'HTML', bulk: true, reply_markup: inline([[action], [btn(tr(lang, 'btn_remind_off'), 'remind:off')]]),
    }).catch((error) => console.warn('reminder failed:', user.id, error?.message));
    sent++;
  }
  return sent;
}
