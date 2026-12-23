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
  giftEvents,
} from '../schema.js';
import { getSetting } from './config.js';
import { debitCoins, creditCoins, createStarOrder } from './economy.js';
import { isSuperadminUser } from './feePolicy.js';
import { addSeconds, newToken, nowDate } from './text.js';
import { sendText } from './outbox.js';
import { tr } from './i18n.js';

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

export const SHOP_PRODUCTS = {
  games: { fa: '🎮 بازی‌های دوز و چالش دونفره', en: '🎮 Tic-tac-toe & co-op', ru: '🎮 Крестики-нолики + кооп', defaultPrice: 25 },
  theme_ocean: { fa: '🌊 قالب اقیانوس', en: '🌊 Ocean theme', ru: '🌊 Тема Океан', defaultPrice: 15 },
  theme_garden: { fa: '🌿 قالب باغ', en: '🌿 Garden theme', ru: '🌿 Тема Сад', defaultPrice: 15 },
  vip30: { fa: '⭐ اشتراک VIP (۳۰ روز)', en: '⭐ VIP 30 days', ru: '⭐ VIP 30 дней', defaultPrice: 120 },
  msg_pass7: { fa: '💬 پاس پیام رایگان (۷ روز)', en: '💬 Free message pass (7d)', ru: '💬 Безлимит сообщений (7д)', defaultPrice: 80 },
};

export function validateGiftPrices(cfg) {
  if (Number(cfg.rose) !== 5) throw new Error('ROSE_MUST_BE_5');
  const teddy = Number(cfg.teddy);
  if (teddy !== 50) throw new Error('TEDDY_MUST_BE_50');
  for (const sku of GIFT_ORDER) {
    if (sku !== 'teddy' && Number(cfg[sku]) >= teddy) {
      throw new Error('TEDDY_MUST_BE_MAX');
    }
  }
}

export async function getProductPrice(sku) {
  const mono = await getSetting('monetization');
  if (sku in VISUAL_GIFTS) return Number(mono?.[sku] ?? 5);
  if (sku in SHOP_PRODUCTS) return Number(mono?.[sku] ?? SHOP_PRODUCTS[sku].defaultPrice);
  return null;
}

export async function createQuote(payerId, sku, { recipientId = null, chatId = null, promoCode = null } = {}) {
  const basePrice = await getProductPrice(sku);
  if (basePrice === null || basePrice < 0) return { ok: false, reason: 'UNKNOWN_SKU' };

  let finalPrice = basePrice;
  let appliedPromo = null;

  if (promoCode) {
    const code = String(promoCode).trim().toUpperCase();
    const promo = await db.select().from(promoCodes).where(eq(promoCodes.code, code)).get();
    if (promo && promo.active && promo.usedCount < promo.maxUses) {
      const notExpired = !promo.expiresAt || promo.expiresAt.getTime() > Date.now();
      const skuOk = !promo.skuFilter || promo.skuFilter === sku;
      const alreadyUsed = await db.select({ id: promoUses.id }).from(promoUses)
        .where(and(eq(promoUses.code, code), eq(promoUses.userId, Number(payerId)))).get();
      if (notExpired && skuOk && !alreadyUsed && promo.kind === 'discount_pct') {
        const pct = Math.max(1, Math.min(90, promo.value));
        finalPrice = Math.max(1, Math.ceil((basePrice * (100 - pct)) / 100));
        appliedPromo = code;
      }
    }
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
    return { ok: false, reason: 'INVALID_QUOTE' };
  }
  if (quote.expiresAt && quote.expiresAt.getTime() < Date.now()) {
    await db.update(shopQuotes).set({ status: 'expired' }).where(eq(shopQuotes.id, quote.id)).run();
    return { ok: false, reason: 'EXPIRED' };
  }

  const claimed = await db.update(shopQuotes)
    .set({ status: 'paid' })
    .where(and(eq(shopQuotes.id, quote.id), eq(shopQuotes.status, 'quoted')))
    .returning();
  if (!claimed.length) return { ok: false, reason: 'ALREADY_PROCESSED' };

  const ref = `shop:${quote.id}`;
  const isGift = quote.sku in VISUAL_GIFTS;
  const debit = await debitCoins(payerUser.id, quote.finalPrice, isGift ? 'gift_visual' : 'shop_purchase', {
    reference: ref,
    note: quote.sku,
    applyFeePolicy: !isGift, // visual gifts always charge (owner buys free coins instead)
  });
  if (!debit.ok) {
    await db.update(shopQuotes).set({ status: 'quoted' }).where(eq(shopQuotes.id, quote.id)).run();
    return { ok: false, reason: 'INSUFFICIENT_COINS', required: quote.finalPrice };
  }

  if (quote.promoCode) {
    await db.insert(promoUses)
      .values({ code: quote.promoCode, userId: payerUser.id, quoteId: quote.id })
      .onConflictDoNothing()
      .run();
    await db.update(promoCodes)
      .set({ usedCount: sql`${promoCodes.usedCount} + 1` })
      .where(eq(promoCodes.code, quote.promoCode))
      .run();
  }

  // Fulfill entitlement
  if (isGift) {
    const recipient = await db.select().from(users).where(eq(users.id, quote.recipientId)).get();
    const g = VISUAL_GIFTS[quote.sku];
    await db.insert(giftEvents).values({
      senderId: payerUser.id,
      recipientId: quote.recipientId,
      chatId: quote.chatId,
      kind: 'visual',
      sku: quote.sku,
      coins: quote.finalPrice,
      paidAmount: quote.finalPrice,
      status: 'pending',
      idempotencyKey: `gift:visual:${quote.id}`,
    }).onConflictDoNothing().run();

    let delivered = null;
    if (recipient && !recipient.botBlocked) {
      const label = recipient.language === 'en' ? g.en : recipient.language === 'ru' ? g.ru : g.fa;
      delivered = await sendText(recipient.tgId, tr(recipient.language, 'gift_got', { emoji: g.emoji, name: label }), { queueOnThrottle: false });
    }
    if (delivered && !delivered.blocked) {
      await db.update(giftEvents)
        .set({ status: 'delivered' })
        .where(eq(giftEvents.idempotencyKey, `gift:visual:${quote.id}`))
        .run();
    } else {
      // Auto-refund failed gift delivery exactly once
      await creditCoins(payerUser.id, debit.charged, 'shop_refund', { reference: `shop-refund:${quote.id}` });
      await db.update(giftEvents)
        .set({ status: 'refunded' })
        .where(eq(giftEvents.idempotencyKey, `gift:visual:${quote.id}`))
        .run();
      await db.update(shopQuotes).set({ status: 'refunded' }).where(eq(shopQuotes.id, quote.id)).run();
      return { ok: false, reason: 'RECIPIENT_UNAVAILABLE', refunded: true };
    }
  } else if (quote.sku === 'vip30' || quote.sku === 'msg_pass7') {
    const days = quote.sku === 'vip30' ? 30 : 7;
    const prof = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, quote.recipientId)).get();
    const field = quote.sku === 'vip30' ? 'vipUntil' : 'messagePassUntil';
    const currentUntil = prof?.[field] && prof[field].getTime() > Date.now() ? prof[field] : nowDate();
    const nextUntil = addSeconds(currentUntil, days * 86400);
    if (!prof) {
      await db.insert(memberProfiles).values({ userId: quote.recipientId, [field]: nextUntil }).run();
    } else {
      await db.update(memberProfiles).set({ [field]: nextUntil, updatedAt: nowDate() })
        .where(eq(memberProfiles.userId, quote.recipientId)).run();
    }
    await db.insert(memberGrants).values({
      userId: quote.recipientId,
      sku: quote.sku,
      purchaseId: ref,
      expiresAt: nextUntil,
    }).onConflictDoNothing().run();
  } else {
    await db.insert(memberGrants).values({
      userId: quote.recipientId,
      sku: quote.sku,
      purchaseId: ref,
      expiresAt: null,
    }).onConflictDoNothing().run();
    if (quote.sku.startsWith('theme_')) {
      const theme = quote.sku.slice(6);
      const prof = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, quote.recipientId)).get();
      if (!prof) {
        await db.insert(memberProfiles).values({ userId: quote.recipientId, theme }).run();
      } else {
        await db.update(memberProfiles).set({ theme, updatedAt: nowDate() })
          .where(eq(memberProfiles.userId, quote.recipientId)).run();
      }
    }
  }

  return { ok: true, quote, charged: debit.charged, balance: debit.balance };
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

export async function wrapDisplayName(userId, displayName) {
  const prof = await db.select({ nameEmoji: memberProfiles.nameEmoji }).from(memberProfiles)
    .where(eq(memberProfiles.userId, Number(userId))).get();
  const key = prof?.nameEmoji ?? '';
  if (key && EMOJI_SETS[key]) {
    const e = EMOJI_SETS[key].emoji;
    return `${e} ${displayName} ${e}`;
  }
  return displayName;
}

export async function getGiftSummary(userId) {
  const rows = await db.select({
    sku: giftEvents.sku,
    kind: giftEvents.kind,
    coins: giftEvents.coins,
  }).from(giftEvents)
    .where(and(eq(giftEvents.recipientId, Number(userId)), eq(giftEvents.status, 'delivered')))
    .all();
  const counts = {};
  let totalCoins = 0;
  for (const r of rows) {
    if (r.kind === 'visual') counts[r.sku] = (counts[r.sku] ?? 0) + 1;
    if (r.kind === 'coins') totalCoins += Number(r.coins ?? 0);
  }
  return { counts, totalCoins, totalVisual: Object.values(counts).reduce((a, b) => a + b, 0) };
}
