# Zero-user launch runbook

This branch implements and locally validates the improvement plan without creating a user population or performing a launch. “Zero-user” means no synthetic production users, counts, matches, messages, purchases, or automated human-like engagement were added.

## What is ready for an operator review

- Registration uses language, rules, name, a server-validated Jalali or Gregorian birthday picker, gender, optional photos/videos/GIFs (up to five), and a final profile preview that must be confirmed. The picker stores a canonical Gregorian `birth_date` plus the original calendar representation.
- Registration requires a valid canonical birth date and the existing age/gender rules. The minimum age is 18 (maximum 90) in both calendars. There is no automatic historical backfill: an existing row without a canonical birth date must complete registration again or be handled by a separately reviewed migration.
- Search rows persist status, expiry, claim/search tokens, and chat association. Matching revalidates both users and claims, uses canonical participant ordering and a participation ledger, and handles cancellation/expiry without leaving a false active chat.
- Support tickets are durable, duplicate-open-ticket guarded, localized for users, and admin RBAC protected. Support composition does not intentionally store private chat transcripts or banking details.
- Analytics provides explicit empty values, exact median waiting time, eligible retention, and separate Stars/coin/Toman measures. It does not invent a zero-user growth story.
- Outbox, task, broadcast, and refund recovery distinguish retryable work from ambiguous external outcomes. Ambiguous rows require review instead of automatic duplicate Telegram calls.
- Logical backups cover the complete current schema inventory, are encrypted, and can be restored only into a database without real members that the owner marked for it.

## Configuration before any future launch

1. Review `DEFAULT_SETTINGS` and the admin configuration screens. Prices, rewards, matching limits, and retention are operator settings, not claims made by this document.
2. Configure owner Telegram IDs in `kv` under `config:owner_ids` as positive numeric IDs. Do not commit tokens or owner secrets to Git.
3. Review the schema diff and existing data before any future migration. In particular, inspect duplicate active chats/participants and legacy registrations missing canonical birth dates. No migration has been run by this work.
4. Configure and independently protect the backup encryption key. Keep the key outside the repository and outside the encrypted backup.
5. Run the isolated clean-install check and the full test suite in a disposable environment.
6. For a future staging deployment, use the normal Telegram Serverless workflow and verify webhook/tasks, registration, matching, payments with a controlled test flow, support RBAC, and backup delivery. Those steps have **not** been performed here.

## Launch acceptance checklist

- [ ] Operator reviews schema/migration and legacy-user handling.
- [ ] Owner/RBAC configuration is verified without exposing credentials.
- [ ] Staging Telegram update and task smoke tests pass.
- [ ] Controlled payment/refund reconciliation is verified with the platform-approved test method.
- [ ] A backup is downloaded in full, decrypted in isolation, and restored into a fresh disposable database.
- [ ] Analytics dashboards show explicit unknown/zero states rather than fabricated counts.
- [ ] No unsolicited automated messages, fake users, or invented engagement metrics are introduced.

## Recovery and safety

External Telegram side effects and SQLite writes cannot be one atomic transaction. A crash after an external call can have an unknown outcome. The durable `ambiguous` states are intentional: do not “fix” them by blindly retrying. Review the recipient/payment/outbox row and Telegram state first.

A logical backup is not a physical SQLite snapshot. For sudden loss or a cross-table consistency requirement, use an appropriately controlled provider snapshot/maintenance procedure as well. See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

See [IMPROVEMENT_IMPLEMENTATION_PLAN.md](IMPROVEMENT_IMPLEMENTATION_PLAN.md) for the complete scope and [TESTING.md](TESTING.md) for local evidence.
