// Atomic economy, ledger, Telegram Stars (XTR) invoice orders & free superadmin grants.
// Telegram Serverless has NO SQL BEGIN/COMMIT transactions:
// - Debits use conditional single-statement UPDATE ... WHERE coin_balance >= :amt RETURNING.
// - Ledger entries use unique `reference` keys with onConflictDoNothing for idempotency.
// - Payments enforce unique `charge_id` and positive amount CHECK constraints.
import { db } from 'sdk';
import { eq, and, gte, sql } from 'sdk/db';
import {
  users,
  coinTransactions,
  invoiceOrders,
  payments,
  giftEvents,
  memberGrants,
  memberProfiles,
  storePackages,
} from '../schema.js';
import { feeAmount, isSuperadminUser } from './feePolicy.js';
import { getSetting } from './config.js';
import { addSeconds, newToken, nowDate } from './text.js';
import { onPaymentCommission, onPaymentRefundCommission } from './refWallet.js';

export async function creditCoins(userId, amount, txType, { reference = null, note = null } = {}) {
  const amt = Math.trunc(Number(amount));
  if (!Number.isSafeInteger(amt) || amt <= 0) {
    return { ok: false, reason: 'INVALID_AMOUNT', balance: null };
  }
  if (reference) {
    const existing = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    if (existing) {
      return { ok: true, duplicate: true, balance: existing.balanceAfter };
    }
  }
  const [updated] = await db.update(users)
    .set({ coinBalance: sql`${users.coinBalance} + ${amt}` })
    .where(eq(users.id, Number(userId)))
    .returning({ coinBalance: users.coinBalance });
  if (!updated) return { ok: false, reason: 'USER_NOT_FOUND', balance: null };

  const inserted = await db.insert(coinTransactions).values({
    userId: Number(userId),
    amount: amt,
    balanceAfter: updated.coinBalance,
    txType,
    reference,
    note,
  }).onConflictDoNothing({ target: coinTransactions.reference }).returning({ id: coinTransactions.id });

  // Roll back balance if a concurrent invocation won the unique reference race
  if (reference && inserted.length === 0) {
    await db.update(users)
      .set({ coinBalance: sql`${users.coinBalance} - ${amt}` })
      .where(and(eq(users.id, Number(userId)), gte(users.coinBalance, amt)))
      .run();
    const winner = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    return { ok: true, duplicate: true, balance: winner?.balanceAfter ?? updated.coinBalance };
  }

  return { ok: true, duplicate: false, balance: updated.coinBalance };
}

export async function debitCoins(userId, amount, txType, { reference = null, note = null, applyFeePolicy = true } = {}) {
  const rawAmt = Math.trunc(Number(amount));
  if (!Number.isSafeInteger(rawAmt) || rawAmt < 0) {
    return { ok: false, reason: 'INVALID_AMOUNT', charged: 0, balance: null };
  }
  const amt = applyFeePolicy ? await feeAmount(userId, rawAmt, txType) : rawAmt;
  if (amt === 0) {
    const u = await db.select({ coinBalance: users.coinBalance }).from(users)
      .where(eq(users.id, Number(userId))).get();
    return { ok: true, charged: 0, balance: u?.coinBalance ?? 0, waived: rawAmt > 0 };
  }
  if (reference) {
    const existing = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    if (existing) {
      return { ok: true, duplicate: true, charged: amt, balance: existing.balanceAfter };
    }
  }
  // Atomic single-statement conditional debit
  const [updated] = await db.update(users)
    .set({ coinBalance: sql`${users.coinBalance} - ${amt}` })
    .where(and(eq(users.id, Number(userId)), gte(users.coinBalance, amt)))
    .returning({ coinBalance: users.coinBalance });

  if (!updated) {
    const u = await db.select({ coinBalance: users.coinBalance }).from(users)
      .where(eq(users.id, Number(userId))).get();
    return { ok: false, reason: 'INSUFFICIENT_COINS', charged: 0, balance: u?.coinBalance ?? 0 };
  }

  const inserted = await db.insert(coinTransactions).values({
    userId: Number(userId),
    amount: -amt,
    balanceAfter: updated.coinBalance,
    txType,
    reference,
    note,
  }).onConflictDoNothing({ target: coinTransactions.reference }).returning({ id: coinTransactions.id });

  if (reference && inserted.length === 0) {
    await db.update(users)
      .set({ coinBalance: sql`${users.coinBalance} + ${amt}` })
      .where(eq(users.id, Number(userId)))
      .run();
    const winner = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    return { ok: true, duplicate: true, charged: amt, balance: winner?.balanceAfter ?? updated.coinBalance };
  }

  return { ok: true, duplicate: false, charged: amt, balance: updated.coinBalance };
}

export async function createStarOrder(payerId, coins, starsAmount, { recipientId = null, packageId = null } = {}) {
  const c = Math.trunc(Number(coins));
  const amt = Math.trunc(Number(starsAmount));
  if (!Number.isSafeInteger(c) || c < 1 || c > 100000 || !Number.isSafeInteger(amt) || amt < 1) {
    throw new Error('INVALID_ORDER');
  }
  const orderId = newToken(16);
  await db.insert(invoiceOrders).values({
    id: orderId,
    payerId: Number(payerId),
    recipientId: Number(recipientId ?? payerId),
    packageId,
    coins: c,
    amount: amt,
    currency: 'XTR',
    expiresAt: addSeconds(nowDate(), 30 * 60),
  }).run();
  return { orderId, payload: `order:${orderId}`, currency: 'XTR', amount: amt, coins: c };
}

export async function validateStarOrder(payload, fromTgId, currency, totalAmount, { checkExpiry = true } = {}) {
  if (typeof payload !== 'string' || !payload.startsWith('order:')) {
    return { ok: false, reason: 'BAD_PAYLOAD' };
  }
  const orderId = payload.slice(6);
  const order = await db.select().from(invoiceOrders).where(eq(invoiceOrders.id, orderId)).get();
  if (!order) return { ok: false, reason: 'ORDER_NOT_FOUND' };
  if (currency !== 'XTR' || order.currency !== 'XTR') return { ok: false, reason: 'BAD_CURRENCY' };
  if (!Number.isInteger(totalAmount) || totalAmount !== order.amount) return { ok: false, reason: 'AMOUNT_MISMATCH' };

  const payer = await db.select().from(users).where(eq(users.id, order.payerId)).get();
  if (!payer || payer.status !== 'active' || Number(payer.tgId) !== Number(fromTgId)) {
    return { ok: false, reason: 'PAYER_MISMATCH' };
  }
  const recipient = await db.select().from(users).where(eq(users.id, order.recipientId)).get();
  if (!recipient || recipient.status !== 'active') {
    return { ok: false, reason: 'RECIPIENT_INACTIVE' };
  }
  if (checkExpiry) {
    if (order.paidAt) return { ok: false, reason: 'ALREADY_PAID' };
    if (order.expiresAt && order.expiresAt.getTime() < Date.now()) return { ok: false, reason: 'EXPIRED' };
    if (order.packageId === 'first_offer') {
      const prior = await db.select({ id: payments.id }).from(payments)
        .where(eq(payments.userId, order.payerId)).get();
      if (prior) return { ok: false, reason: 'FIRST_OFFER_USED' };
    }
  }
  return { ok: true, order, payer, recipient };
}

export async function settleStarPayment(msg) {
  const sp = msg?.successful_payment;
  const fromTgId = msg?.from?.id;
  if (!sp || !fromTgId) return { ok: false, reason: 'INVALID_PAYMENT' };
  const chargeId = sp.telegram_payment_charge_id;
  if (typeof chargeId !== 'string' || chargeId.length < 1 || chargeId.length > 128) {
    return { ok: false, reason: 'INVALID_CHARGE_ID' };
  }

  // Idempotency check on chargeId
  const existing = await db.select().from(payments).where(eq(payments.chargeId, chargeId)).get();
  if (existing) {
    if (existing.invoicePayload !== sp.invoice_payload) {
      return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
    }
    return { ok: true, duplicate: true, payment: existing };
  }

  const check = await validateStarOrder(sp.invoice_payload, fromTgId, sp.currency, sp.total_amount, { checkExpiry: false });
  if (!check.ok) return check;
  const { order } = check;

  // Claim order atomically (paid_at IS NULL)
  const claimed = await db.update(invoiceOrders)
    .set({ paidAt: nowDate() })
    .where(and(eq(invoiceOrders.id, order.id), sql`${invoiceOrders.paidAt} IS NULL`))
    .returning({ id: invoiceOrders.id });
  if (claimed.length === 0) {
    return { ok: true, duplicate: true, order };
  }

  const [payment] = await db.insert(payments).values({
    userId: order.payerId,
    recipientId: order.recipientId,
    packageId: order.packageId,
    coins: order.coins,
    amount: order.amount,
    currency: 'XTR',
    status: 'succeeded',
    chargeId,
    invoicePayload: sp.invoice_payload,
  }).onConflictDoNothing({ target: payments.chargeId }).returning();

  if (!payment) {
    return { ok: true, duplicate: true, order };
  }

  // Emoji-set orders grant permanent ownership instead of coins
  if ((order.packageId ?? '').startsWith('emoji:')) {
    const key = order.packageId.slice(6);
    await db.insert(memberGrants).values({
      userId: order.recipientId,
      sku: `emoji_${key}`,
      purchaseId: `emoji:${chargeId}`,
    }).onConflictDoNothing({ target: memberGrants.purchaseId }).run();

    const prof = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, order.recipientId)).get();
    if (!prof) {
      await db.insert(memberProfiles).values({ userId: order.recipientId, nameEmoji: key }).run();
    } else if (!prof.nameEmoji) {
      await db.update(memberProfiles)
        .set({ nameEmoji: key, updatedAt: nowDate() })
        .where(eq(memberProfiles.userId, order.recipientId))
        .run();
    }
  } else {
    // Credit coins (own purchase or gift)
    const isGift = order.recipientId !== order.payerId;
    await creditCoins(order.recipientId, order.coins, isGift ? 'gift_coins_received' : 'star_purchase', {
      reference: `star:${chargeId}`,
      note: order.packageId ?? 'custom',
    });
    if (isGift) {
      await db.insert(giftEvents).values({
        senderId: order.payerId,
        recipientId: order.recipientId,
        kind: 'coins',
        sku: 'coins',
        coins: order.coins,
        paidAmount: order.amount,
        status: 'delivered',
        idempotencyKey: `gift:coins:${chargeId}`,
      }).onConflictDoNothing({ target: giftEvents.idempotencyKey }).run();
    }
  }

  // Lifetime referral commission (isolated — never blocks crediting buyer)
  try {
    await onPaymentCommission(order, payment);
  } catch (e) {
    console.error('referral commission failed:', chargeId, e?.message);
  }

  return { ok: true, duplicate: false, payment, order };
}

export async function refundStarPaymentRecord(paymentId) {
  const payment = await db.select().from(payments).where(eq(payments.id, Number(paymentId))).get();
  if (!payment || payment.status !== 'succeeded') {
    return { ok: false, reason: 'NOT_REFUNDABLE' };
  }
  const updated = await db.update(payments)
    .set({ status: 'refunded', refundedAt: nowDate() })
    .where(and(eq(payments.id, payment.id), eq(payments.status, 'succeeded')))
    .returning();
  if (!updated.length) return { ok: false, reason: 'ALREADY_REFUNDED' };

  try {
    await onPaymentRefundCommission(payment);
  } catch (e) {
    console.error('commission reversal failed:', payment.id, e?.message);
  }
  return { ok: true, payment: updated[0] };
}

// v2.22: Superadmin-only free coin grant (for self or gifting).
// NEVER creates InvoiceOrder or Payment (zero-amount payments would corrupt revenue).
// Fails closed if caller is not a configured active owner.
export async function grantFreeCoins(buyerUserId, coins, { recipientUserId = null, chatId = null, reason = 'package' } = {}) {
  if (!(await isSuperadminUser(buyerUserId))) {
    return null;
  }
  const c = Math.trunc(Number(coins));
  if (!Number.isSafeInteger(c) || c < 1 || c > 100000) {
    return null;
  }
  const targetId = Number(recipientUserId ?? buyerUserId);
  const ref = `free:${newToken(12)}`;
  const isGift = targetId !== Number(buyerUserId);
  const credit = await creditCoins(targetId, c, isGift ? 'superadmin_free_gift' : 'superadmin_free_coins', {
    reference: ref,
    note: reason,
  });
  if (!credit.ok) return null;

  if (isGift) {
    await db.insert(giftEvents).values({
      senderId: Number(buyerUserId),
      recipientId: targetId,
      chatId: chatId ? Number(chatId) : null,
      kind: 'coins',
      sku: 'coins',
      coins: c,
      paidAmount: 0,
      status: 'delivered',
      idempotencyKey: `gift:${ref}`,
    }).onConflictDoNothing({ target: giftEvents.idempotencyKey }).run();
  }
  return { coins: c, recipientId: targetId, balance: credit.balance, reference: ref, isGift };
}

export async function listActivePackages() {
  return await db.select().from(storePackages)
    .where(eq(storePackages.active, true))
    .all();
}

export async function customStarsPrice(coins) {
  const store = await getSetting('store');
  const coinsPerStar = Math.max(1, Number(store?.coinsPerStar ?? 20));
  return Math.max(1, Math.ceil(Number(coins) / coinsPerStar));
}
