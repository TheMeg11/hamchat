// VIP and the message pass: the only place that changes how long they last.
//
// There are no transactions, so a grant is written in two steps that can be
// resumed: first the record (unique per purchase), then one statement that adds
// the days to whatever is there at that moment. Two grants at once therefore
// add up instead of overwriting each other, and a crash in between is finished
// by finishGrants().
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { memberGrants, memberProfiles } from '../schema.js';
import { nowDate } from './text.js';

const FIELDS = { vip30: ['vip_until', 'vipUntil'], msg_pass7: ['message_pass_until', 'messagePassUntil'] };
export const isPeriod = (sku) => Object.hasOwn(FIELDS, sku);

async function applyRecorded(grant) {
  const [column, field] = FIELDS[grant.sku];
  const now = Math.floor(Date.now() / 1000);
  const next = Number(grant.days) > 0
    ? sql`MAX(COALESCE(${memberProfiles[field]}, 0), ${now}) + ${Number(grant.days) * 86400}` : sql`NULL`;
  await db.insert(memberProfiles).values({ userId: grant.userId }).onConflictDoNothing({ target: memberProfiles.userId }).run();
  // The list of applied grants changes in the same statement as the period, so
  // repeating this after a crash, or by two workers at once, is harmless.
  const mark = `|${grant.id}|`;
  await db.update(memberProfiles).set({
    [field]: next, appliedGrants: sql`substr(${mark} || COALESCE(${memberProfiles.appliedGrants}, ''), 1, 1000)`, updatedAt: nowDate(),
  }).where(and(eq(memberProfiles.userId, grant.userId), sql`instr(COALESCE(${memberProfiles.appliedGrants}, ''), ${mark}) = 0`)).run();
  const row = await db.get(`SELECT ${column} AS until FROM member_profiles WHERE user_id = :id`, { ':id': grant.userId });
  const until = row?.until ? new Date(Number(row.until) * 1000) : null;
  await db.update(memberGrants).set({ appliedAt: nowDate(), expiresAt: until ?? nowDate() })
    .where(and(eq(memberGrants.id, grant.id), sql`${memberGrants.appliedAt} IS NULL`)).run();
  return until;
}

// Adds `days` (0 takes the benefit away). The same purchaseId works once.
export async function grantPeriod(userId, sku, days, purchaseId) {
  if (!isPeriod(sku)) throw new Error('UNKNOWN_PERIOD');
  const [grant] = await db.insert(memberGrants).values({ userId: Number(userId), sku, purchaseId, days })
    .onConflictDoNothing({ target: memberGrants.purchaseId }).returning();
  if (!grant) {
    const earlier = await db.select().from(memberGrants).where(eq(memberGrants.purchaseId, purchaseId)).get();
    return { ok: true, duplicate: true, until: earlier?.expiresAt ?? null };
  }
  return { ok: true, duplicate: false, until: await applyRecorded(grant) };
}

// Recorded more than two minutes ago and still not applied: the worker is gone.
export async function finishGrants(limit = 20) {
  const pending = await db.select().from(memberGrants).where(and(
    sql`${memberGrants.appliedAt} IS NULL AND ${memberGrants.days} IS NOT NULL`,
    sql`${memberGrants.createdAt} < ${Math.floor(Date.now() / 1000) - 120}`,
  )).limit(limit).all();
  for (const grant of pending) await applyRecorded(grant);
  return pending.length;
}
