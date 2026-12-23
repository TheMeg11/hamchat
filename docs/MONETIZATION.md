# Monetization audit — Telegram-only edition

This document describes the current JavaScript/Serverless implementation. It supersedes older Python/Bale/Railway monetization notes. No live purchase, refund, or payout was performed.

## Units and catalog

Real-money Telegram invoices use **XTR (Stars)**. Wallet catalog items use **coins**. Referral commission and withdrawals use **Toman**. These units are separate; a coin price is not a cash price and Stars are not automatically convertible to Toman.

Default store configuration includes `coinsPerStar: 20` and `tomanPerCoin: 200`, but these are editable configuration values, not an asserted market exchange rate. Default coin packages are:

| Package | Coins | Telegram Stars |
| --- | ---: | ---: |
| `pack_100` | 100 | 5 |
| `pack_300` | 320 | 15 |
| `pack_700` | 800 | 35 |
| `pack_1500` | 1800 | 75 |

Packages an owner has edited are never overwritten by new defaults.

Default wallet catalog prices: VIP30 120, seven days of unlimited random-chat messages 80, profile themes ocean and garden 15, blossom 20, fire 30, galaxy 40. The royal theme is not sold. Games and choosing girls or boys in random chat are free. Visual-gift defaults include rose 5, candy 6, heart 7, coffee 8, book 10, balloon 12, cake 15, bouquet 25, and teddy 50 coins. Every price, including rose and teddy, is editable in the panel under «هزینه‌ها و قیمت‌ها»; 0 means free (emoji sets cost at least 1 Star). Anonymous and profile messages follow `economy.messageCost` until they get their own price, and reconnect follows `reconnectToman` until `reconnectCoins` is set. Admin configuration and immutable quotes are authoritative when operators change them.

## VIP and themes

VIP gives a ⭐ next to the name, an earlier place in profile browsing, a double daily bonus, and every theme (royal included) while it lasts. When VIP ends, only themes the member bought stay active. A theme is a frame around the profile card and is bought once.

VIP is also given for free in two cases, both editable in the panel under «پاداش و پورسانت» and off at 0: one trial day after sign-up (`economy.trialVipDays`), and once per person 7 days after 5 invited friends finished their first chat (`economy.inviteVipCount`, `economy.inviteVipDays`). Each gift is one `member_grants` row with a unique `purchase_id`.

A member can also buy VIP or the message pass for a friend or for the partner of a running chat, whose name stays hidden. Gifts are always charged, also for the owner. A small gift that did not arrive is paid back once.

## Promo codes

Codes are created in the panel: a percentage (1–90), a number of uses, and optionally an expiry and one product. A member types the code in the shop; it waits for one hour and applies to one coin purchase there. Each person can use a code once. Gifts inside a chat, Stars purchases and emoji sets are not discounted.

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
