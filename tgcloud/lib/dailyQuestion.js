// Question of the day (Persian). The question depends only on the Tehran date,
// so everybody gets the same one, nothing has to be scheduled, and a question
// returns only after all the others have been used.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { dailyAnswers } from '../schema.js';
import { DAILY_QUESTIONS } from './banks/dailyQuestions.js';
import { getSetting, getModerationDictionary } from './config.js';
import { tehranDay } from './dates.js';
import { creditCoins } from './economy.js';
import { moderateText } from './moderation.js';
import { allowAction } from './rateGate.js';

const LAUNCH_DAY = Date.UTC(2026, 11, 23) / 86_400_000;
// 367 shares no factor with 1000, so stepping by it visits every question once
// before repeating. The bank is grouped into topics of 50, so each step also
// lands in a different topic from the day before.
const STEP = 367;
const HIDE_AFTER_REPORTS = 3;
export const ANSWER_MAX = 500;

export function questionForDay(day = tehranDay()) {
  const index = Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000) - LAUNCH_DAY;
  const size = DAILY_QUESTIONS.length;
  const id = (((index * STEP) % size) + size) % size;
  return { id, day, text: DAILY_QUESTIONS[id] };
}

const visible = (day) => and(eq(dailyAnswers.day, day), eq(dailyAnswers.hidden, false));

export async function getTodaySummary(user) {
  const question = questionForDay();
  const [count, mine, econ] = await Promise.all([
    db.$count(dailyAnswers, visible(question.day)),
    db.select().from(dailyAnswers).where(and(eq(dailyAnswers.day, question.day), eq(dailyAnswers.userId, user.id))).get(),
    getSetting('economy'),
  ]);
  return { question, count, mine: mine ?? null, reward: Math.max(0, Number(econ?.dailyQuestionReward ?? 3)) };
}

export async function saveAnswer(user, day, raw) {
  if (day !== tehranDay()) return { ok: false, reason: 'QUESTION_CHANGED' };
  const body = String(raw ?? '').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length < 2 || body.length > ANSWER_MAX) return { ok: false, reason: 'LENGTH' };
  const dict = await getModerationDictionary();
  const check = moderateText(body, await getSetting('moderation'), dict.words, dict.allow);
  if (!check.ok) return { ok: false, reason: check.reason };

  const [row] = await db.insert(dailyAnswers).values({ day, questionId: questionForDay(day).id, userId: user.id, body })
    .onConflictDoNothing().returning();
  if (!row) return { ok: false, reason: 'ALREADY_ANSWERED' };
  const { reward } = await getTodaySummary(user);
  if (reward > 0) await creditCoins(user.id, reward, 'daily_question', { reference: `dq:${user.id}:${day}` });
  return { ok: true, reward };
}

export async function listAnswers(user, { offset = 0, limit = 5 } = {}) {
  return await db.all(`SELECT a.id, a.body, u.id AS userId, u.display_name AS displayName,
      (u.discover_status = 'on') AS listed
    FROM daily_answers a JOIN users u ON u.id = a.user_id
    WHERE a.day = :day AND a.hidden = 0 AND u.id != :me AND u.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = :me AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = :me))
    ORDER BY a.id DESC LIMIT :lim OFFSET :off`,
  { ':day': tehranDay(), ':me': user.id, ':lim': limit, ':off': Math.max(0, Number(offset) || 0) });
}

export async function reportAnswer(user, answerId) {
  const id = Number(answerId);
  if (!(await allowAction(`answerreport:${id}`, user.id, 1, 2_000_000))) return false;
  await db.update(dailyAnswers).set({
    reports: sql`${dailyAnswers.reports} + 1`,
    hidden: sql`CASE WHEN ${dailyAnswers.reports} + 1 >= ${HIDE_AFTER_REPORTS} THEN 1 ELSE ${dailyAnswers.hidden} END`,
  }).where(eq(dailyAnswers.id, id)).run();
  return true;
}
