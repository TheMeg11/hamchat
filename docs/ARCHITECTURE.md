# HamChat Telegram Serverless — Architecture & Deployment Guide

## 1. Runtime & Platform Constraints

- **CLI**: `@tgcloud/cli@0.3.0` (`tgcloud.jsonc`)
- **Modules**: Strict ESM with explicit `.js` relative imports inside `tgcloud/`. Zero npm runtime dependencies, zero Node built-ins, zero `process.env`.
- **Database**: `sdk/db` (SQLite). Foreign keys are forbidden by the runtime; referential integrity is enforced in `tgcloud/lib/`. Drops require `.deprecated('reason')` + `tgcloud migrate`.
- **Limits respected**:
  - Modules well below `1 MiB` (largest is ~141 KiB).
  - Tasks stay far under `~3s` CPU / `~30s` wall time (15 recipients per `runBroadcast` batch, 15 rows per `drainOutbox` tick, bounded `DELETE ... LIMIT 5000` retention cleanup).
  - `pre_checkout_query` bypasses outbox and rate gates to answer well inside Telegram's 10-second deadline.

## 2. Scheduled Jobs (UTC, defined in `tgcloud.jsonc`)

| Schedule Name | Cron (UTC) | Task | Purpose |
| --- | --- | --- | --- |
| `maintenance-tick` | `* * * * *` | `maintenanceTick` | Ban expiry, stale invite/reconnect expiry, matchmaking cycle, timeouts, promoting queued/scheduled broadcasts |
| `drain-outbox` | `* * * * *` | `drainOutbox` | Delivers rate-limited/retried Bot API calls from `outbound_messages` (max 15/run) |
| `daily-maintenance` | `25 23 * * *` | `dailyMaintenance` | Retention cleanup, expired order/quote sweep, daily birthday rewards |
| `daily-backup` | `30 23 * * *` | `sendBackup` | Sends bounded logical JSON backup (`InputFile`) + SHA-256 checksum to owner |

## 3. Configuration (`sdk/kv` & `sdk/cache`)

Persistent `kv` keys:
- `config:owner_ids` — array of numeric Telegram user IDs with `owner` (`*`) permissions (also exempt from feature fees; `message_cost` and visual gifts still charge all users).
- `config:bot_username` — cached bot username for deep links.
- `config:webapp_url` — Mini App admin URL (`https://app<id>.tgcloud.ai/`).
- `setup:done:3.0.0` — one-time `setMyCommands` / menu button guard.

Runtime `app_settings` table stores editable JSON configs for `economy`, `growth`, `matching`, `moderation`, `app`, `privacy`, `backup`, `store`, and `monetization`.

## 4. Mini App Admin Panel (`webapp/`)

Served directly by Telegram Serverless static hosting (`static: { source: "webapp", spa: true }`). Calls 20 endpoints in `tgcloud/endpoints/` via `Telegram.WebApp.Serverless.call(name, input, cb)`.

Every endpoint validates `ctx.initData.user.id` via `requireEndpointAdmin(ctx, permission)` and logs sensitive mutations/reveals to `audit_logs`.

## 5. Deployment Checklist

### Manual deploy
1. Authenticate CLI: `npx tgcloud login`
2. Verify diff: `npm run diff`
3. Deploy code & static Mini App: `npm run deploy`
4. Apply schema migrations: `npm run migrate:safe` (or `npx tgcloud migrate --yes` for intentional changes)
5. Bootstrap `kv`: set `config:owner_ids` (and optionally `config:webapp_url`)
6. Send `/start` and `/admin` from the owner Telegram account to confirm setup, commands, and Mini App button.

### Automatic deploy (GitHub Actions)
`.github/workflows/deploy.yml` runs on every push to `main` (and manual `workflow_dispatch`):
1. Run `npx tgcloud login` locally once and copy the `app<id>:<secret>` token from `.tgcloud/credentials`.
2. Save it as the repository secret **`TGCLOUD_TOKEN`** (**Settings → Secrets and variables → Actions**).
3. On merge/push to `main`, CI runs `npm run check`, `npm test`, `npx tgcloud push --force --no-pager`, `npx tgcloud migrate --safe --no-pager`, and checks `webhook` / `tasks`.
