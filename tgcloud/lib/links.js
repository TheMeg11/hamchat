// Personal links. Everybody has one suffix, chosen once (username or a short
// random code) and shared by both links: r<suffix> invites, c<suffix> receives
// anonymous messages. Nothing is generated before the member first needs it.
import { db } from 'sdk';
import { eq, and, inArray, sql } from 'sdk/db';
import { users } from '../schema.js';
import { isSuffixReserved } from './ads.js';
import { getBotUsername } from './config.js';
import { newLinkCode } from './text.js';

async function claimSuffix(user, mode, suffix) {
  if (await isSuffixReserved(suffix)) return null;
  try {
    const [saved] = await db.update(users).set({ linkMode: mode, referralCode: suffix, anonLinkCode: suffix })
      .where(and(eq(users.id, user.id), sql`${users.linkMode} IS NULL`)).returning();
    return saved ?? await db.select().from(users).where(eq(users.id, user.id)).get();
  } catch (error) {
    if (/unique|constraint/i.test(String(error?.message ?? error))) return null;
    throw error;
  }
}

// Permanently saves the choice. Falls back to a code when the username is
// missing, belongs to another member's link, or would open an advertising link.
export async function chooseLinkMode(user, mode) {
  if (user.linkMode) return { suffix: user.anonLinkCode, taken: false };
  const wantsName = mode === 'username' && Boolean(user.username);
  let saved = wantsName ? await claimSuffix(user, 'username', user.username.toLowerCase()) : null;
  const taken = wantsName && !saved;
  for (let i = 0; !saved && i < 5; i++) saved = await claimSuffix(user, 'code', newLinkCode());
  if (!saved) throw new Error('LINK_CODE_UNAVAILABLE');
  Object.assign(user, { linkMode: saved.linkMode, referralCode: saved.referralCode, anonLinkCode: saved.anonLinkCode });
  return { suffix: saved.anonLinkCode, taken };
}

// null means the member still has to choose; without a username there is
// nothing to choose, so a code is created right away.
export async function getLinkSuffix(user) {
  if (user.linkMode) return user.anonLinkCode;
  return user.username ? null : (await chooseLinkMode(user, 'code')).suffix;
}

export async function startLink(payload) {
  const bot = await getBotUsername();
  return bot ? `https://t.me/${bot}?start=${payload}` : payload;
}

// Opens Telegram's chat picker with the link and a ready-made message.
export function shareUrl(link, text) {
  return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
}

export async function findLinkOwner(kind, suffix) {
  const raw = String(suffix ?? '');
  if (!raw) return null;
  const column = kind === 'referral' ? users.referralCode : users.anonLinkCode;
  return await db.select().from(users).where(inArray(column, [...new Set([raw, raw.toLowerCase()])])).get() ?? null;
}
