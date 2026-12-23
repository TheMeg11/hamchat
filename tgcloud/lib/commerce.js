// Store, digital goods, VIP30, message pass, themes, visual gifts, emoji sets & promos.
// Telegram-only (Stars XTR for real-money emoji sets & coin packs; wallet coins for catalog items).
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import {
  users,
  memberProfiles,
  memberGrants,
  shopQuotes,
  promoCodes,
  promoUses,
  coinTransactions,
  giftEvents,
  referrals,
} from '../schema.js';
import { getSetting } from './config.js';
import { debitCoins, creditCoins, createStarOrder } from './economy.js';
import { grantPeriod, isPeriod } from './entitlements.js';
import { isSuperadminUser } from './feePolicy.js';
import { areFriends } from './friends.js';
import { notifyChange } from './notices.js';
import { addSeconds, escapeHtml, newToken, nowDate } from './text.js';
import { sendText } from './outbox.js';
import { tr } from './i18n.js';
import { btn, inline } from './keyboards.js';
import { THEMES } from './themes.js';
import { normalizePromoCode } from './validators.js';

const PERIOD_DAYS = { vip30: 30, msg_pass7: 7 };

export const VISUAL_GIFTS = {
  rose: { emoji: '🌹', fa: 'گل', en: 'Rose', ru: 'Роза' },
  heart: { emoji: '❤️', fa: 'قلب', en: 'Heart', ru: 'Сердечко' },
  candy: { emoji: '🍬', fa: 'شیرینی', en: 'Candy', ru: 'Конфета' },
  coffee: { emoji: '☕', fa: 'قهوه', en: 'Coffee', ru: 'Кофе' },
  book: { emoji: '📚', fa: 'کتاب', en: 'Book', ru: 'Книга' },
  cake: { emoji: '🍰', fa: 'کیک', en: 'Cake', ru: 'Торт' },
  balloon: { emoji: '🎈', fa: 'بادکنک', en: 'Balloon', ru: 'Воздушный шар' },
  bouquet: { emoji: '💐', fa: 'دسته‌گل', en: 'Bouquet', ru: 'Букет' },
  teddy: { emoji: '🧸', fa: 'عروسک خرسی', en: 'Teddy bear', ru: 'Мишка' },
};

export const GIFT_ORDER = ['rose', 'heart', 'candy', 'coffee', 'book', 'cake', 'balloon', 'bouquet', 'teddy'];

export const EMOJI_SETS = {
  leaves: { emoji: '🌿', fa: 'برگ‌ها', en: 'Leaves', ru: 'Листья' },
  candy: { emoji: '🍬', fa: 'شیرینی', en: 'Candy', ru: 'Конфеты' },
  teddy: { emoji: '🧸', fa: 'عروسک خرسی', en: 'Teddy bear', ru: 'Мишка' },
};

function themeName(key) {
  const { emoji, fa, en, ru } = THEMES[key];
  return { fa: `${emoji} قالب ${fa}`, en: `${emoji} ${en} theme`, ru: `${emoji} Тема «${ru}»` };
}

export const SHOP_PRODUCTS = {
  vip30: { fa: '⭐ اشتراک VIP (۳۰ روز)', en: '⭐ VIP, 30 days', ru: '⭐ VIP, 30 дней', defaultPrice: 120 },
  msg_pass7: { fa: '💬 پیام بی‌نهایت (۷ روز)', en: '💬 Unlimited messages, 7 days', ru: '💬 Безлимит сообщений, 7 дней', defaultPrice: 80 },
  theme_ocean: { ...themeName('ocean'), defaultPrice: 15 },
  theme_garden: { ...themeName('garden'), defaultPrice: 15 },
  theme_blossom: { ...themeName('blossom'), defaultPrice: 20 },
  theme_fire: { ...themeName('fire'), defaultPrice: 30 },
  theme_galaxy: { ...themeName('galaxy'), defaultPrice: 40 },
};

export async function getProductPrice(sku) {
  const mono = await getSetting('monetization');
  if (sku in VISUAL_GIFTS) return Number(mono?.[sku] ?? 5);
  if (sku in SHOP_PRODUCTS) return Number(mono?.[sku] ?? SHOP_PRODUCTS[sku].defaultPrice);
  return null;
}

// ---- discount codes ----
const discountedPrice = (price, promo) => (
  Math.min(price, Math.max(1, Math.ceil((price * (100 - Math.max(1, Math.min(90, promo.value)))) / 100)))
);

// Without `sku` the code itself is checked, not whether it fits a product.
export async function checkPromo(raw, userId, sku = null) {
  const code = normalizePromoCode(raw);
  const promo = code ? await db.select().from(promoCodes).where(eq(promoCodes.code, code)).get() : null;
  if (!promo || !promo.active || promo.kind !== 'discount_pct') return { ok: false, reason: 'PROMO_INVALID' };
  if (promo.expiresAt && promo.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'PROMO_EXPIRED' };
  if (promo.usedCount >= promo.maxUses) return { ok: false, reason: 'PROMO_FULL' };
  if (sku && promo.skuFilter && promo.skuFilter !== sku) return { ok: false, reason: 'PROMO_OTHER_ITEM', promo };
  const used = await db.select({ id: promoUses.id }).from(promoUses)
    .where(and(eq(promoUses.code, code), eq(promoUses.userId, Number(userId)))).get();
  return used ? { ok: false, reason: 'PROMO_USED' } : { ok: true, promo };
}

// Takes one use of the code before the coins are charged. The unique index and
// the conditional counter keep the limits exact when several people buy at once.
async function claimPromo(quote) {
  if (!quote.promoCode) return null;
  const [mine] = await db.insert(promoUses).values({ code: quote.promoCode, userId: quote.payerId, quoteId: quote.id })
    .onConflictDoNothing().returning();
  if (!mine) return 'PROMO_USED';
  const [counted] = await db.update(promoCodes).set({ usedCount: sql`${promoCodes.usedCount} + 1` })
    .where(and(eq(promoCodes.code, quote.promoCode), eq(promoCodes.active, true), sql`${promoCodes.usedCount} < ${promoCodes.maxUses}`)).returning();
  if (counted) return null;
  await db.delete(promoUses).where(eq(promoUses.id, mine.id)).run();
  return 'PROMO_FULL';
}

async function releasePromo(quote) {
  if (!quote.promoCode) return;
  const removed = await db.delete(promoUses).where(eq(promoUses.quoteId, quote.id)).returning();
  if (removed.length) {
    await db.update(promoCodes).set({ usedCount: sql`MAX(0, ${promoCodes.usedCount} - 1)` }).where(eq(promoCodes.code, quote.promoCode)).run();
  }
}

// VIP and the message pass can be given to a friend or to the partner of the
// running chat, never to somebody who left, was banned or is blocked.
export async function findGiftTarget(payerId, recipientId, chatId = null) {
  if (!recipientId || Number(recipientId) === Number(payerId)) return null;
  const { getActiveChat, isBlockedPair, partnerIdOf } = await import('./matching.js');
  const target = await db.select().from(users).where(eq(users.id, Number(recipientId))).get();
  if (!target || target.status !== 'active' || target.botBlocked || !target.registrationCompletedAt) return null;
  if (await isBlockedPair(payerId, target.id)) return null;
  if (!chatId) return await areFriends(payerId, target.id) ? target : null;
  const chat = await getActiveChat(payerId);
  return chat && Number(chat.id) === Number(chatId) && Number(partnerIdOf(chat, payerId)) === target.id ? target : null;
}

export async function createQuote(payerId, sku, { recipientId = null, chatId = null, promoCode = null } = {}) {
  const basePrice = await getProductPrice(sku);
  if (basePrice === null || basePrice < 0) return { ok: false, reason: 'UNKNOWN_SKU' };

  if (await ownsTheme(payerId, sku)) return { ok: false, reason: 'ALREADY_OWNED' };
  const giftTo = isPeriod(sku) && Number(recipientId ?? payerId) !== Number(payerId);
  if (giftTo && !(await findGiftTarget(payerId, recipientId, chatId))) return { ok: false, reason: 'RECIPIENT_UNAVAILABLE' };

  let finalPrice = basePrice;
  let appliedPromo = null;
  if (promoCode) {
    const check = await checkPromo(promoCode, payerId, sku);
    if (!check.ok) return check;
    finalPrice = discountedPrice(basePrice, check.promo);
    appliedPromo = check.promo.code;
  }

  const id = newToken(10);
  const [quote] = await db.insert(shopQuotes).values({
    id,
    payerId: Number(payerId),
    recipientId: Number(recipientId ?? payerId),
    chatId: chatId ? Number(chatId) : null,
    sku,
    basePrice,
    finalPrice,
    promoCode: appliedPromo,
    status: 'quoted',
    expiresAt: addSeconds(nowDate(), 15 * 60),
  }).returning();

  return { ok: true, quote };
}

export async function confirmQuote(payerUser, quoteId) {
  const quote = await db.select().from(shopQuotes).where(eq(shopQuotes.id, String(quoteId))).get();
  if (!quote || quote.payerId !== payerUser.id || quote.status !== 'quoted') {
    return { ok: false, reason: 'QUOTE_EXPIRED' };
  }
  if (quote.expiresAt && quote.expiresAt.getTime() < Date.now()) {
    await db.update(shopQuotes).set({ status: 'expired' }).where(eq(shopQuotes.id, quote.id)).run();
    return { ok: false, reason: 'QUOTE_EXPIRED' };
  }

  const claimed = await db.update(shopQuotes)
    .set({ status: 'paid' })
    .where(and(eq(shopQuotes.id, quote.id), eq(shopQuotes.status, 'quoted')))
    .returning();
  if (!claimed.length) return { ok: false, reason: 'QUOTE_EXPIRED' };

  const benefitGift = isPeriod(quote.sku) && quote.recipientId !== quote.payerId;
  const refused = await ownsTheme(quote.recipientId, quote.sku) ? 'ALREADY_OWNED'
    : benefitGift && !(await findGiftTarget(quote.payerId, quote.recipientId, quote.chatId)) ? 'RECIPIENT_UNAVAILABLE'
      : await claimPromo(quote);
  if (refused) {
    await db.update(shopQuotes).set({ status: 'expired' }).where(eq(shopQuotes.id, quote.id)).run();
    return { ok: false, reason: refused };
  }

  const ref = `shop:${quote.id}`;
  const isGift = quote.sku in VISUAL_GIFTS;
  const debit = await debitCoins(payerUser.id, quote.finalPrice, isGift ? 'gift_visual' : benefitGift ? 'gift_benefit' : 'shop_purchase', {
    reference: ref,
    note: quote.sku,
    applyFeePolicy: !isGift && !benefitGift, // gifts always charge (owner buys free coins instead)
  });
  if (!debit.ok) {
    await releasePromo(quote);
    await db.update(shopQuotes).set({ status: 'quoted' }).where(eq(shopQuotes.id, quote.id)).run();
    return { ok: false, reason: 'INSUFFICIENT_COINS', required: quote.finalPrice };
  }

  const delivery = await deliverQuote(quote, debit.charged);
  if (!delivery.ok) return delivery;
  return { ok: true, quote, charged: debit.charged, balance: debit.balance };
}

// Safe to repeat: every entitlement is unique per quote.
async function deliverQuote(quote, charged) {
  const ref = `shop:${quote.id}`;
  if (quote.sku in VISUAL_GIFTS) {
    if (!(await deliverVisualGift(quote))) {
      // The coins of an undelivered gift go back, once.
      if (charged > 0) await creditCoins(quote.payerId, charged, 'shop_refund', { reference: `shop-refund:${quote.id}` });
      await releasePromo(quote);
      await db.update(giftEvents).set({ status: 'refunded' }).where(eq(giftEvents.idempotencyKey, `gift:visual:${quote.id}`)).run();
      await db.update(shopQuotes).set({ status: 'refunded' }).where(eq(shopQuotes.id, quote.id)).run();
      return { ok: false, reason: 'RECIPIENT_UNAVAILABLE', refunded: true };
    }
  } else if (isPeriod(quote.sku)) {
    const { until } = await grantPeriod(quote.recipientId, quote.sku, PERIOD_DAYS[quote.sku], ref);
    if (quote.recipientId !== quote.payerId) await announceBenefitGift(quote, until);
  } else {
    const [granted] = await db.insert(memberGrants).values({ userId: quote.recipientId, sku: quote.sku, purchaseId: ref, expiresAt: null }).onConflictDoNothing().returning();
    // Only with a new grant: a repeat must not undo a theme chosen since then.
    if (granted && quote.sku.startsWith('theme_')) {
      await db.insert(memberProfiles).values({ userId: quote.recipientId }).onConflictDoNothing({ target: memberProfiles.userId }).run();
      await db.update(memberProfiles).set({ theme: quote.sku.slice(6), updatedAt: nowDate() }).where(eq(memberProfiles.userId, quote.recipientId)).run();
    }
  }
  await db.update(shopQuotes).set({ deliveredAt: nowDate() }).where(eq(shopQuotes.id, quote.id)).run();
  return { ok: true };
}

// False when the partner cannot get it, or when an earlier attempt was cut off
// and nobody knows whether it arrived: the coins go back then.
async function deliverVisualGift(quote) {
  const idempotencyKey = `gift:visual:${quote.id}`;
  const [event] = await db.insert(giftEvents).values({
    senderId: quote.payerId, recipientId: quote.recipientId, chatId: quote.chatId, kind: 'visual', sku: quote.sku,
    coins: quote.finalPrice, paidAmount: quote.finalPrice, status: 'pending', idempotencyKey,
  }).onConflictDoNothing({ target: giftEvents.idempotencyKey }).returning();
  if (!event) {
    return (await db.select().from(giftEvents).where(eq(giftEvents.idempotencyKey, idempotencyKey)).get())?.status === 'delivered';
  }
  const recipient = await db.select().from(users).where(eq(users.id, quote.recipientId)).get();
  if (!recipient || recipient.botBlocked) return false;
  const item = VISUAL_GIFTS[quote.sku];
  const delivered = await sendText(recipient.tgId, tr(recipient.language, 'gift_got', { emoji: item.emoji, name: item[recipient.language] ?? item.fa }),
    { queueOnThrottle: false, effect: 'heart' }).catch((error) => { console.warn('gift failed:', error?.message); return null; });
  if (!delivered || delivered.blocked) return false;
  await db.update(giftEvents).set({ status: 'delivered' }).where(eq(giftEvents.idempotencyKey, idempotencyKey)).run();
  return true;
}

// The gift counts as given when the days are there; the message about it may
// come later. A partner in a chat stays anonymous.
async function announceBenefitGift(quote, until) {
  await db.insert(giftEvents).values({
    senderId: quote.payerId, recipientId: quote.recipientId, chatId: quote.chatId, kind: 'benefit', sku: quote.sku,
    coins: quote.finalPrice, paidAmount: quote.finalPrice, status: 'delivered', idempotencyKey: `gift:benefit:${quote.id}`,
  }).onConflictDoNothing({ target: giftEvents.idempotencyKey }).run();
  const [payer, recipient] = await Promise.all([quote.payerId, quote.recipientId]
    .map((id) => db.select().from(users).where(eq(users.id, id)).get()));
  if (!recipient) return;
  const lang = recipient.language;
  await notifyChange(recipient, 'gift_got', quote.id, {
    from: quote.chatId || !payer ? tr(lang, 'your_partner') : escapeHtml(payer.displayName),
    item: SHOP_PRODUCTS[quote.sku][lang] ?? SHOP_PRODUCTS[quote.sku].fa, until,
  });
}

// Paid more than two minutes ago and never finished: the worker is gone. Either
// the coins were taken and the purchase is completed, or they were not and it is
// closed without a trace.
export async function finishQuotes(limit = 20) {
  const nowSec = Math.floor(Date.now() / 1000);
  const open = await db.select().from(shopQuotes).where(and(
    eq(shopQuotes.status, 'paid'), sql`${shopQuotes.deliveredAt} IS NULL`, sql`${shopQuotes.createdAt} < ${nowSec - 17 * 60}`,
  )).limit(limit).all();
  for (const quote of open) {
    const paid = await db.select().from(coinTransactions).where(eq(coinTransactions.reference, `shop:${quote.id}`)).get();
    const granted = await db.select().from(memberGrants).where(eq(memberGrants.purchaseId, `shop:${quote.id}`)).get();
    // A purchase of an owner costs nothing and has no ledger row, only the grant.
    if (granted && (granted.appliedAt || granted.days === null)) await db.update(shopQuotes).set({ deliveredAt: nowDate() }).where(eq(shopQuotes.id, quote.id)).run();
    else if (paid) await deliverQuote(quote, Math.abs(paid.amount));
    else {
      await releasePromo(quote);
      await db.update(shopQuotes).set({ status: 'expired' }).where(eq(shopQuotes.id, quote.id)).run();
    }
  }
  return open.length;
}

export async function getOwnedEmojiSets(userId) {
  if (await isSuperadminUser(userId)) return new Set(Object.keys(EMOJI_SETS));
  const rows = await db.select({ sku: memberGrants.sku }).from(memberGrants)
    .where(eq(memberGrants.userId, Number(userId))).all();
  const owned = new Set();
  for (const r of rows) {
    if (r.sku.startsWith('emoji_')) owned.add(r.sku.slice(6));
  }
  return owned;
}

export async function createEmojiSetOrder(payerUser, key) {
  if (!(key in EMOJI_SETS)) return { ok: false, reason: 'NOT_FOUND' };
  const owned = await getOwnedEmojiSets(payerUser.id);
  if (owned.has(key)) return { ok: false, reason: 'ALREADY_OWNED' };
  const mono = await getSetting('monetization');
  const stars = Math.max(1, Number(mono?.emojiStars ?? 1));
  const order = await createStarOrder(payerUser.id, 1, stars, { packageId: `emoji:${key}` });
  return { ok: true, order };
}

// VIP that is given, not bought. `purchaseId` makes it happen once.
export async function giveVip(userId, days, purchaseId) {
  if (days <= 0) return null;
  const { duplicate, until } = await grantPeriod(userId, 'vip30', days, purchaseId);
  return duplicate ? null : until;
}

const inviteVipId = (userId) => `invitevip:${userId}`;

// Progress towards the VIP gift for inviting; null when it is off or already given.
export async function inviteVipProgress(userId) {
  const [app, econ] = await Promise.all([getSetting('app'), getSetting('economy')]);
  const goal = Number(econ?.inviteVipCount ?? 0);
  if (goal <= 0 || app?.enableReferralSystem === false) return null;
  if (await db.select({ id: memberGrants.id }).from(memberGrants).where(eq(memberGrants.purchaseId, inviteVipId(userId))).get()) return null;
  const done = await db.$count(referrals, and(eq(referrals.referrerId, Number(userId)), eq(referrals.rewarded, true)));
  return { goal, done, days: Number(econ?.inviteVipDays ?? 7) };
}

export async function giveInviteVip(userId) {
  const progress = await inviteVipProgress(userId);
  if (!progress || progress.done < progress.goal) return;
  const until = await giveVip(userId, progress.days, inviteVipId(userId));
  if (!until) return;
  const user = await db.select().from(users).where(eq(users.id, Number(userId))).get();
  if (!user || user.botBlocked || user.status !== 'active') return;
  await sendText(user.tgId, tr(user.language, 'invite_vip_won', { goal: progress.goal, days: progress.days }), {
    parse_mode: 'HTML', effect: 'party', reply_markup: inline([[btn(tr(user.language, 'btn_themes'), 'theme:menu')]]),
  }).catch(() => {});
}

// ---- how a member looks to others: VIP star, name emoji, theme ----
export async function getOwnedThemes(userId) {
  if (await isSuperadminUser(userId)) return new Set(Object.keys(THEMES));
  const rows = await db.select({ sku: memberGrants.sku }).from(memberGrants).where(eq(memberGrants.userId, Number(userId))).all();
  return new Set(rows.filter((row) => row.sku.startsWith('theme_')).map((row) => row.sku.slice(6)));
}

async function ownsTheme(userId, sku) {
  if (!sku.startsWith('theme_')) return false;
  return Boolean(await db.select({ id: memberGrants.id }).from(memberGrants)
    .where(and(eq(memberGrants.userId, Number(userId)), eq(memberGrants.sku, sku))).get());
}

const activeUntil = (date) => (date && date.getTime() > Date.now() ? date : null);

export async function getMemberPerks(userId) {
  const profile = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, Number(userId))).get();
  const vipUntil = activeUntil(profile?.vipUntil);
  // VIP opens every theme; when it ends, only the ones they bought stay on.
  const chosen = THEMES[profile?.theme] ? profile.theme : null;
  const theme = chosen && (vipUntil || (await getOwnedThemes(userId)).has(chosen)) ? chosen : null;
  return { vipUntil, passUntil: activeUntil(profile?.messagePassUntil), theme, nameEmoji: EMOJI_SETS[profile?.nameEmoji]?.emoji ?? '' };
}

export function decorateName(displayName, { nameEmoji = '', vipUntil = null } = {}) {
  return `${nameEmoji ? `${nameEmoji} ${displayName} ${nameEmoji}` : displayName}${vipUntil ? ' ⭐' : ''}`;
}

// null takes the theme off. False when this member may not use it.
export async function setTheme(userId, key) {
  if (key) {
    if (!THEMES[key]) return false;
    const { vipUntil } = await getMemberPerks(userId);
    if (!vipUntil && !(await getOwnedThemes(userId)).has(key)) return false;
  }
  const theme = key || 'default';
  await db.insert(memberProfiles).values({ userId: Number(userId), theme })
    .onConflictDoUpdate({ target: memberProfiles.userId, set: { theme, updatedAt: nowDate() } }).run();
  return true;
}
