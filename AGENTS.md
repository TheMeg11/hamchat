# AGENTS.md — HamChat on Telegram Serverless

HamChat (هم‌چت) is a **Telegram-only** anonymous chat, social games, economy, and Mini App admin bot running natively on **Telegram Serverless** (`@tgcloud/cli@0.3.0`). There is **no** Bale integration, **no** Python server, **no** Docker/Railway deployment, and **no** external database.

## Layout

| Path | Role |
|---|---|
| `tgcloud/schema.js` | SQLite schema (Drizzle-like DSL from `sdk/db`, **no foreign keys**). |
| `tgcloud/handlers/` | Active update handlers (`message`, `callback_query`, `pre_checkout_query`, `my_chat_member`). Keep flat and minimal — each non-empty file wakes an isolate. |
| `tgcloud/endpoints/` | Mini App RPC endpoints (`POST /api/<name>`), authenticated by Telegram's verified `ctx.initData.user`. |
| `tgcloud/tasks/` | Background tasks invoked via `tasks.enqueue` or UTC cron schedules in `tgcloud.jsonc`. |
| `tgcloud/lib/` | Pure ES module shared logic (`banks/`, `routers/`, domain modules). |
| `webapp/` | Zero-build RTL Persian Telegram Mini App admin panel calling `Telegram.WebApp.Serverless.call`. |
| `tests/` | Offline `node --test` suite backed by `node:sqlite` + full `sdk/*` mocks. |

## Platform rules

- **Imports:** Only `sdk`, `sdk/db`, `sdk/api`, `sdk/fetch`, `sdk/cache`, `sdk/kv`, `sdk/tasks`, and relative `.js` paths inside `tgcloud/`. No npm packages, no Node built-ins, no `process.env`, no `setTimeout`/`setInterval`.
- **Database:** Every call is `await`ed. No foreign keys (`.references()` / `foreignKey()` throw). No SQL transactions — use single-statement atomic `UPDATE ... WHERE ... RETURNING` and `onConflictDoNothing`/`onConflictDoUpdate`. Drops happen only via `.deprecated('reason')` + `npx tgcloud migrate`.
- **Tasks:** At-most-once, no retries, max 10 enqueues/run, max 32 KB input, max 86,400 s delay, ~3 s CPU / ~30 s wall. Keep sequential `api.*` calls per run small (<= 15–20) and chain via `tasks.enqueue` with DB cursor state.
- **Config / Secrets:** No bot token or Railway env vars needed. Configure owner Telegram IDs in `kv` (key `config:owner_ids`, array of positive numeric Telegram user IDs) or via BotFather CLI/run bootstrapping. Never commit `.tgcloud/` or `TGCLOUD_TOKEN`.
- **Deploy workflow:** `npm run check && npm test`, then `npx tgcloud push --no-pager`, then `npx tgcloud migrate --safe --no-pager` when `schema.js` changes.

## Commands

- `npm run check` — Syntax check + static rule audit (no Bale, no Railway, no foreign keys, no Node builtins in `tgcloud/`, relative `.js` imports).
- `npm test` — Offline test suite against real in-memory SQLite (`node:sqlite`).
- `npx tgcloud status --no-pager` / `diff` / `push` / `migrate` / `webhook` / `tasks`.
