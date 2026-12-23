# HamChat Telegram Serverless architecture

HamChat is a JavaScript ES-module Telegram bot and Mini App admin panel. It runs natively on Telegram Serverless with `@tgcloud/cli` 0.3.0. There is no Python service, PostgreSQL database, Railway deployment, Bale adapter, or external payment gateway in this branch.

## Runtime layout

- `tgcloud/schema.js`: SQLite schema using `sdk/db`; 69 physical tables and no foreign keys.
- `tgcloud/handlers/`: `message`, `callback_query`, `pre_checkout_query`, and `my_chat_member` update entry points.
- `tgcloud/lib/`: registration, matching/chat, economy/refunds, support, analytics, recovery, backup, and shared domain logic.
- `tgcloud/tasks/`: `maintenanceTick`, `drainOutbox`, `dailyMaintenance`, `sendBackup`, and the self-chaining `runBroadcast` task.
- `tgcloud/endpoints/`: 38 Mini App RPC endpoints authenticated from verified `ctx.initData.user` data and RBAC permissions. Private chats, Stars refunds, message export, and admin management are owner-only and cannot be granted to a role; coin, benefit, withdrawal, and refund operations return a preview until called with `confirm: true` and a reason.
- `webapp/`: zero-build static Mini App panel.
- `tests/`: Node 22 `node:test` suite with an in-memory SQLite/SDK mock.

Runtime code inside `tgcloud/` uses only `sdk` modules and relative `.js` imports. It does not use Node built-ins, `process.env`, timers, or npm runtime dependencies. Database integrity uses guarded single-statement updates, unique constraints, idempotency references, and explicit recovery states; multi-statement transactions are not available.

## Member flows

- `lib/registration.js`: sign-up steps, preview, and corrections. A member is registered only once `registration_completed_at` is set.
- `lib/screens.js`, `lib/randomChat.js`, `lib/chatScreens.js`: the seven-button menu, random chat with its live search status, and everything inside a chat.
- `lib/discover.js`, `lib/anonDm.js`: browsing profiles, likes, and messages to members who are offline. When no profile or partner is left the bot sends nothing; `users.browse_filter` is the one gender choice for both the search and the profiles. Likes are free; `economy.freeProfileMessages` first messages per day are free, then `messageCost` applies.
- Anonymous messages arrive closed. `anon_open` shows the content and replies "seen" to the sender's original message once (`anon_messages.seen_at`). The notice never names the reader. Profile and friend messages are shown directly.
- `lib/ads.js`: advertising links (`?start=<name>`), permission `ads.manage` in the panel. `ad_clicks` holds one row per person and campaign; `users.ad_campaign_id` credits the first campaign that brought somebody who was not a member yet. A campaign cannot use a member's link, and a member cannot claim a suffix that would open a campaign.
- `lib/storeScreens.js`, `lib/commerce.js`, `lib/themes.js`: the shop, promo codes, profile themes, gifts, and what VIP opens.
- `lib/friends.js`: «add friend» in a chat is a request (`friend_requests`) the other member accepts or declines; a refusal is never reported and the same request is not repeated for a week. A friend link and a mutual like already carry both consents.
- `lib/sanctions.js`: the single path for bans and for closing a member's chat and search.
- `lib/links.js`: anonymous (`c…`) and referral (`r…`) links share one suffix, either the member's username or a random code, chosen once on first use.
- `lib/dailyQuestion.js`: one of 1000 questions, derived from the Tehran date alone (day index × 367 mod 1000), so everybody gets the same one and none repeats before all have been asked. Persian members only.
- `lib/reminders.js`: at most one inactivity reminder per week, with an off switch.
- Texts of these flows live in `lib/i18nFlows.js`; `npm run check` verifies that every key used exists in three languages.

Profile media is visible immediately. Reports by three different members hide it (`users.media_hidden`) until a moderator dismisses the reports or restores it in the panel.

## Schedules

`tgcloud.jsonc` defines four UTC cron schedules:

| Schedule | Cron (UTC) | Task | Purpose |
| --- | --- | --- | --- |
| `maintenance-tick` | `* * * * *` | `maintenanceTick` | Ban/invite/reconnect expiry, birthday gifts (10:00–22:00 Tehran), search timeouts, matching, idle chats, stale task recovery, broadcast promotion/re enqueue |
| `drain-outbox` | `* * * * *` | `drainOutbox` | Bounded lease-based delivery of durable outbound messages |
| `daily-maintenance` | `25 23 * * *` | `dailyMaintenance` | Retention cleanup, expired-order/quote cleanup |
| `daily-backup` | `30 23 * * *` | `sendBackup` | Encrypted logical backup delivery to the configured owner |

`runBroadcast` is enqueued by the broadcast endpoint and by maintenance recovery; it is not a separate cron schedule. Tasks are bounded and chain work through `tasks.enqueue`; there are no continuously running timers.

## Configuration and secrets

Persistent KV keys include:

- `config:owner_ids`: positive numeric Telegram owner IDs.
- `config:bot_username`: cached bot username for deep links.
- `config:webapp_url`: Mini App URL when configured.
- `config:backup_encryption_key`: raw backup key material encoded for KV; protect and back it up independently.
- `setup:done:4.0.0`: one-time bot command/menu setup guard.

Editable JSON configuration is stored in `app_settings`. No bot token, Railway variable, or production secret is committed to the repository.

## Backup and recovery

Backups are encrypted logical JSON exports with SHA-256 integrity and chunk checksums, not raw SQLite files. A restore writes only to a database the owner marked for it and that holds no real members. See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

External Telegram calls and SQLite writes are not atomic. Outbox, broadcast, and refund rows use leases and `ambiguous` states so an interrupted external call is reviewed rather than blindly repeated.

## Verification and deployment

Run `npm test` and `npm run check` locally. See [TESTING.md](TESTING.md) for coverage and [DEPLOYMENT.md](DEPLOYMENT.md) for the future operator workflow. No deployment or production migration is performed by the local tests.
