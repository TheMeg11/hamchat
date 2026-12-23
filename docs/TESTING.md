# Isolated testing and verification

## Commands

Use Node 22 or a compatible newer Node 22 runtime:

```sh
npm test
npm run check
```

`npm test` runs every `tests/*.test.mjs` file through the SDK mock loader. The suite uses an in-memory `node:sqlite` database and mocked Telegram API/KV/cache/task interfaces. The experimental SQLite and loader warnings are expected; they are not test failures.

`npm run check` performs syntax, import, module-size, platform-rule, schedule, endpoint, and localization checks without deploying anything.

Latest local result: **151 tests passed, 0 failed**; the static check passed for **132 tgcloud modules** and **17 webapp files**. These are local results, not a test on Telegram's servers.

## Coverage map

- `tests/birthday.test.mjs`: Jalali/Gregorian round trips, leap-day/month boundaries, picker persistence, navigation/replay, expiry, impossible/future dates, and age validation.
- `tests/flows.test.mjs`: every member flow as a user sees it (including friend requests, silent browsing, gifted VIP, promo codes, themes, VIP, birthday gifts, bans, and maintenance mode), plus a crawler that presses every reachable button in Persian, English, and Russian.
- `tests/registration.test.mjs`: canonical registration requirements, resuming, optional media, final confirmation, incomplete matchmaking rejection, and stale callback protection.
- `tests/recovery.test.mjs`: concurrent chat claims, cancellation during a queue claim, orphaned participant cleanup/repair for later chats, outbox ambiguity/throttling, broadcast resume/cancellation, and task lease recovery.
- `tests/economy.test.mjs`: guarded wallet operations, fee policy, Stars validation/idempotency, interrupted order/fulfillment recovery, gift invariants, and existing automatic-refund behavior.
- `tests/refunds.test.mjs`: refund dry-run/RBAC, replay, definitive versus ambiguous Telegram failures, stale attempts, and legacy payment review.
- `tests/analytics.test.mjs`: exact median, eligible retention, zero-data ranges, economic separation, and private-field filtering.
- `tests/operations.test.mjs`: administrator changes, gifts, Stars delivery, audit of failures.
- `tests/deletion.test.mjs`: no trace of a deleted member in any table, pseudonyms, crash recovery, backup expiry.
- `tests/abuse.test.mjs`: spam steps, profile review, withdrawals cut off half-way.
- `tests/insights.test.mjs`: this-or-that questions, funnel, retention, advertising cost, clean-up.
- `tests/restore.test.mjs`: refusal on a live bot, full restore, crash and continuation, rollback, damaged files.
- `tests/backup.test.mjs`: complete table inventory, encrypted chunk boundaries, tamper detection, and incompatible documents.
- `tests/bootstrap.test.mjs`: clean isolated schema/index/schedule verification and non-isolated bootstrap refusal.
- `tests/support.test.mjs`: support composition, duplicate-open-ticket guard, admin RBAC, resolution, and banking-detail rejection.
- `tests/panel.test.mjs`: Mini App authorization for every endpoint, owner-only access, audited chat reading, two-step money operations, role and per-admin permissions, owner-set prices, and overlapping bans.
- `tests/core.test.mjs`, `tests/endpoints.test.mjs`, and `tests/workflows.test.mjs`: original validators, moderation, keyboards, Mini App authorization, commands, chat, games, referrals, withdrawals, and endpoint integration.

## Telegram and production boundaries

Every Telegram API call in the test suite is mocked. No real user, message, broadcast, Stars purchase, refund, withdrawal, production migration, or deployment was created by these tests. The mocks use real SQLite semantics for the exercised queries, but they are not a substitute for a staging test against the pinned Telegram Serverless runtime.

The pinned `@tgcloud/cli` 0.3.0 SDK documentation was inspected for the cache counter signature and projected `RETURNING` behavior. The mock was tightened to preserve counter TTLs on existing keys and to return only requested columns. This reduces mock-only false confidence; it does not prove platform deployment behavior.

A separate differential calendar smoke against `jalaali-js` 1.1.3 reported zero forward mismatches for Jalali years 1300–1420 and zero reverse mismatches for Gregorian dates 1921–2041. The permanent birthday tests cover the boundaries used by registration.

## Adding a regression test

1. Reset the in-memory database and seed only the settings needed by the scenario.
2. Use synthetic IDs and mocked API handlers; never invent a production user or send a real message.
3. Assert both durable state and external-call counts, especially for idempotency and ambiguous outcomes.
4. Run the focused file first, then `npm test` and `npm run check`.
5. Record any remaining platform-only validation separately in [ZERO_USER_LAUNCH.md](ZERO_USER_LAUNCH.md).

See [IMPROVEMENT_IMPLEMENTATION_PLAN.md](IMPROVEMENT_IMPLEMENTATION_PLAN.md) for scope and exclusions.
