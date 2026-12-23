// Referral lifetime commission wallet (Toman), convert-to-coins & withdrawals.
// Strictly Telegram Stars valuation (stars * coinsPerStar * tomanPerCoin).
import { cache, db } from 'sdk';
import { eq, and, gte, sql } from 'sdk/db';
import { users, refWalletTxns, withdrawalRequests, coinTransactions } from '../schema.js';
import { getSetting } from './config.js';
import { recordError } from './health.js';
import { parseDestination } from './validators.js';
import { newToken, nowDate } from './text.js';

export async function onPaymentCommission(order, payment) {
  const buyer = await db.select({
    id: users.id,
    referredById: users.referredById,
  }).from(users).where(eq(users.id, order.payerId)).get();
  if (!buyer?.referredById) return null;

  const econ = await getSetting('economy');
  const store = await getSetting('store');
  const pct = Math.max(0, Math.min(80, Number(econ?.referralCommissionPercent ?? 20)));
  if (pct <= 0) return null;

  const stars = Number(payment.amount ?? 0);
  const coinsPerStar = Math.max(1, Number(store?.coinsPerStar ?? 20));
  const tomanPerCoin = Math.max(1, Number(store?.tomanPerCoin ?? 200));
  const baseToman = Math.floor(stars * coinsPerStar * tomanPerCoin);
  const commission = Math.floor((baseToman * pct) / 100);
  if (commission <= 0) return null;

  const ref = `refcomm:${payment.chargeId}`;
  const existing = await db.select().from(refWalletTxns)
    .where(eq(refWalletTxns.reference, ref)).get();
  if (existing) return existing;

  const [updated] = await db.update(users)
    .set({
      refBalance: sql`${users.refBalance} + ${commission}`,
      refEarnedTotal: sql`${users.refEarnedTotal} + ${commission}`,
    })
    .where(eq(users.id, buyer.referredById))
    .returning({ refBalance: users.refBalance });
  if (!updated) return null;

  const [txn] = await db.insert(refWalletTxns).values({
    userId: buyer.referredById,
    amountToman: commission,
    balanceAfter: updated.refBalance,
    txType: 'commission',
    reference: ref,
    paymentId: payment.id,
    note: `${pct}% of ${baseToman} Toman`,
  }).onConflictDoNothing({ target: refWalletTxns.reference }).returning();

  if (!txn) {
    await db.update(users)
      .set({
        refBalance: sql`${users.refBalance} - ${commission}`,
        refEarnedTotal: sql`${users.refEarnedTotal} - ${commission}`,
      })
      .where(eq(users.id, buyer.referredById))
      .run();
  }
  return txn ?? null;
}

export async function onPaymentRefundCommission(payment) {
  const orig = await db.select().from(refWalletTxns)
    .where(eq(refWalletTxns.reference, `refcomm:${payment.chargeId}`)).get();
  if (!orig || orig.amountToman <= 0) return null;

  const revRef = `refrev:${payment.chargeId}`;
  const existing = await db.select().from(refWalletTxns)
    .where(eq(refWalletTxns.reference, revRef)).get();
  if (existing) return existing;

  const amt = orig.amountToman;
  const [updated] = await db.update(users)
    .set({
      refBalance: sql`${users.refBalance} - ${amt}`,
      refEarnedTotal: sql`MAX(0, ${users.refEarnedTotal} - ${amt})`,
    })
    .where(and(eq(users.id, orig.userId), gte(users.refBalance, amt)))
    .returning({ refBalance: users.refBalance });
  if (!updated) return { ok: false, reason: 'INSUFFICIENT_REF_BALANCE' };

  const [txn] = await db.insert(refWalletTxns).values({
    userId: orig.userId,
    amountToman: -amt,
    balanceAfter: updated.refBalance,
    txType: 'reversal',
    reference: revRef,
    paymentId: payment.id,
    note: 'Payment refunded',
  }).onConflictDoNothing({ target: refWalletTxns.reference }).returning();
  if (!txn) {
    const winner = await db.select().from(refWalletTxns).where(eq(refWalletTxns.reference, revRef)).get();
    if (winner && Number(winner.userId) === Number(orig.userId) && Number(winner.amountToman) === -amt) return winner;
    // Compensate only our own balance mutation; never hide a conflicting key.
    await db.update(users).set({
      refBalance: sql`${users.refBalance} + ${amt}`,
      refEarnedTotal: sql`${users.refEarnedTotal} + ${amt}`,
    }).where(eq(users.id, orig.userId)).run();
    return { ok: false, reason: 'IDEMPOTENCY_CONFLICT' };
  }
  return txn;
}

export async function convertToCoins(userId, amountToman) {
  const store = await getSetting('store');
  const tomanPerCoin = Math.max(1, Number(store?.tomanPerCoin ?? 200));
  const raw = Math.trunc(Number(amountToman));
  const coins = Math.floor(raw / tomanPerCoin);
  if (!Number.isSafeInteger(raw) || coins < 1) {
    return { ok: false, reason: 'AMOUNT_TOO_SMALL', minToman: tomanPerCoin };
  }
  const exactToman = coins * tomanPerCoin;

  // Atomic conditional deduction from ref_balance
  const [updated] = await db.update(users)
    .set({
      refBalance: sql`${users.refBalance} - ${exactToman}`,
      coinBalance: sql`${users.coinBalance} + ${coins}`,
    })
    .where(and(eq(users.id, Number(userId)), gte(users.refBalance, exactToman)))
    .returning({ refBalance: users.refBalance, coinBalance: users.coinBalance });

  if (!updated) return { ok: false, reason: 'INSUFFICIENT_REF_BALANCE' };

  const ref = `rwconv:${newToken(10)}`;
  await db.insert(refWalletTxns).values({
    userId: Number(userId),
    amountToman: -exactToman,
    balanceAfter: updated.refBalance,
    txType: 'convert',
    reference: ref,
    note: `Converted to ${coins} coins`,
  }).run();

  await db.insert(coinTransactions).values({
    userId: Number(userId),
    amount: coins,
    balanceAfter: updated.coinBalance,
    txType: 'referral_convert',
    reference: ref,
    note: `${exactToman} Toman`,
  }).run();

  return { ok: true, coins, tomanSpent: exactToman, refBalance: updated.refBalance, coinBalance: updated.coinBalance };
}

export async function requestWithdrawal(userId, destinationRaw) {
  const parsed = parseDestination(destinationRaw);
  if (!parsed) return { ok: false, reason: 'INVALID_DESTINATION' };

  const econ = await getSetting('economy');
  const minWithdraw = Math.max(1000, Number(econ?.referralMinWithdrawToman ?? 100000));

  const user = await db.select({ refBalance: users.refBalance }).from(users)
    .where(eq(users.id, Number(userId))).get();
  if (!user || user.refBalance < minWithdraw) {
    return { ok: false, reason: 'BELOW_MIN', minWithdraw, balance: user?.refBalance ?? 0 };
  }
  const amount = user.refBalance;

  const [req] = await db.insert(withdrawalRequests).values({
    userId: Number(userId),
    amountToman: amount,
    destType: parsed.type,
    destMasked: parsed.masked,
    destFull: parsed.full,
    status: 'preparing',
  }).returning();

  const [updated] = await db.update(users)
    .set({ refBalance: sql`${users.refBalance} - ${amount}` })
    .where(and(eq(users.id, Number(userId)), gte(users.refBalance, amount)))
    .returning({ refBalance: users.refBalance });
  if (!updated) {
    await db.delete(withdrawalRequests).where(eq(withdrawalRequests.id, req.id)).run();
    return { ok: false, reason: 'CONCURRENT_CHANGE' };
  }
  return { ok: true, request: await openWithdrawal(req, updated.refBalance), refBalance: updated.refBalance };
}

async function openWithdrawal(req, balanceAfter) {
  await db.insert(refWalletTxns).values({
    userId: req.userId,
    amountToman: -req.amountToman,
    balanceAfter,
    txType: 'withdraw',
    reference: `wd:${req.id}`,
    note: req.destMasked,
  }).onConflictDoNothing().run();
  const [open] = await db.update(withdrawalRequests).set({ status: 'pending' })
    .where(and(eq(withdrawalRequests.id, req.id), eq(withdrawalRequests.status, 'preparing'))).returning();
  return open ?? req;
}

// A request whose worker stopped halfway. The wallet ledger tells whether the
// amount was taken: every other change of the balance writes a ledger row.
export async function finishWithdrawals() {
  const old = Math.floor(Date.now() / 1000) - 120;
  const stuck = await db.select().from(withdrawalRequests)
    .where(and(eq(withdrawalRequests.status, 'preparing'), sql`${withdrawalRequests.createdAt} <= ${old}`)).limit(20).all();
  for (const req of stuck) {
    const booked = await db.select({ id: refWalletTxns.id }).from(refWalletTxns).where(eq(refWalletTxns.reference, `wd:${req.id}`)).get();
    const row = await db.get(sql`SELECT u.ref_balance AS balance, (SELECT COALESCE(SUM(t.amount_toman), 0) FROM ref_wallet_txns t WHERE t.user_id = u.id) AS ledger
      FROM users u WHERE u.id = ${req.userId}`);
    const missing = row ? Number(row.ledger) - Number(row.balance) : 0;
    // A commission or a conversion at this very moment also makes the two differ,
    // so the same picture has to be seen by two runs in a row.
    const look = `wdlook:${req.id}`;
    if (!booked && await cache.get(look) !== missing) {
      await cache.set(look, missing, { ttl: 600 });
      continue;
    }
    if (booked || missing === req.amountToman) await openWithdrawal(req, Number(row?.balance ?? 0));
    else if (missing === 0) await db.delete(withdrawalRequests).where(and(eq(withdrawalRequests.id, req.id), eq(withdrawalRequests.status, 'preparing'))).run();
    // Anything else needs a person; the request stays visible in the panel.
    else if (await cache.incr(`wdtold:${req.id}`, 1, { ttl: 86400 }) === 1) {
      console.error('withdrawal needs a person:', req.id);
      await recordError('withdrawal', new Error('BALANCE_MISMATCH'));
    }
  }
  return stuck.length;
}

export async function decideWithdrawal(requestId, action, adminTgId, { trackingCode = null, note = null } = {}) {
  const req = await db.select().from(withdrawalRequests).where(eq(withdrawalRequests.id, Number(requestId))).get();
  if (!req || req.status !== 'pending') {
    return { ok: false, reason: 'NOT_PENDING' };
  }
  if (action !== 'pay' && action !== 'reject') {
    return { ok: false, reason: 'INVALID_ACTION' };
  }
  if (action === 'reject' && !String(note ?? '').trim()) {
    return { ok: false, reason: 'NOTE_REQUIRED' };
  }

  const nextStatus = action === 'pay' ? 'paid' : 'rejected';
  const claimed = await db.update(withdrawalRequests)
    .set({
      status: nextStatus,
      trackingCode: trackingCode ? String(trackingCode).slice(0, 64) : null,
      adminNote: note ? String(note).slice(0, 500) : null,
      handledById: Number(adminTgId),
      handledAt: nowDate(),
    })
    .where(and(eq(withdrawalRequests.id, req.id), eq(withdrawalRequests.status, 'pending')))
    .returning();
  if (!claimed.length) return { ok: false, reason: 'NOT_PENDING' };

  if (action === 'reject') {
    const [updated] = await db.update(users)
      .set({ refBalance: sql`${users.refBalance} + ${req.amountToman}` })
      .where(eq(users.id, req.userId))
      .returning({ refBalance: users.refBalance });
    await db.insert(refWalletTxns).values({
      userId: req.userId,
      amountToman: req.amountToman,
      balanceAfter: updated?.refBalance ?? 0,
      txType: 'withdraw_refund',
      reference: `wdref:${req.id}`,
      note: String(note).slice(0, 200),
    }).onConflictDoNothing({ target: refWalletTxns.reference }).run();
  }

  return { ok: true, request: claimed[0] };
}
