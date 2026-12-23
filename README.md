# HamChat (هم‌چت) — Telegram Serverless Edition (v3.0)

HamChat is a Persian/English/Russian anonymous chat, social games, economy, referral wallet, moderation, and admin Mini App bot built **100% natively for [Telegram Serverless](https://core.telegram.org/bots/serverless)** (`@tgcloud/cli` `0.3.0`).

All legacy Python / FastAPI / PostgreSQL / Bale / Railway code and dependencies have been completely removed.

## Architecture

```text
tgcloud.jsonc                  Static Mini App config & 4 UTC cron schedules
tgcloud/
  schema.js                    SQLite schema (sdk/db, no foreign keys, atomic patterns)
  handlers/                    Only 4 update handlers (message, callback_query, pre_checkout_query, my_chat_member)
  endpoints/                   38 authenticated Mini App admin endpoints (ctx.initData.user)
  tasks/                       Background & scheduled tasks (maintenanceTick, drainOutbox, runBroadcast, dailyMaintenance, sendBackup)
  lib/                         domain modules, member flows, game/content banks (including 1000 daily questions), trilingual texts
webapp/                        Zero-build RTL Persian Telegram Mini App admin panel (Vazirmatn font)
scripts/check.mjs              Offline validator (syntax, imports, size, forbidden APIs, schedules, endpoints)
tests/                         Node 22 native test suite backed by real node:sqlite DatabaseSync
```

### Key Serverless Design Decisions

- **No long-running server, no Railway, no external DB.** Runs inside Telegram's V8 isolate runtime using `sdk/db` (SQLite), `sdk/kv`, `sdk/cache`, `sdk/api`, and `sdk/tasks`.
- **No SQL transactions.** Atomic coin/balance updates use single-statement `UPDATE ... WHERE coin_balance >= :amt RETURNING ...` and unique idempotency keys (`onConflictDoNothing`).
- **No timers (`setTimeout`/`setInterval`).** Delayed and batched work runs via `tasks.enqueue(...)` (`runBroadcast` processes 15 recipients/run with cursor persistence; `drainOutbox` drains throttled sends every minute).
- **Telegram-only payments.** Exclusively **Telegram Stars (`XTR`)** with strict 10-second `pre_checkout_query` validation and idempotent `charge_id` settlement.
- **Zero-password Mini App Admin Panel.** Served statically from `webapp/` at `https://app<id>.tgcloud.ai/` and authenticated exclusively via platform-verified `Telegram.WebApp.Serverless.call` (`ctx.initData.user`).
- **Logical JSON backups.** Exported directly as UTF-8 `InputFile` documents to the owner's Telegram chat with SHA-256 checksum and `backup_records` log.

## Local Verification (offline)

```bash
npm install
npm run check   # syntax, relative .js imports, size <1 MiB, forbidden APIs, Bale/Railway scrub, jsonc/endpoints
npm test        # unit, member-flow & SQLite integration tests (node:sqlite)
```

## Deploying to Telegram Serverless

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full bootstrap & migration instructions:

```bash
npx tgcloud login
npx tgcloud status
npm run deploy          # runs npm run check && tgcloud push
npm run migrate:safe    # apply schema migrations safely
```

After the first deploy, bootstrap the owner Telegram ID(s) in `sdk/kv`:

```js
await kv.set('config:owner_ids', [123456789]);
```
