import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db, apiCalls, setApiHandler, BotApiError } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users, payments, refunds, paymentAdjustments } from '../tgcloud/schema.js';
import { seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import { createStarOrder, settleStarPayment } from '../tgcloud/lib/economy.js';
import { requestRefund, recoverRefundAttempts } from '../tgcloud/lib/refunds.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

async function makePayment(chargeId = 'chg_refund_test') {
  const { user } = await ensureUser({ id: 9401, first_name: 'Payer' });
  const order = await createStarOrder(user.id, 100, 5, { packageId: 'pack_test' });
  const settled = await settleStarPayment({
    from: { id: 9401 },
    successful_payment: {
      currency: 'XTR', total_amount: 5, invoice_payload: order.payload,
      telegram_payment_charge_id: chargeId,
    },
  });
  assert.equal(settled.ok, true);
  return { user, order, payment: await db.select().from(payments).where(eq(payments.chargeId, chargeId)).get() };
}

test('refund dry run and authorization perform no Telegram call or durable refund', async () => {
  const { payment } = await makePayment();
  apiCalls.length = 0;
  const dry = await requestRefund({ paymentId: payment.id, adminTgId: 100001, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(await db.$count(refunds), 0);
  assert.equal(apiCalls.filter((call) => call.method === 'refundStarPayment').length, 0);
  const forbidden = await requestRefund({ paymentId: payment.id, adminTgId: 999999 });
  assert.equal(forbidden.reason, 'FORBIDDEN');
  assert.equal(await db.$count(refunds), 0);
  assert.equal((await db.select().from(payments).where(eq(payments.id, payment.id)).get()).status, 'succeeded');
});

test('authorized refund calls Telegram once, reverses coins, and replay is idempotent', async () => {
  const { payment, user } = await makePayment();
  apiCalls.length = 0;
  const result = await requestRefund({ paymentId: payment.id, adminTgId: 100001, reason: 'test refund' });
  assert.equal(result.ok, true);
  assert.equal(result.refund.status, 'completed');
  assert.equal(result.refund.coinAdjustmentStatus, 'completed');
  assert.equal((await db.select().from(payments).where(eq(payments.id, payment.id)).get()).status, 'refunded');
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).coinBalance, 0);
  assert.equal((await db.select().from(paymentAdjustments).get()).status, 'completed');
  assert.equal(apiCalls.filter((call) => call.method === 'refundStarPayment').length, 1);

  const replay = await requestRefund({ paymentId: payment.id, adminTgId: 100001 });
  assert.equal(replay.reason, 'ALREADY_REFUNDED');
  assert.equal(apiCalls.filter((call) => call.method === 'refundStarPayment').length, 1);
});

test('definitive Telegram 400 can be retried, while unknown outcomes require review', async () => {
  const first = await makePayment('chg_refund_400');
  setApiHandler((method) => {
    if (method === 'refundStarPayment') throw new BotApiError(400, 'bad charge');
  });
  const failed = await requestRefund({ paymentId: first.payment.id, adminTgId: 100001 });
  assert.equal(failed.ok, false);
  assert.equal(failed.ambiguous, false);
  assert.equal(failed.refund.status, 'failed');
  assert.equal(failed.refund.apiAttempted, false);
  assert.equal((await db.select().from(payments).where(eq(payments.id, first.payment.id)).get()).status, 'succeeded');

  setApiHandler(() => ({ ok: true }));
  const retried = await requestRefund({ paymentId: first.payment.id, adminTgId: 100001 });
  assert.equal(retried.ok, true);
  assert.equal(retried.refund.status, 'completed');

  const second = await makePayment('chg_refund_unknown');
  setApiHandler(() => { throw new Error('network interrupted'); });
  const unknown = await requestRefund({ paymentId: second.payment.id, adminTgId: 100001 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.ambiguous, true);
  assert.equal(unknown.refund.apiAttempted, true);
  const callsBefore = apiCalls.filter((call) => call.method === 'refundStarPayment').length;
  const replay = await requestRefund({ paymentId: second.payment.id, adminTgId: 100001 });
  assert.equal(replay.reason, 'AMBIGUOUS_REFUND');
  assert.equal(apiCalls.filter((call) => call.method === 'refundStarPayment').length, callsBefore);
});

test('stale attempted refunds become ambiguous and cannot be automatically repeated', async () => {
  const { payment } = await makePayment('chg_refund_stale');
  await db.insert(refunds).values({
    paymentId: payment.id, chargeId: payment.chargeId, adminTgId: 100001,
    reason: 'stale test', status: 'processing', attempts: 1, requestedAt: new Date(),
    processingAt: new Date(), leaseUntil: new Date(Date.now() - 10000),
    apiAttempted: true, attemptToken: 'stale-token', idempotencyKey: `refund:${payment.chargeId}`,
  }).run();
  assert.equal(await recoverRefundAttempts(), 1);
  const saved = await db.select().from(refunds).get();
  assert.equal(saved.status, 'failed');
  assert.equal(saved.ambiguous, true);
  apiCalls.length = 0;
  const result = await requestRefund({ paymentId: payment.id, adminTgId: 100001 });
  assert.equal(result.reason, 'AMBIGUOUS_REFUND');
  assert.equal(apiCalls.filter((call) => call.method === 'refundStarPayment').length, 0);
});

test('legacy payment without an order requires manual coin reconciliation', async () => {
  const { user } = await ensureUser({ id: 9402, first_name: 'Legacy' });
  const [payment] = await db.insert(payments).values({
    userId: user.id, recipientId: user.id, coins: 25, amount: 2, currency: 'XTR',
    status: 'succeeded', chargeId: 'chg_legacy', invoicePayload: 'legacy:payload',
  }).returning();
  const result = await requestRefund({ paymentId: payment.id, adminTgId: 100001 });
  assert.equal(result.ok, true);
  assert.equal(result.refund.status, 'completed');
  assert.equal(result.refund.coinAdjustmentStatus, 'manual_review');
  assert.equal((await db.select().from(paymentAdjustments).get()).status, 'manual_review');
});
