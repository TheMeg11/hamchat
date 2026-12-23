// Atomic economy, ledger, Telegram Stars (XTR) invoice orders & free superadmin grants.
// Telegram Serverless has NO SQL BEGIN/COMMIT transactions:
// - Debits use conditional single-statement UPDATE ... WHERE coin_balance >= :amt RETURNING.
// - Ledger entries use unique `reference` keys with onConflictDoNothing for idempotency.
// - Payments enforce unique `charge_id` and positive amount CHECK constraints.
import { db } from 'sdk';
import { eq, and, asc, gte, sql } from 'sdk/db';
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
import { recordPaymentIssue, resolveDeliveryIssues } from './paymentIssues.js';
import { onPaymentCommission } from './refWallet.js';

function ledgerConflict(existing, userId, amount, txType = null) {
  return existing && (
    Number(existing.userId) !== Number(userId)
    || Number(existing.amount) !== Number(amount)
    || (txType && existing.txType !== txType)
  );
}

export async function creditCoins(userId, amount, txType, { reference = null, note = null } = {}) {
  const amt = Math.trunc(Number(amount));
  if (!Number.isSafeInteger(amt) || amt <= 0) {
    return { ok: false, reason: 'INVALID_AMOUNT', balance: null };
  }
  if (reference) {
    const existing = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    if (existing) {
      if (ledgerConflict(existing, userId, amt, txType)) return { ok: false, reason: 'IDEMPOTENCY_CONFLICT', balance: null };
      return { ok: true, duplicate: true, balance: existing.balanceAfter };
    }
  }
  const [updated] = await db.update(users)
    .set({ coinBalance: sql`${users.coinBalance} + ${amt}` })
    .where(eq(users.id, Number(userId)))
    .returning({ coinBalance: users.coinBalance });
  if (!updated) return { ok: false, reason: 'USER_NOT_FOUND', balance: null };

  let inserted;
  try {
    inserted = await db.insert(coinTransactions).values({
      userId: Number(userId),
      amount: amt,
      balanceAfter: updated.coinBalance,
      txType,
      reference,
      note,
    }).onConflictDoNothing({ target: coinTransactions.reference }).returning({ id: coinTransactions.id });
  } catch (error) {
    await db.update(users).set({ coinBalance: sql`${users.coinBalance} - ${amt}` })
      .where(and(eq(users.id, Number(userId)), gte(users.coinBalance, amt))).run().catch(() => {});
    return { ok: false, reason: 'LEDGER_WRITE_FAILED', error: error?.message, balance: null };
  }

  // Roll back balance if a concurrent invocation won the unique reference race.
  if (reference && inserted.length === 0) {
    await db.update(users)
      .set({ coinBalance: sql`${users.coinBalance} - ${amt}` })
      .where(and(eq(users.id, Number(userId)), gte(users.coinBalance, amt)))
      .run();
    const winner = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    if (!winner || ledgerConflict(winner, userId, amt, txType)) return { ok: false, reason: 'IDEMPOTENCY_CONFLICT', balance: null };
    return { ok: true, duplicate: true, balance: winner.balanceAfter };
  }

  return { ok: true, duplicate: false, balance: updated.coinBalance };
}

// Price of one message: 'chat', 'anon' or 'profile'.
export async function getMessageCost(kind = 'chat') {
  const econ = await getSetting('economy');
  const own = { anon: econ?.anonMessageCost, profile: econ?.profileMessageCost }[kind];
  return Math.max(0, Number(own ?? econ?.messageCost ?? 1));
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
      if (ledgerConflict(existing, userId, -amt, txType)) return { ok: false, reason: 'IDEMPOTENCY_CONFLICT', charged: 0, balance: null };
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

  let inserted;
  try {
    inserted = await db.insert(coinTransactions).values({
      userId: Number(userId),
      amount: -amt,
      balanceAfter: updated.coinBalance,
      txType,
      reference,
      note,
    }).onConflictDoNothing({ target: coinTransactions.reference }).returning({ id: coinTransactions.id });
  } catch (error) {
    await db.update(users).set({ coinBalance: sql`${users.coinBalance} + ${amt}` })
      .where(eq(users.id, Number(userId))).run().catch(() => {});
    return { ok: false, reason: 'LEDGER_WRITE_FAILED', error: error?.message, charged: 0, balance: null };
  }

  if (reference && inserted.length === 0) {
    await db.update(users)
      .set({ coinBalance: sql`${users.coinBalance} + ${amt}` })
      .where(eq(users.id, Number(userId)))
      .run();
    const winner = await db.select().from(coinTransactions)
      .where(eq(coinTransactions.reference, reference)).get();
    if (!winner || ledgerConflict(winner, userId, -amt, txType)) return { ok: false, reason: 'IDEMPOTENCY_CONFLICT', charged: 0, balance: null };
    return { ok: true, duplicate: true, charged: amt, balance: winner.balanceAfter };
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
  // Once Telegram has taken the Stars, a ban in the meantime must not keep the
  // purchase from being delivered; only new payments need active members.
  if (!payer || (checkExpiry && payer.status !== 'active') || Number(payer.tgId) !== Number(fromTgId)) {
    return { ok: false, reason: 'PAYER_MISMATCH' };
  }
  const recipient = await db.select().from(users).where(eq(users.id, order.recipientId)).get();
  if (!recipient || (checkExpiry && recipient.status !== 'active')) {
    return { ok: false, reason: 'RECIPIENT_INACTIVE' };
  }
  if (checkExpiry) {
    if (order.paidAt) return { ok: false, reason: 'ALREADY_PAID' };
    if (order.expiresAt && order.expiresAt.getTime() < Date.now()) return { ok: false, reason: 'EXPIRED' };
  }
  return { ok: true, order, payer, recipient };
}

function paymentMatchesOrder(payment, order) {
  return payment && order
    && String(payment.orderId ?? order.id) === String(order.id)
    && Number(payment.userId) === Number(order.payerId)
    && Number(payment.recipientId) === Number(order.recipientId)
    && Number(payment.coins) === Number(order.coins)
    && Number(payment.amount) === Number(order.amount)
    && payment.currency === 'XTR' && order.currency === 'XTR';
}

async function fulfillStarPayment(order, payment, chargeId) {
  if (!paymentMatchesOrder(payment, order)) return { ok: false, reason: 'PAYMENT_ORDER_MISMATCH', payment, order };
  if (payment.status !== 'succeeded') return { ok: true, duplicate: true, payment, order };
  if ((order.packageId ?? '').startsWith('emoji:')) {
    const key = order.packageId.slice(6);
    if (!key) return { ok: false, reason: 'INVALID_PACKAGE', payment, order };
    const [grant] = await db.insert(memberGrants).values({
      userId: order.recipientId,
      sku: `emoji_${key}`,
      purchaseId: `emoji:${chargeId}`,
    }).onConflictDoNothing({ target: memberGrants.purchaseId }).returning();
    if (!grant) {
      const existing = await db.select().from(memberGrants).where(eq(memberGrants.purchaseId, `emoji:${chargeId}`)).get();
      if (!existing || Number(existing.userId) !== Number(order.recipientId) || existing.sku !== `emoji_${key}`) {
        return { ok: false, reason: 'GRANT_CONFLICT', payment, order };
      }
    }
    const prof = await db.select().from(memberProfiles).where(eq(memberProfiles.userId, order.recipientId)).get();
    if (!prof) await db.insert(memberProfiles).values({ userId: order.recipientId, nameEmoji: key }).run();
    else if (!prof.nameEmoji) {
      await db.update(memberProfiles).set({ nameEmoji: key, updatedAt: nowDate() })
        .where(eq(memberProfiles.userId, order.recipientId)).run();
    }
  } else {
    const isGift = order.recipientId !== order.payerId;
    const credit = await creditCoins(order.recipientId, order.coins, isGift ? 'gift_coins_received' : 'star_purchase', {
      reference: `star:${chargeId}`,
      note: order.packageId ?? 'custom',
    });
    if (!credit.ok) return { ok: false, reason: credit.reason === 'IDEMPOTENCY_CONFLICT' ? 'LEDGER_CONFLICT' : 'CREDIT_FAILED', payment, order };
    if (isGift) {
      const [gift] = await db.insert(giftEvents).values({
        senderId: order.payerId,
        recipientId: order.recipientId,
        kind: 'coins', sku: 'coins', coins: order.coins, paidAmount: order.amount,
        status: 'delivered', idempotencyKey: `gift:coins:${chargeId}`,
      }).onConflictDoNothing({ target: giftEvents.idempotencyKey }).returning();
      if (!gift) {
        const existing = await db.select().from(giftEvents).where(eq(giftEvents.idempotencyKey, `gift:coins:${chargeId}`)).get();
        if (!existing || Number(existing.senderId) !== Number(order.payerId) || Number(existing.recipientId) !== Number(order.recipientId)) {
          return { ok: false, reason: 'GIFT_CONFLICT', payment, order };
        }
      }
    }
  }
  try {
    await onPaymentCommission(order, payment);
  } catch (e) {
    // The coin/grant fulfillment is already durable and idempotent. Commission
    // recovery remains a separate ledger operation and must not block it.
    console.error('referral commission failed:', chargeId, e?.message);
  }
  return { ok: true, payment, order };
}

async function recordSettledPayment(order, payment, chargeId) {
  const { recordAnalyticsEvent } = await import('./analytics.js');
  await recordAnalyticsEvent('payment_succeeded', {
    userId: order.payerId, at: nowDate(), value: payment.amount,
    dedupeKey: `payment:${chargeId}`,
  }).catch(() => {});
}

// Settles one payment message. Every outcome other than "delivered now" leaves a
// row in payment_issues, and "paid" and "delivered" are recorded separately.
export async function settleStarPayment(msg, { recovery = false } = {}) {
  const payment = msg?.successful_payment;
  const orderId = String(payment?.invoice_payload ?? '').replace(/^order:/, '').slice(0, 40) || null;
  const about = { orderId, amount: payment?.total_amount, once: orderId };
  try {
    const result = await settleOnce(msg);
    if (result.payment && result.payment.status === 'succeeded') await markDelivery(result.payment, result.ok);
    if (!result.ok) await recordPaymentIssue(result.reason, { ...about, userId: result.order?.payerId ?? null });
    else if (result.duplicate && !recovery) await recordPaymentIssue('SAME_CHARGE', { ...about, userId: result.order.payerId });
    return result;
  } catch (error) {
    await recordPaymentIssue('DELIVERY_ERROR', about);
    throw error;
  }
}

async function markDelivery(payment, delivered) {
  if (!delivered) {
    await db.update(payments).set({ deliveryStatus: 'failed' }).where(and(eq(payments.id, payment.id), eq(payments.deliveryStatus, 'pending'))).run();
    return;
  }
  const [first] = await db.update(payments).set({ deliveryStatus: 'delivered', deliveredAt: nowDate() })
    .where(and(eq(payments.id, payment.id), sql`${payments.deliveryStatus} != 'delivered'`)).returning({ id: payments.id });
  if (first && payment.orderId) await resolveDeliveryIssues(payment.orderId);
}

// Orders Telegram was paid for but whose delivery was cut off. The order itself
// holds everything the message said, so the same idempotent path runs again.
export async function finishPayments(limit = 10) {
  const before = Math.floor(Date.now() / 1000) - 120;
  const rows = await db.all(`SELECT o.id, o.amount, o.currency, o.charge_id, u.tg_id FROM invoice_orders o
    JOIN users u ON u.id = o.payer_id LEFT JOIN payments p ON p.charge_id = o.charge_id
    WHERE o.status = 'paid' AND o.charge_id IS NOT NULL AND o.paid_at < :before
      AND (p.id IS NULL OR (p.status = 'succeeded' AND p.delivery_status = 'pending')) LIMIT :limit`, { ':before': before, ':limit': limit });
  for (const row of rows) {
    await settleStarPayment({ from: { id: row.tg_id }, successful_payment: {
      invoice_payload: `order:${row.id}`, total_amount: row.amount, currency: row.currency, telegram_payment_charge_id: row.charge_id,
    } }, { recovery: true }).catch((error) => console.error('payment recovery failed:', row.id, error?.message));
  }
  return rows.length;
}

async function settleOnce(msg) {
  const sp = msg?.successful_payment;
  const fromTgId = msg?.from?.id;
  if (!sp || !fromTgId || typeof sp.invoice_payload !== 'string'
    || !Number.isInteger(sp.total_amount) || typeof sp.currency !== 'string') {
    return { ok: false, reason: 'INVALID_PAYMENT' };
  }
  const chargeId = sp.telegram_payment_charge_id;
  if (typeof chargeId !== 'string' || chargeId.length < 1 || chargeId.length > 128) {
    return { ok: false, reason: 'INVALID_CHARGE_ID' };
  }
  if (msg.chat?.id && Number(msg.chat.id) !== Number(fromTgId)) return { ok: false, reason: 'PAYER_MISMATCH' };

  const check = await validateStarOrder(sp.invoice_payload, fromTgId, sp.currency, sp.total_amount, { checkExpiry: false });
  if (!check.ok) return check;
  let order = check.order;
  let existing = await db.select().from(payments).where(eq(payments.chargeId, chargeId)).get();
  if (existing) {
    if (existing.invoicePayload !== sp.invoice_payload) return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
    if (existing.orderId && String(existing.orderId) !== String(order.id)) return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
    if (!paymentMatchesOrder(existing, order)) return { ok: false, reason: 'PAYMENT_ORDER_MISMATCH' };
    if (order.chargeId && order.chargeId !== chargeId) return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
    if (existing.status === 'refunded' || order.status === 'refunded') {
      return { ok: true, duplicate: true, payment: existing, order };
    }
    const fulfilled = await fulfillStarPayment(order, existing, chargeId);
    if (fulfilled.ok) await recordSettledPayment(order, existing, chargeId);
    return { ...fulfilled, duplicate: true };
  }

  if (order.status === 'refunded') return { ok: false, reason: 'ORDER_REFUNDED' };
  if (order.chargeId && order.chargeId !== chargeId) return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
  const priorForOrder = await db.select().from(payments).where(eq(payments.orderId, order.id)).get();
  if (priorForOrder && priorForOrder.chargeId !== chargeId) return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };

  const wasClaimed = Boolean(order.paidAt || order.chargeId);
  // Attaching the charge is conditional. If a previous invocation crashed after
  // this statement, the same charge can be reconciled without claiming a new
  // order or accepting a different charge.
  if (!order.chargeId) {
    await db.update(invoiceOrders).set({ paidAt: order.paidAt ?? nowDate(), status: 'paid', chargeId })
      .where(and(eq(invoiceOrders.id, order.id), sql`${invoiceOrders.chargeId} IS NULL`, sql`${invoiceOrders.status} != 'refunded'`)).run();
    order = await db.select().from(invoiceOrders).where(eq(invoiceOrders.id, order.id)).get();
    if (!order || order.chargeId !== chargeId || order.status === 'refunded') return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
  }

  let [inserted] = await db.insert(payments).values({
    userId: order.payerId,
    recipientId: order.recipientId,
    packageId: order.packageId,
    coins: order.coins,
    amount: order.amount,
    currency: 'XTR',
    status: 'succeeded',
    orderId: order.id,
    chargeId,
    invoicePayload: sp.invoice_payload,
  }).onConflictDoNothing({ target: payments.chargeId }).returning();
  existing = inserted ?? await db.select().from(payments).where(eq(payments.chargeId, chargeId)).get();
  if (!existing) return { ok: false, reason: 'PAYMENT_RECORD_FAILED' };
  if (existing.invoicePayload !== sp.invoice_payload || !paymentMatchesOrder(existing, order)) {
    return { ok: false, reason: 'PAYMENT_CHARGE_CONFLICT' };
  }
  const fulfilled = await fulfillStarPayment(order, existing, chargeId);
  if (fulfilled.ok) await recordSettledPayment(order, existing, chargeId);
  return { ...fulfilled, duplicate: Boolean(wasClaimed || !inserted) };
}

// Kept as a fail-closed compatibility export. Database-only refunds are no
// longer accepted; use the authorized Telegram API workflow in refunds.js.
export async function refundStarPaymentRecord() {
  return { ok: false, reason: 'USE_AUTHORIZED_REFUND_WORKFLOW' };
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
    .orderBy(asc(storePackages.sortOrder), asc(storePackages.coins))
    .all();
}

export async function customStarsPrice(coins) {
  const store = await getSetting('store');
  const coinsPerStar = Math.max(1, Number(store?.coinsPerStar ?? 20));
  return Math.max(1, Math.ceil(Number(coins) / coinsPerStar));
}
