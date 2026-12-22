# Economy audit — Telegram Serverless/SQLite

Audit date: 2026-12-22. This is a local source and isolated-test audit, not a production financial reconciliation. No real Stars payment, refund, withdrawal, or payout was performed.

## Units and policy boundaries

HamChat has three distinct units; they must not be presented as interchangeable cash balances:

- **Coins** are the in-app wallet balance in `users.coin_balance` and `coin_transactions`.
- **Toman** is the referral commission/withdrawal balance in `users.ref_balance` and `ref_wallet_txns`.
- **Stars (XTR)** are Telegram payment amounts in `invoice_orders` and `payments`.

There is no Bale, card gateway, external VPS, or hidden exchange-rate conversion in this branch. The default store settings are `tomanPerCoin: 200` and `coinsPerStar: 20`; they are configuration values, not a claim about a market valuation. Admin configuration is the source of truth for prices.

Default economy values include a 20-coin registration reward, 1-coin message cost, 5-coin base daily bonus, 5-coin gender-filter match cost, 50-coin first-party referral reward, and a 20% referral commission. The first-party reward is credited to the referrer and the referred user through separate idempotency references. The referral commission formula is:

```text
baseToman = floor(stars × coinsPerStar × tomanPerCoin)
commission = floor(baseToman × referralCommissionPercent / 100)
```

The commission function clamps the percentage to 0–80; the default remains 20%. No referral percentage was changed by this improvement work.

## Ledger integrity

`creditCoins` and `debitCoins` use guarded balance updates and unique `coin_transactions.reference` values. A repeated reference returns the existing ledger result instead of applying the balance mutation again. Conflicting user, amount, or transaction-type reuse is rejected rather than silently treated as a duplicate.

The debit guard requires sufficient balance. A failed ledger write triggers compensation where possible, but the SQLite schema has no multi-statement transaction. Operators must inspect `LEDGER_WRITE_FAILED`, `IDEMPOTENCY_CONFLICT`, and manual-review records rather than assuming a database and external side effect are atomic.

## Telegram Stars orders and settlement

An order stores payer, recipient, package, coin amount, XTR amount, expiry, status, and charge ID. Pre-checkout validates the order, payer, currency, amount, expiry, and prior payment state. Successful-payment settlement validates the same immutable order data and rejects a payer/chat mismatch when chat information is present.

The charge ID is the idempotency boundary:

- `invoice_orders.charge_id` is unique and the order is conditionally attached to the charge.
- `payments.charge_id` is unique and `payments.order_id` binds the payment to the order.
- Coin fulfillment uses `star:<chargeId>`.
- Emoji ownership uses `emoji:<chargeId>`.
- Coin gift delivery uses `gift:coins:<chargeId>`.
- Referral commission uses `refcomm:<chargeId>`.

A crash after the order claim but before the payment row can be recovered by replaying the **same** charge. A payment row left before fulfillment can also be replayed to complete the missing grant/credit/commission work. Replays do not credit coins twice. A different charge for an already-bound order is rejected with `PAYMENT_CHARGE_CONFLICT`.

The old database-only `refundStarPaymentRecord` compatibility export now fails closed with `USE_AUTHORIZED_REFUND_WORKFLOW`; changing a local payment status is not represented as an issued Telegram refund.

## Authorized refunds

`tgcloud/lib/refunds.js` requires the `payments.refund` permission. A dry run performs no Telegram call and creates no durable refund. The durable lifecycle is:

```text
requested → approved → processing → completed
                         └→ failed (definitive failure or ambiguous outcome)
```

The authorized operation calls Telegram's `refundStarPayment` with the payer Telegram ID and charge ID. A definitive 4xx response is marked non-ambiguous and may be retried. A network/unknown/5xx outcome is marked ambiguous and requires manual reconciliation; it is never automatically sent again. A stale attempted lease is also moved to the review state.

After Telegram succeeds, local reconciliation reverses paid coins with `starrefund:<chargeId>` when an order is verifiable. Insufficient balance or a ledger conflict produces `manual_review`, not a hidden adjustment. Referral commission reversal uses `refrev:<chargeId>` and can likewise require review. If Telegram succeeded but a local write fails, the refund is marked for reconciliation instead of being blindly repeated.

Legacy payments without a verifiable order are retained for administrator reconciliation; their coin reversal is explicitly `manual_review`.

## Withdrawals and automatic refunds

Withdrawal requests withdraw the full current referral Toman balance, subject to `max(1000, referralMinWithdrawToman)` (default 100000). Destination validation and masking remain in `validators.js`; the admin endpoint requires `withdrawals.manage`. A pending request debits the balance once. Rejection restores it once with `wdref:<requestId>`; payment is an administrator decision with an optional tracking code. These rules were not changed.

The existing automatic-refund behavior is intentionally narrow: a visual gift whose recipient is unavailable/blocked follows the existing `shop-refund:<quoteId>` compensation path. Other external delivery outcomes are not silently treated as proof of a refund. Telegram Stars refunds remain the explicit authorized workflow above; no new automatic Stars refund policy was introduced.

See [TESTING.md](TESTING.md) for the mocked financial and recovery coverage and [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) for preserving financial records during recovery.
