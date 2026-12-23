// User CRUD, registration FSM, profile management, referrals, daily bonus & birthdays.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import {
  users,
  memberProfiles,
  referrals,
  dailyClaims,
  bans,
  friendshipInvites,
} from '../schema.js';
import { getSetting } from './config.js';
import { creditCoins } from './economy.js';
import { newPublicId, newToken, nowDate, nowUnixSec, toAsciiDigits } from './text.js';
import { MIN_AGE, tehranDay, previousTehranDay, isBirthdayToday, parseCanonicalDate } from './dates.js';

export async function getUserByTgId(tgId) {
  return await db.select().from(users).where(eq(users.tgId, Number(tgId))).get();
}

export async function getUserById(userId) {
  return await db.select().from(users).where(eq(users.id, Number(userId))).get();
}

export async function resolveUser(raw) {
  const s = toAsciiDigits(raw).trim();
  if (!s) return null;
  if (s.startsWith('@')) {
    const uname = s.slice(1).toLowerCase();
    return await db.select().from(users).where(sql`lower(${users.username}) = ${uname}`).get();
  }
  if (/^U[0-9A-F]{8}$/i.test(s)) {
    return await db.select().from(users).where(eq(users.publicId, s.toUpperCase())).get();
  }
  if (/^\d+$/.test(s)) {
    const num = Number(s);
    const byTg = await getUserByTgId(num);
    if (byTg) return byTg;
    return await getUserById(num);
  }
  const uname = s.toLowerCase();
  return await db.select().from(users).where(sql`lower(${users.username}) = ${uname}`).get();
}

export async function ensureUser(tgFrom, { lang = 'fa' } = {}) {
  const tgId = Number(tgFrom.id);
  const existing = await getUserByTgId(tgId);
  if (existing) {
    // Update last_seen_at at most once per minute (reduces write amplification)
    const nowMs = Date.now();
    const lastMs = existing.lastSeenAt ? existing.lastSeenAt.getTime() : 0;
    const usernameChanged = (tgFrom.username ?? null) !== (existing.username ?? null);
    if (nowMs - lastMs > 60_000 || usernameChanged || existing.botBlocked) {
      await db.update(users)
        .set({
          lastSeenAt: nowDate(),
          ...(usernameChanged ? { username: tgFrom.username ?? null } : {}),
          ...(existing.botBlocked ? { botBlocked: false } : {}),
        })
        .where(eq(users.id, existing.id))
        .run();
      existing.lastSeenAt = nowDate();
      existing.username = tgFrom.username ?? null;
      existing.botBlocked = false;
    }
    return { user: existing, isNew: false };
  }

  const fallbackName = [tgFrom.first_name, tgFrom.last_name].filter(Boolean).join(' ').trim().slice(0, 40) || 'کاربر';
  const safeLang = tgFrom.language_code?.startsWith('en')
    ? 'en'
    : tgFrom.language_code?.startsWith('ru')
      ? 'ru'
      : lang;

  const now = nowDate();
  const [created] = await db.insert(users).values({
    tgId,
    publicId: newPublicId(),
    username: tgFrom.username ?? null,
    displayName: fallbackName,
    age: 0,
    gender: '',
    language: safeLang,
    registeredAt: now,
    lastSeenAt: now,
    state: { step: 'lang', ts: nowUnixSec() },
  }).onConflictDoNothing({ target: users.tgId }).returning();

  if (!created) {
    return { user: await getUserByTgId(tgId), isNew: false };
  }
  await db.insert(memberProfiles).values({ userId: created.id }).onConflictDoNothing({ target: memberProfiles.userId }).run();
  return { user: created, isNew: true };
}

export async function setState(userId, stateObj) {
  const next = stateObj && typeof stateObj === 'object'
    ? { ...stateObj, ts: stateObj.ts ?? nowUnixSec() }
    : null;
  await db.update(users).set({ state: next }).where(eq(users.id, Number(userId))).run();
  return next;
}

export function stateStartedAt(state) {
  return typeof state?.ts === 'number' ? state.ts : 0;
}

export function isRegistered(user) {
  return Boolean(
    user
    && user.acceptedRulesAt
    && user.birthDate
    && parseCanonicalDate(user.birthDate)
    && user.age >= MIN_AGE
    && (user.gender === 'male' || user.gender === 'female')
    && user.registrationCompletedAt
  );
}

export function nextRegistrationStep(user) {
  if (!user.acceptedRulesAt) return 'rules';
  const step = user.state?.step;
  // `review` marks a detour from the final preview to change one field.
  const editing = Boolean(user.state?.review);
  if (!user.displayName || step === 'reg_name') return 'reg_name';
  if ((editing && step === 'reg_birth') || !parseCanonicalDate(user.birthDate) || !(user.age >= MIN_AGE)) return 'reg_birth';
  if ((editing && step === 'reg_gender') || (user.gender !== 'male' && user.gender !== 'female')) return 'reg_gender';
  if (user.registrationCompletedAt) return null;
  return step === 'reg_review' ? 'reg_review' : 'reg_media';
}

export async function ensureFriendInviteCode(userId) {
  const existing = await db.select().from(friendshipInvites).where(eq(friendshipInvites.ownerId, Number(userId))).get();
  if (existing) return existing.code;
  const code = 'f' + newToken(6);
  const [created] = await db.insert(friendshipInvites)
    .values({ ownerId: Number(userId), code })
    .onConflictDoNothing({ target: friendshipInvites.ownerId })
    .returning();
  if (created) return created.code;
  const again = await db.select().from(friendshipInvites).where(eq(friendshipInvites.ownerId, Number(userId))).get();
  return again.code;
}

// Only people who are still registering can be referred; an established member
// opening a friend's link does not turn into a paid referral.
export async function bindReferrer(userId, referrerId, source = 'direct') {
  const user = await getUserById(userId);
  if (!user || user.referredById || user.registrationCompletedAt) return false;
  const referrer = referrerId ? await getUserById(referrerId) : null;
  if (!referrer || referrer.id === user.id) return false;

  const updated = await db.update(users)
    .set({ referredById: referrer.id })
    .where(and(eq(users.id, user.id), sql`${users.referredById} IS NULL`))
    .returning({ id: users.id });
  if (!updated.length) return false;

  await db.insert(referrals).values({
    referrerId: referrer.id,
    referredId: user.id,
    source,
  }).onConflictDoNothing({ target: referrals.referredId }).run();

  await db.update(users)
    .set({ referralCount: sql`${users.referralCount} + 1` })
    .where(eq(users.id, referrer.id))
    .run();
  return true;
}

export async function awardRegistrationBonus(userId) {
  const user = await getUserById(userId);
  if (!user || user.registrationRewarded) return { awarded: false, coins: 0 };
  const claimed = await db.update(users)
    .set({ registrationRewarded: true })
    .where(and(eq(users.id, user.id), eq(users.registrationRewarded, false)))
    .returning({ id: users.id });
  if (!claimed.length) return { awarded: false, coins: 0 };

  const econ = await getSetting('economy');
  const coins = Math.max(0, Number(econ?.initialReward ?? 20));
  if (coins > 0) {
    await creditCoins(user.id, coins, 'registration_bonus', {
      reference: `regbonus:${user.id}`,
      note: 'Welcome bonus',
    });
  }
  return { awarded: true, coins };
}

export async function maybeAwardFirstChatReferral(userId) {
  const ref = await db.select().from(referrals)
    .where(and(eq(referrals.referredId, Number(userId)), eq(referrals.rewarded, false))).get();
  if (!ref) return null;
  const app = await getSetting('app');
  if (app?.enableReferralSystem === false) return null;
  const claimed = await db.update(referrals)
    .set({ rewarded: true, rewardedAt: nowDate() })
    .where(and(eq(referrals.id, ref.id), eq(referrals.rewarded, false)))
    .returning();
  if (!claimed.length) return null;

  const econ = await getSetting('economy');
  const coins = Math.max(0, Number(econ?.referralRewardPerParty ?? 50));
  if (coins > 0) {
    await creditCoins(ref.referrerId, coins, 'referral_reward', { reference: `ref:r:${ref.id}` });
    await creditCoins(ref.referredId, coins, 'referral_reward', { reference: `ref:u:${ref.id}` });
  }
  return { referrerId: ref.referrerId, referredId: ref.referredId, coins };
}

export async function dailyBonusOpen(userId) {
  if ((await getSetting('app'))?.enableDailyRewards === false) return false;
  return !(await db.$count(dailyClaims, and(eq(dailyClaims.userId, Number(userId)), eq(dailyClaims.day, tehranDay()))));
}

export async function claimDailyBonus(userId) {
  const app = await getSetting('app');
  if (app?.enableDailyRewards === false) return { ok: false, reason: 'DISABLED' };
  const today = tehranDay();
  const existing = await db.select().from(dailyClaims)
    .where(and(eq(dailyClaims.userId, Number(userId)), eq(dailyClaims.day, today))).get();
  if (existing) return { ok: false, reason: 'ALREADY_CLAIMED', claim: existing };

  const yesterday = previousTehranDay(today);
  const prev = await db.select().from(dailyClaims)
    .where(and(eq(dailyClaims.userId, Number(userId)), eq(dailyClaims.day, yesterday))).get();
  const streak = prev ? Math.min(30, prev.streak + 1) : 1;

  const econ = await getSetting('economy');
  const base = Math.max(1, Number(econ?.dailyBonus ?? 5));
  const reward = base + Math.min(Math.max(0, Number(econ?.dailyStreakMax ?? 9)), Math.floor((streak - 1) / 3));

  const inserted = await db.insert(dailyClaims).values({
    userId: Number(userId),
    day: today,
    streak,
    reward,
  }).onConflictDoNothing().returning();
  if (!inserted.length) return { ok: false, reason: 'ALREADY_CLAIMED' };

  const credit = await creditCoins(userId, reward, 'daily_bonus', {
    reference: `daily:${userId}:${today}`,
    note: `streak=${streak}`,
  });
  return { ok: true, reward, streak, balance: credit.balance };
}

export async function maybeAwardBirthday(user) {
  if (!user || user.birthdayRewarded) return false;
  if (!isBirthdayToday(user.birthMonth, user.birthDay)) return false;
  const claimed = await db.update(users)
    .set({ birthdayRewarded: true })
    .where(and(eq(users.id, user.id), eq(users.birthdayRewarded, false)))
    .returning({ id: users.id });
  if (!claimed.length) return false;

  const econ = await getSetting('economy');
  const coins = Math.max(0, Number(econ?.birthdayReward ?? 10));
  if (coins > 0) {
    await creditCoins(user.id, coins, 'birthday_reward', {
      reference: `bday:${user.id}:${tehranDay().slice(0, 4)}`,
    });
  }
  return { coins };
}

// Closes one expired ban and reactivates the user unless another ban is still in force.
export async function expireBan(ban) {
  await db.update(bans).set({ active: false, revokedAt: nowDate() }).where(eq(bans.id, ban.id)).run();
  await db.run(sql`UPDATE users SET status = 'active' WHERE id = ${ban.userId} AND status = 'banned'
    AND NOT EXISTS (SELECT 1 FROM bans WHERE user_id = ${ban.userId} AND active = 1)`);
}

export async function getActiveBan(userId) {
  const rows = await db.select().from(bans)
    .where(and(eq(bans.userId, Number(userId)), eq(bans.active, true))).all();
  let current = null;
  for (const row of rows) {
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) await expireBan(row);
    else current ??= row;
  }
  return current;
}

export async function getProfileSummary(userId) {
  const u = await getUserById(userId);
  if (!u) return null;
  const p = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, u.id)).get();
  const isVip = Boolean(p?.vipUntil && p.vipUntil.getTime() > Date.now());
  const hasMsgPass = Boolean(p?.messagePassUntil && p.messagePassUntil.getTime() > Date.now());
  return { user: u, profile: p, isVip, hasMsgPass };
}
