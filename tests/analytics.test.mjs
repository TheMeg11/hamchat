import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, db } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users, payments, refunds, coinTransactions, analyticsEvents } from '../tgcloud/schema.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import { getAnalyticsMetrics, recordAnalyticsEvent } from '../tgcloud/lib/analytics.js';

test.beforeEach(() => resetDb());

test('analytics zero-data range has explicit empty values', async () => {
  const metrics = await getAnalyticsMetrics({ from: '2020-01-01', to: '2020-01-02' });
  assert.deepEqual(metrics.retention, []);
  assert.equal(metrics.matchmaking.medianWaitingSeconds, null);
  assert.equal(metrics.matchmaking.averageWaitingSeconds, null);
  assert.equal(metrics.activity.dau, 0);
  assert.equal(metrics.economy.grossStars, 0);
  assert.equal(metrics.economy.netStars, 0);
  await assert.rejects(
    () => getAnalyticsMetrics({ from: '2024-02-01', to: '2024-01-01' }),
    /INVALID_DATE_RANGE/,
  );
});

test('analytics computes exact median, eligible retention, and economic separation', async () => {
  const first = (await ensureUser({ id: 9501, first_name: 'One' })).user;
  const second = (await ensureUser({ id: 9502, first_name: 'Two' })).user;
  await db.update(users).set({
    registeredAt: new Date('2024-01-01T00:00:00Z'), lastSeenAt: new Date('2024-01-10T00:00:00Z'),
  }).where(eq(users.id, first.id)).run();
  await db.update(users).set({
    registeredAt: new Date('2024-01-01T00:00:00Z'), lastSeenAt: new Date('2024-02-01T00:00:00Z'),
  }).where(eq(users.id, second.id)).run();

  for (const value of [10, 20, 30, 40]) {
    await recordAnalyticsEvent('match_found', { at: new Date('2024-01-02T00:00:00Z'), value });
  }
  const [payment] = await db.insert(payments).values({
    userId: first.id, recipientId: first.id, coins: 100, amount: 5, currency: 'XTR',
    status: 'succeeded', chargeId: 'chg_analytics', invoicePayload: 'order:analytics',
    createdAt: new Date('2024-01-03T00:00:00Z'),
  }).returning();
  await db.insert(refunds).values({
    paymentId: payment.id, chargeId: payment.chargeId, adminTgId: 100001,
    reason: 'test', status: 'completed', requestedAt: new Date('2024-01-04T00:00:00Z'),
    completedAt: new Date('2024-01-04T00:00:00Z'), idempotencyKey: 'refund:chg_analytics',
  }).run();
  await db.insert(coinTransactions).values([
    { userId: first.id, amount: 100, balanceAfter: 100, txType: 'star_purchase', reference: 'analytics-paid', createdAt: new Date('2024-01-03T00:00:00Z') },
    { userId: first.id, amount: 20, balanceAfter: 120, txType: 'registration_bonus', reference: 'analytics-free', createdAt: new Date('2024-01-03T00:00:00Z') },
    { userId: first.id, amount: -10, balanceAfter: 110, txType: 'message_cost', reference: 'analytics-spent', createdAt: new Date('2024-01-03T00:00:00Z') },
  ]).run();

  const metrics = await getAnalyticsMetrics({ from: '2024-01-01', to: '2024-02-01' });
  assert.equal(metrics.matchmaking.medianWaitingSeconds, 25);
  assert.equal(metrics.matchmaking.averageWaitingSeconds, 25);
  assert.equal(metrics.retention.length, 1);
  assert.equal(metrics.retention[0].cohort, 2);
  assert.equal(metrics.retention[0].day1, 1);
  assert.equal(metrics.retention[0].day7, 1);
  assert.equal(metrics.retention[0].day30, 0.5);
  assert.equal(metrics.activity.dau, 1);
  assert.equal(metrics.activity.mau, 2);
  assert.equal(metrics.economy.grossStars, 5);
  assert.equal(metrics.economy.refundStars, 5);
  assert.equal(metrics.economy.netStars, 0);
  assert.equal(metrics.economy.freePromotionalCoinIssuance, 20);
  assert.equal(metrics.economy.paidCoinIssuance, 100);
  assert.equal(metrics.economy.coinConsumption, 10);
});

test('analytics metadata never persists private text fields', async () => {
  const result = await recordAnalyticsEvent('search_started', {
    at: new Date('2024-01-02T00:00:00Z'), metadata: { text: 'private message', campaignId: 7 },
  });
  assert.equal(result.ok, true);
  const row = await db.select().from(analyticsEvents).where(eq(analyticsEvents.event, 'search_started')).get();
  assert.deepEqual(row.metadata, { campaignId: 7 });
});
