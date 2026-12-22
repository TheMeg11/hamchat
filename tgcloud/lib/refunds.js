// Authorized Telegram Stars refund workflow. A database status is never
// presented as an issued refund: only refundStarPayment can complete it.
import { api, db } from 'sdk';
import { eq, and, or, sql, desc } from 'sdk/db';
import { invoiceOrders, paymentAdjustments, payments, refunds, users } from '../schema.js';
import { getAdminRole, hasPermission, logAudit } from './adminCore.js';
import { debitCoins } from './economy.js';
import { onPaymentRefundCommission } from './refWallet.js';
import { recordAnalyticsEvent } from './analytics.js';
import { addSeconds, nowDate, newToken } from './text.js';

const REFUND_LEASE_SEC = 60;

async function authorize(adminTgId) {
  const role = await getAdminRole(adminTgId);
  if (!role || !(await hasPermission(adminTgId, 'payments.refund'))) return null;
  return { tgId: Number(adminTgId), role };
}

async function paymentContext(paymentId) {
  const payment = await db.select().from(payments).where(eq(payments.id, Number(paymentId))).get();
  if (!payment) return { ok: false, reason: 'PAYMENT_NOT_FOUND' };
  const payer = await db.select().from(users).where(eq(users.id, payment.userId)).get();
  const order = payment.orderId
    ? await db.select().from(invoiceOrders).where(eq(invoiceOrders.id, payment.orderId)).get()
    : null;
  if (!payer || !payment.chargeId || payment.currency !== 'XTR'
    || !Number.isSafeInteger(payment.amount) || payment.amount < 1
    || !Number.isSafeInteger(payment.coins) || payment.coins < 1
    || (payment.orderId && !order)) {
    return { ok: false, reason: 'PAYMENT_NOT_VERIFIABLE' };
  }
  if (order && (Number(order.payerId) !== Number(payment.userId) || Number(order.recipientId) !== Number(payment.recipientId)
    || Number(order.amount) !== Number(payment.amount) || Number(order.coins) !== Number(payment.coins)
    || order.currency !== payment.currency || (order.chargeId && order.chargeId !== payment.chargeId))) {
    return { ok: false, reason: 'PAYMENT_NOT_VERIFIABLE' };
  }
  return { ok: true, payment, payer, order };
}

export async function verifyRefund({ paymentId, adminTgId }) {
  const admin = await authorize(adminTgId);
  if (!admin) return { ok: false, reason: 'FORBIDDEN' };
  const context = await paymentContext(paymentId);
  if (!context.ok) return context;
  const { payment } = context;
  const existing = await db.select().from(refunds).where(eq(refunds.paymentId, payment.id)).get();
  if (existing?.status === 'completed') return { ok: false, reason: 'ALREADY_REFUNDED', refund: existing };
  if (existing?.ambiguous || existing?.status === 'ambiguous') return { ok: false, reason: 'AMBIGUOUS_REFUND', refund: existing };
  if (context.order?.status === 'refunded') return { ok: false, reason: 'ORDER_REFUNDED', payment, refund: existing ?? null };
  if (payment.status !== 'succeeded') return { ok: false, reason: 'NOT_REFUNDABLE', payment, refund: existing ?? null };
  return { ok: true, eligible: true, dryRun: true, admin, ...context, existingRefund: existing ?? null };
}

async function adjustPaidCoins(context, chargeId) {
  const { payment, order } = context;
  const reference = `starrefund:${chargeId}`;
  if (!order) {
    const [review] = await db.insert(paymentAdjustments).values({
      paymentId: payment.id,
      kind: 'paid_coins_reversal',
      amount: payment.coins,
      status: 'manual_review',
      reference,
      note: 'Order is unavailable; paid coin reversal requires administrator reconciliation',
    }).onConflictDoNothing({ target: paymentAdjustments.reference }).returning();
    return { status: 'manual_review', adjustment: review ?? null, reason: 'ORDER_NOT_VERIFIABLE' };
  }
  if (String(order.packageId ?? '').startsWith('emoji:')) return { status: 'completed' };
  const existing = await db.select().from(paymentAdjustments).where(eq(paymentAdjustments.reference, reference)).get();
  if (existing) return { status: existing.status, adjustment: existing };
  const debit = await debitCoins(order.recipientId, payment.coins, 'star_refund_reversal', {
    reference,
    applyFeePolicy: false,
    note: `Telegram refund ${chargeId}`,
  });
  const status = debit.ok ? 'completed' : 'manual_review';
  const [adjustment] = await db.insert(paymentAdjustments).values({
    paymentId: payment.id,
    kind: 'paid_coins_reversal',
    amount: payment.coins,
    status,
    reference,
    note: debit.ok ? 'Paid coin issuance reversed' : 'Insufficient wallet balance or ledger conflict; administrator reconciliation required',
  }).onConflictDoNothing({ target: paymentAdjustments.reference }).returning();
  if (!adjustment) {
    const winner = await db.select().from(paymentAdjustments).where(eq(paymentAdjustments.reference, reference)).get();
    return { status: winner?.status ?? 'manual_review', adjustment: winner ?? null };
  }
  return { status: adjustment.status, adjustment, debit };
}

async function completeRefund(refund, context, telegramResult) {
  const { payment, order, payer } = context;
  const completedAt = nowDate();
  const adjustment = await adjustPaidCoins(context, payment.chargeId);
  // These writes are recoverable/idempotent. If the process dies before the
  // final refund state transition, the attempted refund is left ambiguous for
  // an administrator instead of being blindly repeated.
  await db.update(payments).set({ status: 'refunded', refundedAt: completedAt })
    .where(and(eq(payments.id, payment.id), eq(payments.status, 'succeeded'))).run();
  if (order) await db.update(invoiceOrders).set({ status: 'refunded' })
    .where(and(eq(invoiceOrders.id, order.id), eq(invoiceOrders.chargeId, payment.chargeId))).run();
  let commissionStatus = 'not_applicable';
  try {
    const commission = await onPaymentRefundCommission(payment);
    if (commission?.ok === false) {
      commissionStatus = 'manual_review';
      console.error('refund commission reversal requires review:', payment.id, commission.reason);
    } else if (commission) commissionStatus = 'completed';
  } catch (error) {
    commissionStatus = 'manual_review';
    console.error('refund commission reversal failed:', payment.id, error?.message);
  }
  const [updated] = await db.update(refunds).set({
    status: 'completed', completedAt, updatedAt: completedAt, leaseUntil: null,
    lastError: null, ambiguous: false, telegramResult: telegramResult ?? { ok: true },
    coinAdjustmentStatus: adjustment.status,
    commissionAdjustmentStatus: commissionStatus,
  }).where(and(
    eq(refunds.id, refund.id), eq(refunds.status, 'processing'), eq(refunds.attemptToken, refund.attemptToken),
  )).returning();
  if (!updated) return { ok: false, reason: 'REFUND_STATE_CONFLICT' };
  await recordAnalyticsEvent('refund_completed', {
    userId: payer.id, at: completedAt, value: payment.amount,
    dedupeKey: `refunddone:${payment.chargeId}`,
  }).catch(() => {});
  return { ok: true, refund: updated, payment: { ...payment, status: 'refunded' }, adjustment };
}

async function failRefund(refund, error) {
  const ambiguous = !(error && typeof error.code === 'number' && error.code >= 400 && error.code < 500);
  const [updated] = await db.update(refunds).set({
    status: 'failed', failedAt: nowDate(), updatedAt: nowDate(), leaseUntil: null,
    lastError: String(error?.message ?? error ?? 'Telegram refund failed').slice(0, 500),
    ambiguous, apiAttempted: ambiguous,
  }).where(and(
    eq(refunds.id, refund.id), eq(refunds.status, 'processing'), eq(refunds.attemptToken, refund.attemptToken),
  )).returning();
  if (!updated) return { ok: false, reason: 'REFUND_STATE_CONFLICT' };
  await recordAnalyticsEvent('refund_failed', {
    userId: null, at: nowDate(), dedupeKey: `refundfailed:${refund.chargeId}:${refund.attempts}`,
  }).catch(() => {});
  return { ok: false, reason: 'TELEGRAM_REFUND_FAILED', refund: updated, ambiguous };
}

async function startTelegramAttempt(refund, context, admin) {
  const now = nowDate();
  const token = newToken(8);
  const nowSec = Math.floor(now.getTime() / 1000);
  const [processing] = await db.update(refunds).set({
    status: 'processing', processingAt: now, updatedAt: now,
    attempts: refund.attempts + 1, leaseUntil: addSeconds(now, REFUND_LEASE_SEC),
    attemptToken: token, apiAttempted: false, ambiguous: false, lastError: null,
  }).where(and(
    eq(refunds.id, refund.id),
    or(
      eq(refunds.status, 'approved'),
      and(eq(refunds.status, 'processing'), eq(refunds.apiAttempted, false),
        sql`(${refunds.leaseUntil} IS NULL OR ${refunds.leaseUntil} <= ${nowSec})`),
    ),
  )).returning();
  if (!processing) return { ok: false, reason: 'REFUND_IN_PROGRESS', refund: await db.select().from(refunds).where(eq(refunds.id, refund.id)).get() };
  const [started] = await db.update(refunds).set({ apiAttempted: true, updatedAt: nowDate() })
    .where(and(
      eq(refunds.id, processing.id), eq(refunds.status, 'processing'),
      eq(refunds.attemptToken, token), eq(refunds.apiAttempted, false),
    )).returning({ id: refunds.id });
  if (!started) return { ok: false, reason: 'REFUND_STATE_CONFLICT', refund: processing };
  return { ok: true, refund: { ...processing, apiAttempted: true, attemptToken: token } };
}

export async function recoverRefundAttempts({ now = nowDate(), limit = 20 } = {}) {
  const nowSec = Math.floor(now.getTime() / 1000);
  const stale = await db.select().from(refunds).where(and(
    eq(refunds.status, 'processing'), eq(refunds.apiAttempted, true),
    sql`(${refunds.leaseUntil} IS NULL OR ${refunds.leaseUntil} <= ${nowSec})`,
  )).limit(limit).all();
  let recovered = 0;
  for (const refund of stale) {
    const [updated] = await db.update(refunds).set({
      status: 'failed', failedAt: now, updatedAt: now, leaseUntil: null, ambiguous: true,
      lastError: 'Telegram refund outcome unknown after worker interruption; manual reconciliation required',
    }).where(and(eq(refunds.id, refund.id), eq(refunds.status, 'processing'), eq(refunds.attemptToken, refund.attemptToken))).returning({ id: refunds.id });
    if (updated) recovered++;
  }
  return recovered;
}

export async function requestRefund({ paymentId, adminTgId, reason = 'Administrator requested refund', dryRun = false }) {
  const verification = await verifyRefund({ paymentId, adminTgId });
  if (!verification.ok) return verification;
  if (dryRun) return { ok: true, dryRun: true, eligible: true, payment: verification.payment, chargeId: verification.payment.chargeId };
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason || cleanReason.length > 500) return { ok: false, reason: 'INVALID_REASON' };
  const { payment, payer, order } = verification;
  await recoverRefundAttempts();
  let refund = await db.select().from(refunds).where(eq(refunds.paymentId, payment.id)).get() ?? verification.existingRefund;
  if (!refund) {
    const [inserted] = await db.insert(refunds).values({
      paymentId: payment.id,
      chargeId: payment.chargeId,
      adminTgId: Number(adminTgId),
      reason: cleanReason,
      status: 'requested',
      requestedAt: nowDate(),
      idempotencyKey: `refund:${payment.chargeId}`,
    }).onConflictDoNothing({ target: refunds.chargeId }).returning();
    refund = inserted ?? await db.select().from(refunds).where(eq(refunds.chargeId, payment.chargeId)).get();
  }
  if (refund && (Number(refund.paymentId) !== Number(payment.id) || refund.chargeId !== payment.chargeId)) {
    return { ok: false, reason: 'IDEMPOTENCY_CONFLICT', refund };
  }
  if (!refund) return { ok: false, reason: 'REFUND_RECORD_FAILED' };
  if (refund.status === 'completed') return { ok: true, duplicate: true, refund };
  if (refund.ambiguous || refund.status === 'ambiguous') return { ok: false, reason: 'AMBIGUOUS_REFUND', refund };
  if (refund.status === 'processing' && refund.leaseUntil && refund.leaseUntil.getTime() > Date.now()) {
    return { ok: true, duplicate: true, refund };
  }
  if (refund.status === 'failed' && refund.apiAttempted) {
    return { ok: false, reason: 'AMBIGUOUS_REFUND', refund };
  }
  if (refund.status === 'failed') {
    const [reopened] = await db.update(refunds).set({
      status: 'requested', reason: cleanReason, adminTgId: Number(adminTgId),
      requestedAt: nowDate(), failedAt: null, lastError: null, ambiguous: false,
      apiAttempted: false, attemptToken: null, updatedAt: nowDate(),
    }).where(and(eq(refunds.id, refund.id), eq(refunds.status, 'failed'), eq(refunds.ambiguous, false))).returning();
    if (!reopened) return { ok: false, reason: 'REFUND_STATE_CONFLICT', refund };
    refund = reopened;
  }
  if (refund.status === 'requested') {
    const [approved] = await db.update(refunds).set({ status: 'approved', approvedAt: nowDate(), updatedAt: nowDate() })
      .where(and(eq(refunds.id, refund.id), eq(refunds.status, 'requested'))).returning();
    if (!approved) return { ok: true, duplicate: true, refund: await db.select().from(refunds).where(eq(refunds.id, refund.id)).get() };
    refund = approved;
  }
  const attempted = await startTelegramAttempt(refund, { payment, payer, order }, verification.admin);
  if (!attempted.ok) return attempted;
  refund = attempted.refund;
  await recordAnalyticsEvent('refund_requested', {
    userId: payer.id, at: nowDate(), value: payment.amount,
    dedupeKey: `refundreq:${payment.chargeId}:${refund.attempts}`,
  }).catch(() => {});
  await logAudit(adminTgId, verification.admin.role, 'payments.refund_requested', 'payment', String(payment.id), {
    chargeId: payment.chargeId, reason: cleanReason, dryRun: false, attempt: refund.attempts,
  });

  let telegramResult;
  try {
    telegramResult = await api.refundStarPayment({
      user_id: Number(payer.tgId),
      telegram_payment_charge_id: payment.chargeId,
    });
  } catch (error) {
    return await failRefund(refund, error);
  }

  try {
    return await completeRefund(refund, { payment, payer, order }, telegramResult);
  } catch (error) {
    // The external refund has already succeeded. A local ledger/write failure
    // must not turn into a retryable Telegram failure or a second refund.
    const current = await db.select().from(refunds).where(eq(refunds.id, refund.id)).get();
    if (current?.status === 'completed') return { ok: true, duplicate: true, refund: current };
    const [updated] = await db.update(refunds).set({
      status: 'failed', failedAt: nowDate(), updatedAt: nowDate(), leaseUntil: null,
      ambiguous: true, apiAttempted: true,
      lastError: `Telegram refund succeeded; local reconciliation required: ${String(error?.message ?? error).slice(0, 350)}`,
    }).where(and(
      eq(refunds.id, refund.id), eq(refunds.status, 'processing'), eq(refunds.attemptToken, refund.attemptToken),
    )).returning();
    return {
      ok: false, reason: 'REFUND_RECONCILIATION_REQUIRED', ambiguous: true,
      refund: updated ?? current, cause: String(error?.message ?? error).slice(0, 500),
    };
  }
}

export async function getRefund(refundId) {
  return await db.select().from(refunds).where(eq(refunds.id, Number(refundId))).get();
}

export async function listRefunds(limit = 30) {
  return await db.select().from(refunds).orderBy(desc(refunds.createdAt)).limit(Math.max(1, Math.min(100, Number(limit) || 30))).all();
}
