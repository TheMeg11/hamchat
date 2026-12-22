# Deployment and operator runbook — Telegram Serverless

This branch targets Telegram Serverless only. It does not use Railway, Docker, a Python service, or PostgreSQL. The instructions below are for a future operator; **none of these deployment or migration commands was run for this improvement work**.

## Pre-deployment review

1. Start from the intended branch and review `git diff`, especially `tgcloud/schema.js` and the recovery/payment changes.
2. Run `npm ci`, `npm run check`, and `npm test` in CI or a disposable Node 22 environment.
3. Review existing data before applying schema changes: duplicate active chats/participants, legacy registrations without canonical birth dates, ambiguous payments/refunds, and stale outbox/broadcast rows.
4. Take a provider-level backup and validate the encrypted logical backup in an isolated empty database. Keep the backup encryption key offline and separate from the repository and Telegram archive.
5. Configure `config:owner_ids` in KV with positive numeric Telegram IDs. Configure the Mini App URL and support/payment settings intentionally.
6. Use a staging app/bot for update, task, matching, and controlled payment/refund checks before production cutover.

## Workflow files

- `.github/workflows/ci.yml` runs `npm ci`, `npm run check`, and `npm test` on pushes to `main` and pull requests.
- `.github/workflows/deploy.yml` runs on pushes to `main` and manual dispatch. It requires the `TGCLOUD_TOKEN` repository secret, runs the same checks, executes `npx tgcloud push --force --no-pager`, applies `npx tgcloud migrate --safe --no-pager`, and inspects webhook/tasks.

The deploy workflow is configuration to review, not evidence that deployment occurred. Do not enable it until the schema migration and recovery review are complete. It must never be pointed at an unintended app or production database.

## Manual operator workflow

Authenticate through the normal CLI flow, then inspect status/diff before any push:

```sh
npx tgcloud status --no-pager
npx tgcloud diff --no-pager
npm run check
npm test
```

Only after approval, use the normal push and safe-migration commands. Warning/manual schema changes require a separate intentional review; do not treat `--safe` as a substitute for data review. After deployment, verify webhook and task registration, owner/RBAC behavior, registration/resume, matching/cancellation, and backup delivery using controlled test data.

## Recovery boundaries

- A schema migration is not a historical user backfill. Legacy rows missing `birth_date` need an explicit registration/migration decision.
- External Telegram delivery is not exactly-once. Inspect `ambiguous` outbox, broadcast, and refund rows before retrying.
- Logical backup restore is isolated-only and requires an empty target. It is not a production restore command; see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).
- Do not delete/recreate the app database to resolve a migration or backup problem. Preserve financial ledger records and investigate the specific failure first.

See [ZERO_USER_LAUNCH.md](ZERO_USER_LAUNCH.md) for the launch checklist and [TESTING.md](TESTING.md) for local verification evidence.
