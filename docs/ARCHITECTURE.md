# HamChat Telegram Serverless architecture

HamChat is a JavaScript ES-module Telegram bot and Mini App admin panel. It runs natively on Telegram Serverless with `@tgcloud/cli` 0.3.0. There is no Python service, PostgreSQL database, Railway deployment, Bale adapter, or external payment gateway in this branch.

## Runtime layout

- `tgcloud/schema.js`: SQLite schema using `sdk/db`; 55 physical tables and no foreign keys.
- `tgcloud/handlers/`: `message`, `callback_query`, `pre_checkout_query`, and `my_chat_member` update entry points.
- `tgcloud/lib/`: registration, matching/chat, economy/refunds, support, analytics, recovery, backup, and shared domain logic.
- `tgcloud/tasks/`: `maintenanceTick`, `drainOutbox`, `dailyMaintenance`, `sendBackup`, and the self-chaining `runBroadcast` task.
- `tgcloud/endpoints/`: 36 Mini App RPC endpoints authenticated from verified `ctx.initData.user` data and RBAC permissions. Private chats, Stars refunds, message export, and admin management are owner-only and cannot be granted to a role; coin, benefit, withdrawal, and refund operations return a preview until called with `confirm: true` and a reason.
- `webapp/`: zero-build static Mini App panel.
- `tests/`: Node 22 `node:test` suite with an in-memory SQLite/SDK mock.

Runtime code inside `tgcloud/` uses only `sdk` modules and relative `.js` imports. It does not use Node built-ins, `process.env`, timers, or npm runtime dependencies. Database integrity uses guarded single-statement updates, unique constraints, idempotency references, and explicit recovery states; multi-statement transactions are not available.

## Schedules

`tgcloud.jsonc` defines four UTC cron schedules:

| Schedule | Cron (UTC) | Task | Purpose |
| --- | --- | --- | --- |
| `maintenance-tick` | `* * * * *` | `maintenanceTick` | Ban/invite/reconnect expiry, search timeouts, matching, idle chats, stale task recovery, broadcast promotion/re enqueue |
| `drain-outbox` | `* * * * *` | `drainOutbox` | Bounded lease-based delivery of durable outbound messages |
| `daily-maintenance` | `25 23 * * *` | `dailyMaintenance` | Retention cleanup, expired-order/quote cleanup, birthday rewards |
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

Backups are encrypted logical JSON exports with SHA-256 integrity and chunk checksums, not raw SQLite files. Restore is restricted to an empty isolated database with explicit flags. See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

External Telegram calls and SQLite writes are not atomic. Outbox, broadcast, and refund rows use leases and `ambiguous` states so an interrupted external call is reviewed rather than blindly repeated.

## Verification and deployment

Run `npm test` and `npm run check` locally. See [TESTING.md](TESTING.md) for coverage and [DEPLOYMENT.md](DEPLOYMENT.md) for the future operator workflow. No deployment or production migration is performed by the local tests.
