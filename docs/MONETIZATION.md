# Monetization audit — Telegram-only edition

This document describes the current JavaScript/Serverless implementation. It supersedes older Python/Bale/Railway monetization notes. No live purchase, refund, or payout was performed.

## Units and catalog

Real-money Telegram invoices use **XTR (Stars)**. Wallet catalog items use **coins**. Referral commission and withdrawals use **Toman**. These units are separate; a coin price is not a cash price and Stars are not automatically convertible to Toman.

Default store configuration includes `coinsPerStar: 20` and `tomanPerCoin: 200`, but these are editable configuration values, not an asserted market exchange rate. Default coin packages are:

| Package | Coins | Telegram Stars |
| --- | ---: | ---: |
| `pack_100` | 100 | 5 |
| `pack_300` | 300 | 15 |
| `pack_700` | 700 | 35 |
| `pack_1500` | 1500 | 75 |

Default wallet catalog prices include games 25, ocean/garden themes 15 each, VIP30 120, and a seven-day message pass 80 coins. Visual-gift defaults include rose 5, candy 6, heart 7, coffee 8, book 10, balloon 12, cake 15, bouquet 25, and teddy 50 coins. Every price, including rose and teddy, is editable in the panel under «هزینه‌ها و قیمت‌ها»; 0 means free (emoji sets cost at least 1 Star). Anonymous and profile messages follow `economy.messageCost` until they get their own price, and reconnect follows `reconnectToman` until `reconnectCoins` is set. Admin configuration and immutable quotes are authoritative when operators change them.

## Orders and quotes

- Stars orders bind payer, recipient, package, coin amount, XTR amount, currency, and expiry server-side.
- Wallet quotes retain base/final price, recipient, promo code, status, and expiry. Confirmation revalidates ownership, balance, and quote state.
- Promo discounts are bounded and consumed through durable quote/use records; they are not applied as an untracked client-supplied price.
- Entitlement and ledger operations use idempotency references. They are not one atomic transaction with Telegram delivery; recovery rows must be inspected after interruption.

## Refunds and preservation of policy

Telegram Stars refunds use the explicit authorized workflow in [ECONOMY_AUDIT.md](ECONOMY_AUDIT.md), including dry-run/RBAC and ambiguous-outcome review. The existing automatic visual-gift compensation for an unavailable/blocked recipient remains a separate wallet-coin path with `shop-refund:<quoteId>` idempotency. No new automatic Stars refund rule was added.

Referral commission percentages and withdrawal rules were not changed. See the economy audit for formulas, minimum withdrawal behavior, and manual-review states.

## Verification boundary

Local tests cover price invariants, immutable quotes, promo behavior, blocked visual-gift compensation, Stars validation/idempotency, interrupted fulfillment, and refund recovery with mocked Telegram calls. They do not prove a live payment, a deployed catalog, or a production revenue figure.
