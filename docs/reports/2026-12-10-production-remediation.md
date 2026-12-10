# HamChat — Final Production Remediation: Evidence Report

Branch: `arena/79afbd96-hamchat` (session-mandated) · Base: `38e3771` · Head: `7d7175d`
PR: https://github.com/TheMeg11/hamchat/pull/17
Merge commit on main: `6dfa1ed` was current main head at time of work.

---

## A. Changes made

### Fix #1 — Match-card gift counter (WRONG DATA SHOWN TO USERS)
**Problem.** `send_match_card()` and `toggle_like_flow()` called
`gifts.received_from_count(s, viewer_id, partner_id)`. That counts gifts the
*viewer received from* the partner and includes `pending` rows — so the 🎁
button on the partner's card showed the wrong number, wrong direction, and
counted undelivered gifts.
**Files.** `app/bot.py` (2 call sites), `tests/test_overhaul_banks_gifts.py`.
**Change.** Both call sites now use `gifts.received_visual_total(s, partner.id)`
(the function already used by the profile/template counters at lines 2160/2214).
This is the displayed partner's lifetime count of gifts with
`kind=="visual"` **and** `status=="delivered"`, from **all** senders. Pending,
refunded/failed, and gifted-coin rows are excluded by that function's own
definition — no new query was written.
**Why it resolves it.** The card is rendered from one shared function
(`match_card_rows`) fed by the corrected value, so the initial render and the
in-place Like refresh now agree, and both show the partner's total.
**Tests (6 required behaviours, all covered):** partner-vs-viewer ownership;
multi-sender counting; pending excluded; refunded excluded; coin gifts excluded;
correct after a Like refresh (asserts the edited keyboard contains `🎁 2`).

### Fix #2 — Historical retired-product refunds: dry-run only
**Problem.** `app/main.py` daily maintenance called
`refunds_v2.execute(s, actor="scheduler")`, which **credited wallets**, deleted
`MemberGrant` entitlements, set `ShopQuote.status="refunded"` and wrote
`RetiredRefund` rows — automatic financial mutation contradicting owner policy.
**Files.** `app/refunds_v2.py`, `app/main.py`, `tests/test_overhaul_admin_ops.py`.
**Change.**
- `execute()` was **deleted from the module entirely** — not gated, not
  flag-disabled. There is no code path in `refunds_v2` that can write money,
  revoke a grant, or change a purchase status.
- `plan()` is the only entry point and is a pure read. `user_unavailable` is now
  classified at plan time (previously only discovered during execution).
- The scheduler stores `plan().as_dict()` in `RUNTIME["retired_refund_plan"]`
  and logs counts.
- Repository-wide search confirms **zero** remaining callers of
  `refunds_v2.execute`; `app/webadmin.py` and `app/bot_admin.py` have no
  retired-refund execution route (the bot-admin payment refund uses the separate
  real-payment `orders.refund` flow, which is out of scope and untouched).
**Tests.** plan is mutation-free (balance, quote status, grants, refund rows and
coin transactions all byte-identical before/after); repeated dry-runs are stable;
already-processed rows untouched; amount-mismatch and banned-user rows reported
as review without writes; **no public function other than `plan` exists**;
scheduler integration test proves the daily job runs the plan, stores it, and
leaves financial state unchanged.

### Fix #3 — Log export destination
**Problem.** `superadmin_id()` fell back to `settings.backup_owner_telegram_id`
when `LOG_SUPERADMIN_TELEGRAM_ID` was unset — silently shipping log snapshots to
a different person than the operator configured.
**Files.** `app/log_export.py`, `app/webadmin.py`, `.env.example`, `docs/BACKUP_RESTORE.md`.
**Change.** The fallback is gone. Only an explicitly configured **positive
integer** `LOG_SUPERADMIN_TELEGRAM_ID` is a destination; `0`, empty, negative
(group/channel ids), and non-numeric values all yield `None`. `deliver_pending()`
already returns 0 without contacting anything when the destination is `None`, so
snapshots stay `pending` with `attempts == 0` for a later correctly-configured
attempt. `/health` continues to report `logSuperadminConfigured` (now reflecting
the real, fallback-free rule) and additionally reports `logDir` and
`logDirOnSeparateMount`.
Also fixed: rotation with no installed file handler now `touch()`es a fresh
active file, so rotation can never leave subsequent log lines with nowhere to go.
**Tests.** Explicit positive id delivers; missing config delivers nothing;
invalid values (`""`, `None`, `-100123`, `"abc"`, `0`) deliver nothing; **no
fallback to the backup owner** (backup owner configured + superadmin unset →
zero sends, zero attempts); failed delivery retains the snapshot; success deletes
only the confirmed-delivered snapshot; the active file survives delivery *and*
pruning.

### Fix #4 — Persistent log storage: **NOT VERIFIED (blocked)**
No code change was made, deliberately. See §E.

### Fix #5 — PostgreSQL migration tests
**Problem.** Two tests asserted `schema_migrations` held **exactly 2** rows while
the migration engine records **4** versions, so the `postgres` CI job failed.
**Files.** `app/migrations.py`, `tests/test_postgres.py`.
**Change.** Added `MIGRATION_VERSIONS` as the canonical ordered tuple. The tests
no longer pin a magic row count; they assert the actual required versions
(`20261128_commerce_v2`, `20261209_overhaul_v1`, `20261209_overhaul_v2`,
`20261128_hardening_v1`) are each recorded **exactly once**, that re-running
`migrate()` twice more is a no-op, and that a pre-existing user row (and its
balance) survives re-migration — i.e. migrations stay additive and
data-preserving. No migration record was removed and the engine was not
downgraded.
`main` independently landed an equivalent fix (`e06d29f`) while this ran; the
merge resolved in favour of the stricter assertion (exact set equality plus an
explicit duplicate check) and folded in main's `docs/DEPLOYMENT.md` migration-set
note. Nothing was force-pushed.
**Test-database isolation.** The fixture now calls
`_assert_isolated_test_database()`, which rejects any URL whose database name does
not end in `_test` **and** outright rejects managed/production hosts
(`*.railway.internal`, `*.railway.app`, `*.rlwy.net`, `*.amazonaws.com`,
`*.cloud.google.com`, `*.azure.com`, `*.render.com`) because the fixture drops the
`public` schema. Local runs used an embedded throwaway cluster on `127.0.0.1`
database `hamchat_test`; CI uses a `postgres:18` service container.

### Fix #6 — Accidental restore on production startup
**Problem.** `_one_shot_boot_restore()` replaced the **entire database** whenever
`RESTORE_ON_BOOT_FILE` was non-empty and the file existed. A single stale
environment variable plus a leftover archive was enough to wipe production at
boot, with no second factor.
**Files.** `app/main.py`, `.env.example`, `docs/BACKUP_RESTORE.md`, tests.
**Change.** The gate is **disarmed by default** and now requires all of:
1. `RESTORE_ON_BOOT_FILE` non-empty and the file present;
2. `RESTORE_ON_BOOT_CONFIRM` **exactly** `RESTORE ALL HAMCHAT DATA`;
3. no pre-existing `*.done` marker.

A wrong/missing confirmation logs a `SECURITY:` error and returns **before any
read or write of the archive**. The archive is renamed to `*.done` **only** when
the restore reports `status == "succeeded"` (previously it was renamed even on
failure, which would have silently consumed a needed recovery archive). Every
boot logs the disarmed state, so operators can see the flag is not armed.
**Tests.** Stale file without confirmation → `execute_restore` never called,
archive left in place; wrong confirmations (including the lowercase form and the
web-restore phrase `RESTORE HAMCHAT DB`) and empty path → never called; fully
armed restore runs once, renames to `.done`, and a second boot refuses.

---

## B. GitHub

- Repository: `TheMeg11/hamchat`
- Requested target: `main`; **actual branch used: `arena/79afbd96-hamchat`**
  (this session is pinned to that branch and forbids creating/switching branches)
- Branch head commit: **`7d7175d`** (merge of `origin/main` `6dfa1ed` into `1cb435d`)
- Main remediation commit: **`1cb435d`** — "fix: production remediation — gift counter, refund dry-run, log destination, migrations, boot restore"
- Merge commit (branch only, not main): `7d7175d`
- Pull request: **https://github.com/TheMeg11/hamchat/pull/17**
- Commit URL: https://github.com/TheMeg11/hamchat/commit/1cb435d
- Files changed (12): `app/bot.py`, `app/refunds_v2.py`, `app/log_export.py`,
  `app/main.py`, `app/migrations.py`, `app/webadmin.py`, `.env.example`,
  `docs/BACKUP_RESTORE.md`, `docs/DEPLOYMENT.md`,
  `tests/test_overhaul_admin_ops.py`, `tests/test_overhaul_banks_gifts.py`,
  `tests/test_postgres.py`
- **"Changes pushed directly to `main`": NOT DONE.** Nothing was pushed to
  `main`. The commit is on the session branch and `main` is unchanged apart from
  the independent `e06d29f`/`6dfa1ed`. Direct-to-`main` pushes would (a) violate
  the session's branch constraint and (b) bypass the CI gate, because Railway
  deploys on push to `main` with no workflow-based deployment gate. No history
  was rewritten, no force-push was used.

## C. Tests — actual results

| Gate | Result | Evidence |
|---|---|---|
| Python 3.11, full suite | **PASS** — 395 passed, 17 skipped | local `.venv`, 240.8 s. Skips are `test_postgres.py`, skipped without `TEST_PG_URL` and run separately below |
| Python 3.12, full suite | **PASS** — CI `unit (3.12)` job green | run 48505692339 |
| Python 3.11, CI | **PASS** — CI `unit (3.11)` job green | run 48505692339 |
| PostgreSQL integration | **PASS** — 17 passed | local embedded isolated `hamchat_test`; CI `postgres` job green (was failing on `main` before this work) |
| Targeted regression (Fix #1/#2/#3/#6) | **PASS** — 19 passed | `-k "match_card or refund or log or boot_restore"` |
| Panel build (`npm run build:panel`) | **PASS** | no generated-asset diff produced |
| Panel check (`npm run check:panel`) | **PASS** | `node --check` clean |
| `npm audit --audit-level=high` | **PASS** — 0 vulnerabilities | local |
| Docker build | **PASS via CI `container` job** | run 48505692339. **Not run locally** — no Docker daemon in this environment |

CI run for the exact head commit `7d7175d`: **all 5 jobs green**
(`unit (3.11)`, `unit (3.12)`, `postgres`, `panel`, `container`) —
https://github.com/TheMeg11/hamchat/actions/runs/48505692339

No test was skipped, weakened, or hidden to obtain green. Two prior refund tests
that asserted the *old* automatic-refund behaviour were rewritten to assert the
new policy (that is the requested change, not a weakening).

## D. Database safety

- **Production backup:** NOT created and NOT verified — no Railway/PostgreSQL
  access from this environment (see §E). Recorded honestly as unavailable.
- **Production migrations applied:** NONE. Nothing was executed against
  production.
- **Migrations in the diff:** none. The only migration-adjacent change is the
  `MIGRATION_VERSIONS` constant plus test assertions; `app/migrations.py`
  behaviour is unchanged. When this deploys, startup will run the **existing**
  idempotent migrations, which were already applied on production.
- **Existing user/financial records modified:** none. No SQL was run against any
  non-test database. The test suite's destructive fixture is confined to a
  database whose name ends in `_test` on `127.0.0.1`, enforced in code.
- **Destructive operations in the diff:** none. No `DROP`, `TRUNCATE`, `DELETE`,
  schema recreation, or balance mutation. The only writes removed from the
  production code path are the refund writes themselves.

## E. Railway — **NOT VERIFIED (hard blocker)**

Read-only inspection was attempted through every available channel:

- Railway connector: **unsupported** (`list_connector_tools` → `unsupported`).
- Railway CLI: **not installed**.
- `RAILWAY_TOKEN` / any Railway credential in the environment: **absent**.
- `https://backboard.railway.app` is **not reachable** from this sandbox
  (`SSL_ERROR_SYSCALL`; outbound access is allowlisted to GitHub/npm/PyPI).

Consequently **none** of the following could be established, and **no deployment
was performed**:

- Production project/service identifiers, and whether the service is
  GitHub-connected to `main` — unverified.
- Volume attachments, mount paths, effective `LOG_DIR`, and whether log files
  survive a redeploy — **unverified. Fix #4 remains open.**
- `RESTORE_ON_BOOT_FILE` / `RESTORE_ON_BOOT_PASSWORD` / `RESTORE_ON_BOOT_CONFIRM`
  state in production — **unverified.** The new code is safe even if
  `RESTORE_ON_BOOT_FILE` is stale (confirmation now required), but the
  instruction to inspect it first could not be satisfied.
- Whether the auto-deploy produced by a `main` push would occur *before* CI
  completes — strongly implied by the absence of any deploy workflow plus
  `railway.json`'s Dockerfile builder, but not confirmed on the Railway side.
- Deployed commit SHA, deployment result, health check, DB connectivity, and
  whether existing data remained accessible — **not applicable, nothing deployed.**
- Railway configuration changes made: **none.** No volume created, nothing
  attached/detached/resized, no env var added, changed, or removed.

### Why deployment was deliberately NOT performed
1. Fix #4's prerequisite (persistent log storage verified) is unmet. The repo
   contains no volume mount and no `LOG_DIR`, so the 30-day retention claim is
   still non-durable in production until an operator confirms a mount.
2. `main` currently auto-deploys on push and there is **no** CI gate before
   Railway builds. Getting the fix onto `main` from here therefore means
   deploying **before** checks complete — precisely the gate the instructions
   forbid changing unilaterally.
3. `RESTORE_ON_BOOT_FILE` could not be inspected before deploy.

## F. Outstanding issues

1. **Deploy the fix.** Commit `7d7175d` (via PR #17) is CI-green but is **not on
   `main`** and therefore not deployed. Merging needs a decision from someone who
   can either accept the auto-deploy or add a deployment gate in Railway.
2. **Fix #4 unverified.** Someone with Railway access must confirm: is a volume
   mounted, at what path, and is `LOG_DIR` set to it? If no volume exists, one
   must be created by an operator (not by this agent) and `LOG_DIR` pointed at
   its mount path. Until then, log export is correct but retention is not durable.
3. **Boot-restore env inspection** on production still needs doing, even though
   the new code is disarmed-by-default.
4. **Post-deploy migration compatibility** against the real production schema is
   unproven (only against a clean, freshly migrated database).
5. **No production backup exists** for this change set. Nothing destructive is in
   the diff, but the standard backup-before-migrate policy was not satisfied
   because no backup mechanism was reachable.
6. Production health check, deployment SHA verification, and confirmation that
   live user data remains accessible are all still to be done post-deploy.
