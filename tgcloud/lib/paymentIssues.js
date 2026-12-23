// Everything that went wrong with a Stars payment, one row each, for the panel.
// Codes only: no charge id, no payload, nothing from Telegram's message.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { paymentIssues } from '../schema.js';
import { nowDate } from './text.js';

const VERIFICATION = new Set([
  'INVALID_PAYMENT', 'INVALID_CHARGE_ID', 'BAD_PAYLOAD', 'ORDER_NOT_FOUND', 'BAD_CURRENCY', 'AMOUNT_MISMATCH', 'PAYER_MISMATCH',
  'PAYMENT_ORDER_MISMATCH',
]);
const DUPLICATE = new Set(['PAYMENT_CHARGE_CONFLICT', 'ALREADY_PAID', 'SAME_CHARGE']);
const DELIVERY = new Set(['CREDIT_FAILED', 'LEDGER_CONFLICT', 'GIFT_CONFLICT', 'GRANT_CONFLICT', 'INVALID_PACKAGE', 'DELIVERY_ERROR']);

const kindOf = (code) => (VERIFICATION.has(code) ? 'verification' : DUPLICATE.has(code) ? 'duplicate' : DELIVERY.has(code) ? 'delivery' : 'failed');

// Never throws: a missing note must not stop a payment or its answer.
export async function recordPaymentIssue(code, { kind = kindOf(code), orderId = null, userId = null, amount = null, once = null } = {}) {
  try {
    await db.insert(paymentIssues).values({
      kind, code: String(code).slice(0, 60), orderId, userId, amount: Number.isSafeInteger(amount) ? amount : null,
      dedupeKey: once ? `${kind}:${code}:${once}` : null,
    }).onConflictDoNothing().run();
  } catch (error) {
    console.error('payment issue not recorded:', code, error?.message);
  }
}

export async function resolveDeliveryIssues(orderId) {
  await db.update(paymentIssues).set({ resolvedAt: nowDate() })
    .where(and(eq(paymentIssues.orderId, String(orderId)), eq(paymentIssues.kind, 'delivery'), sql`${paymentIssues.resolvedAt} IS NULL`)).run();
}
