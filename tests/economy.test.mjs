import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db, apiCalls, BotApiError, setApiHandler } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users, payments, invoiceOrders, memberGrants, shopQuotes, promoCodes } from '../tgcloud/schema.js';
import { seedDefaults, setSetting, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import { creditCoins, debitCoins, createStarOrder, validateStarOrder, settleStarPayment, grantFreeCoins } from '../tgcloud/lib/economy.js';
import { feeAmount, isSuperadminUser } from '../tgcloud/lib/feePolicy.js';
import { validateGiftPrices, createQuote, confirmQuote, getOwnedEmojiSets, createEmojiSetOrder } from '../tgcloud/lib/commerce.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

test('atomic coin credit/debit with idempotency and insufficient balance guard', async () => {
  const { user: u } = await ensureUser({ id: 2001, first_name: 'Ali' });
  const c1 = await creditCoins(u.id, 100, 'test_credit', { reference: 'ref-1' });
  assert.equal(c1.ok, true);
  assert.equal(c1.balance, 100);
  // Duplicate reference must not double-credit
  const c2 = await creditCoins(u.id, 100, 'test_credit', { reference: 'ref-1' });
  assert.equal(c2.duplicate, true);
  assert.equal(c2.balance, 100);

  const d1 = await debitCoins(u.id, 40, 'shop_purchase', { reference: 'deb-1' });
  assert.equal(d1.ok, true);
  assert.equal(d1.balance, 60);
  const d2 = await debitCoins(u.id, 100, 'shop_purchase', { reference: 'deb-2' });
  assert.equal(d2.ok, false);
  assert.equal(d2.reason, 'INSUFFICIENT_COINS');
  const after = await db.select().from(users).where(eq(users.id, u.id)).get();
  assert.equal(after.coinBalance, 60);
});

test('v2.22 fee policy: superadmin exempt for features, NEVER exempt for message_cost', async () => {
  const { user: owner } = await ensureUser({ id: 100001, first_name: 'Owner' });
  const { user: regular } = await ensureUser({ id: 3001, first_name: 'Sara' });

  assert.equal(await isSuperadminUser(owner.id), true);
  assert.equal(await isSuperadminUser(regular.id), false);

  // Free feature types for superadmin
  assert.equal(await feeAmount(owner.id, 50, 'gender_filter_cost'), 0);
  assert.equal(await feeAmount(owner.id, 50, 'name_change'), 0);
  assert.equal(await feeAmount(owner.id, 50, 'shop_purchase'), 0);
  // Regular user pays full price
  assert.equal(await feeAmount(regular.id, 50, 'shop_purchase'), 50);
  // message_cost MUST be charged even to superadmin when applyFeePolicy:false
  await creditCoins(owner.id, 10, 'seed');
  const msgDebit = await debitCoins(owner.id, 1, 'message_cost', { applyFeePolicy: false });
  assert.equal(msgDebit.charged, 1);
  assert.equal(msgDebit.balance, 9);

  // Free coin grants strictly for superadmin
  assert.equal(await grantFreeCoins(regular.id, 100), null);
  const free = await grantFreeCoins(owner.id, 100, { reason: 'test' });
  assert.equal(free.balance, 109);
});

test('Telegram Stars: order validation, expiry on pre-checkout only, idempotent chargeId', async () => {
  const { user: u } = await ensureUser({ id: 4001, first_name: 'Reza' });
  const order = await createStarOrder(u.id, 100, 5, { packageId: 'p100' });
  assert.equal(order.currency, 'XTR');
  assert.equal(order.amount, 5);

  // Bad amount or currency fails
  assert.equal((await validateStarOrder(order.payload, 4001, 'USD', 5)).ok, false);
  assert.equal((await validateStarOrder(order.payload, 4001, 'XTR', 4)).ok, false);
  assert.equal((await validateStarOrder(order.payload, 9999, 'XTR', 5)).ok, false);
  assert.equal((await validateStarOrder(order.payload, 4001, 'XTR', 5)).ok, true);

  // Settle payment twice with same chargeId
  const payMsg = {
    from: { id: 4001 },
    successful_payment: {
      currency: 'XTR',
      total_amount: 5,
      invoice_payload: order.payload,
      telegram_payment_charge_id: 'chg_abc123',
    },
  };
  const s1 = await settleStarPayment(payMsg);
  assert.equal(s1.ok, true);
  assert.equal(s1.duplicate, false);
  const uAfterPay = await db.select().from(users).where(eq(users.id, u.id)).get();
  assert.equal(uAfterPay.coinBalance, 100);

  const s2 = await settleStarPayment(payMsg);
  assert.equal(s2.ok, true);
  assert.equal(s2.duplicate, true);
  const allPay = await db.select().from(payments).where(eq(payments.userId, u.id)).all();
  assert.equal(allPay.length, 1);

  // Emoji-set Stars purchase grants permanent ownership
  const eo = await createEmojiSetOrder(u, 'leaves');
  assert.equal(eo.ok, true);
  const es = await settleStarPayment({
    from: { id: 4001 },
    successful_payment: {
      currency: 'XTR',
      total_amount: eo.order.amount,
      invoice_payload: eo.order.payload,
      telegram_payment_charge_id: 'chg_emoji_1',
    },
  });
  assert.equal(es.ok, true);
  const owned = await getOwnedEmojiSets(u.id);
  assert.equal(owned.has('leaves'), true);
});

test('Stars settlement recovers an interrupted order claim without accepting another charge', async () => {
  const { user } = await ensureUser({ id: 4101, first_name: 'Recovery' });
  const order = await createStarOrder(user.id, 75, 3, { packageId: 'recovery' });
  await db.update(invoiceOrders).set({
    paidAt: new Date(), status: 'paid', chargeId: 'chg_interrupted_claim',
  }).where(eq(invoiceOrders.id, order.orderId)).run();
  const message = {
    from: { id: 4101 },
    successful_payment: {
      currency: 'XTR', total_amount: 3, invoice_payload: order.payload,
      telegram_payment_charge_id: 'chg_interrupted_claim',
    },
  };
  const recovered = await settleStarPayment(message);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.duplicate, true);
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).coinBalance, 75);
  assert.equal(await db.$count(payments), 1);

  const replay = await settleStarPayment(message);
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).coinBalance, 75);
  const otherCharge = await settleStarPayment({
    ...message,
    successful_payment: { ...message.successful_payment, telegram_payment_charge_id: 'chg_different_charge' },
  });
  assert.equal(otherCharge.ok, false);
  assert.equal(otherCharge.reason, 'PAYMENT_CHARGE_CONFLICT');
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).coinBalance, 75);
});

test('Stars settlement resumes fulfillment when only the payment row survived', async () => {
  const { user } = await ensureUser({ id: 4102, first_name: 'Partial' });
  const order = await createStarOrder(user.id, 40, 2, { packageId: 'partial' });
  await db.update(invoiceOrders).set({
    paidAt: new Date(), status: 'paid', chargeId: 'chg_partial_fulfillment',
  }).where(eq(invoiceOrders.id, order.orderId)).run();
  await db.insert(payments).values({
    userId: user.id, recipientId: user.id, packageId: 'partial', coins: 40, amount: 2,
    currency: 'XTR', status: 'succeeded', orderId: order.orderId,
    chargeId: 'chg_partial_fulfillment', invoicePayload: order.payload,
  }).run();
  const message = {
    from: { id: 4102 },
    successful_payment: {
      currency: 'XTR', total_amount: 2, invoice_payload: order.payload,
      telegram_payment_charge_id: 'chg_partial_fulfillment',
    },
  };
  const recovered = await settleStarPayment(message);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.duplicate, true);
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).coinBalance, 40);
  await settleStarPayment(message);
  assert.equal((await db.select().from(users).where(eq(users.id, user.id)).get()).coinBalance, 40);
});

test('commerce: gift price invariants, immutable quotes, promo, and blocked auto-refund', async () => {
  assert.throws(() => validateGiftPrices({ rose: 6, teddy: 50 }));
  assert.throws(() => validateGiftPrices({ rose: 5, teddy: 40 }));
  assert.throws(() => validateGiftPrices({ rose: 5, teddy: 50, heart: 50 }));

  const { user: sender } = await ensureUser({ id: 5001, first_name: 'Nima' });
  const { user: recipient } = await ensureUser({ id: 5002, first_name: 'Mina' });
  await creditCoins(sender.id, 100, 'seed');
  await db.insert(promoCodes).values({ code: 'SAVE20', kind: 'discount_pct', value: 20, maxUses: 5, active: true }).run();

  // Shop quote locked even if admin changes price afterwards
  const q = await createQuote(sender.id, 'vip30', { promoCode: 'SAVE20' });
  assert.equal(q.ok, true);
  assert.equal(q.quote.finalPrice, 96); // 120 * 0.8 = 96
  await setSetting('monetization', { vip30: 500 });
  const res = await confirmQuote(sender, q.quote.id);
  assert.equal(res.ok, true);
  assert.equal(res.balance, 4); // charged locked 96, not 500

  // Visual gift charges even superadmin and auto-refunds if recipient blocked bot
  const { user: owner } = await ensureUser({ id: 100001, first_name: 'Owner' });
  await creditCoins(owner.id, 50, 'seed');
  setApiHandler((method, params) => {
    if (method === 'sendMessage' && Number(params.chat_id) === 5002) {
      throw new BotApiError(403, 'Forbidden: bot was blocked by the user');
    }
  });
  const gq = await createQuote(owner.id, 'rose', { recipientId: recipient.id });
  assert.equal(gq.ok, true);
  assert.equal(gq.quote.finalPrice, 5);
  const gres = await confirmQuote(owner, gq.quote.id);
  assert.equal(gres.ok, false);
  assert.equal(gres.reason, 'RECIPIENT_UNAVAILABLE');
  assert.equal(gres.refunded, true);
  const ownerAfter = await db.select().from(users).where(eq(users.id, owner.id)).get();
  assert.equal(ownerAfter.coinBalance, 50); // refunded cleanly!
});
