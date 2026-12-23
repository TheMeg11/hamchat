// Advertising links: t.me/<bot>?start=<code>. The code is free text chosen by
// the owner, so it could look like a member's link (r…, c…, a…, f…, g…). Both
// sides check: a campaign may not use a member's link, and a member may not
// claim a suffix that would turn into a campaign's code.
import { db } from 'sdk';
import { eq, and, inArray, sql } from 'sdk/db';
import { adCampaigns, adClicks, users } from '../schema.js';
import { creditCoins } from './economy.js';
import { nowDate } from './text.js';

const CODE = /^[a-z0-9_-]{2,40}$/;
const TEHRAN_OFFSET = 12600;

export function normalizeAdCode(value) {
  const code = String(value ?? '').trim().toLowerCase();
  return CODE.test(code) ? code : null;
}

const findCampaign = async (code) => await db.select().from(adCampaigns).where(eq(adCampaigns.code, code)).get() ?? null;

// true when the code already opens somebody's personal link.
export async function isMemberLink(code) {
  const suffix = code.slice(1);
  if (['r', 'c', 'a'].includes(code[0])
    && await db.get('SELECT id FROM users WHERE lower(referral_code) = :s OR lower(anon_link_code) = :s LIMIT 1', { ':s': suffix })) return true;
  if (code[0] === 'f') return Boolean(await db.get('SELECT id FROM friendship_invites WHERE lower(code) = :c LIMIT 1', { ':c': code }));
  if (code[0] === 'g') return Boolean(await db.get('SELECT id FROM game_invites WHERE lower(token) = :c LIMIT 1', { ':c': code }));
  return false;
}

export async function isSuffixReserved(suffix) {
  const s = String(suffix).toLowerCase();
  return await db.$count(adCampaigns, inArray(adCampaigns.code, [`r${s}`, `c${s}`, `a${s}`])) > 0;
}

// Counts a /start that came through a campaign. Returns true when the parameter
// belongs to a campaign, so it is not read as a member's link as well.
export async function recordAdStart(user, payload) {
  const code = normalizeAdCode(payload);
  if (!code) return false;
  try {
    const campaign = await findCampaign(code);
    if (!campaign) return false;
    if (!campaign.active) return true;
    const now = nowDate();
    await db.insert(adClicks).values({ campaignId: campaign.id, userId: user.id, createdAt: now, lastAt: now }).onConflictDoUpdate({
      target: [adClicks.campaignId, adClicks.userId], set: { opens: sql`${adClicks.opens} + 1`, lastAt: now },
    }).run();
    // The first campaign that brings a person who is not a member yet gets the credit.
    if (!user.registrationCompletedAt && !user.adCampaignId) {
      const [saved] = await db.update(users).set({ adCampaignId: campaign.id })
        .where(and(eq(users.id, user.id), sql`${users.adCampaignId} IS NULL`, sql`${users.registrationCompletedAt} IS NULL`))
        .returning({ id: users.id });
      if (saved) user.adCampaignId = campaign.id;
    }
    return true;
  } catch (error) {
    // Statistics must never keep somebody out of the bot.
    console.error('Ad link was not counted:', error?.message);
    return false;
  }
}

// Extra coins promised by the campaign; paid once, when sign-up is complete.
export async function awardAdGift(user) {
  if (!user.adCampaignId) return 0;
  const campaign = await db.select().from(adCampaigns).where(eq(adCampaigns.id, user.adCampaignId)).get();
  const coins = Number(campaign?.giftCoins ?? 0);
  if (coins <= 0) return 0;
  const credit = await creditCoins(user.id, coins, 'ad_gift', { reference: `adgift:${user.id}`, note: campaign.code });
  return credit.ok && !credit.duplicate ? coins : 0;
}

// Numbers per campaign; `id` limits them to one.
export async function campaignStats(id = null) {
  const params = { ':id': id };
  const [clicks, people, purchases, spending] = await Promise.all([
    db.all('SELECT campaign_id AS id, COUNT(*) AS people, SUM(opens) AS opens FROM ad_clicks WHERE :id IS NULL OR campaign_id = :id GROUP BY campaign_id', params),
    db.all(`SELECT ad_campaign_id AS id, COUNT(*) AS newUsers,
        SUM(registration_completed_at IS NOT NULL) AS registered,
        SUM(registration_completed_at IS NOT NULL AND total_chats > 0) AS chatted,
        SUM(registration_completed_at IS NOT NULL AND last_seen_at >= unixepoch() - 604800) AS active7,
        SUM(registration_completed_at IS NOT NULL AND gender = 'male') AS male,
        SUM(registration_completed_at IS NOT NULL AND gender = 'female') AS female,
        SUM(bot_blocked) AS blocked
      FROM users WHERE ad_campaign_id IS NOT NULL AND (:id IS NULL OR ad_campaign_id = :id) GROUP BY ad_campaign_id`, params),
    db.all(`SELECT u.ad_campaign_id AS id, COUNT(DISTINCT p.user_id) AS buyers, SUM(p.amount) AS stars
      FROM payments p JOIN users u ON u.id = p.user_id
      WHERE p.status = 'succeeded' AND u.ad_campaign_id IS NOT NULL AND (:id IS NULL OR u.ad_campaign_id = :id) GROUP BY u.ad_campaign_id`, params),
    db.all('SELECT campaign_id AS id, SUM(amount_toman) AS spent FROM ad_spend WHERE voided_at IS NULL AND (:id IS NULL OR campaign_id = :id) GROUP BY campaign_id', params),
  ]);
  const byId = new Map();
  for (const row of [...clicks, ...people, ...purchases, ...spending]) byId.set(row.id, { ...byId.get(row.id), ...row });
  return (campaignId) => {
    const row = byId.get(campaignId) ?? {};
    return Object.fromEntries(['people', 'opens', 'newUsers', 'registered', 'chatted', 'active7', 'male', 'female', 'blocked', 'buyers', 'stars', 'spent']
      .map((key) => [key, Number(row[key] ?? 0)]));
  };
}

// New people and completed sign-ups per Tehran day.
export async function campaignDaily(id, days = 30) {
  const today = Math.floor((Date.now() / 1000 + TEHRAN_OFFSET) / 86400);
  const params = { ':id': id, ':since': (today - days + 1) * 86400 - TEHRAN_OFFSET };
  const [starts, registrations] = await Promise.all([
    db.all(`SELECT (created_at + ${TEHRAN_OFFSET}) / 86400 AS day, COUNT(*) AS n FROM ad_clicks WHERE campaign_id = :id AND created_at >= :since GROUP BY 1`, params),
    db.all(`SELECT (registration_completed_at + ${TEHRAN_OFFSET}) / 86400 AS day, COUNT(*) AS n FROM users WHERE ad_campaign_id = :id AND registration_completed_at >= :since GROUP BY 1`, params),
  ]);
  const at = (rows, day) => Number(rows.find((r) => Number(r.day) === day)?.n ?? 0);
  return Array.from({ length: days }, (_, i) => today - days + 1 + i).map((day) => ({
    day: new Date(day * 86400000).toISOString().slice(0, 10), starts: at(starts, day), registered: at(registrations, day),
  }));
}
