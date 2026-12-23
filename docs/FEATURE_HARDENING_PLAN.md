# Feature implementation and hardening plan (December 2026)

Written after the audit of `c071a88` and before any code change. Users start from
zero, so there is no legacy-user migration. Every schema change is additive
(nullable, or with a default), because `migrate --safe` skips anything else.

## What the audit found

| Area | State before | Problem to solve |
| --- | --- | --- |
| Matching | Oldest 60 rows, up to 4 queries per candidate pair | When the oldest 60 are mutually incompatible, nobody behind them is ever considered |
| Requeue after a failed match | A new `created_at` | The person loses their place |
| Crash between claim, chat and delivery | Stale claims expire, `matched` rows are never looked at | People stuck in a chat nobody told them about |
| Late cancel | Ends an already delivered chat | An old "stop" button could end a running chat |
| Search message | Rewritten every minute, with buttons | Needless edits and queries |
| Browsing | Unanswered cards came back at once | Repeats; no notion of a cycle |
| Admin money changes | No message to the member | - |
| VIP / pass writes | Read, then write | Two changes at once could lose one |
| Audit | No previous/new value, result or correlation id; failures not recorded; private text in `detail` | - |
| Payments | Delivery of a paid order is not recorded separately | A paid but undelivered order is invisible |
| Outbox | Reason only as free text | Cannot separate temporary from permanent |
| Backups | One key for all; `retentionDays` unused; parts of 40 MB | Nothing expires; Telegram lets a bot download 20 MB at most, so large parts could never be read back |
| `task_runs` | Never cleaned | About 2,900 rows a day |
| Profile media | Public until three people report it | Unreviewed is treated as approved |

## Decisions

1. **Partner gender.** The default is the opposite gender and is *soft*: preferred
   first, opened to everybody after `matching.preferenceRelaxSec`. A choice made by
   the member is strict and is never relaxed.
2. **Privacy.** Photo and bio are written for others, so they start visible. Last
   activity is collected automatically, so it starts hidden.
3. **Media.** Hidden from others until an administrator approves it. The owner can
   switch to "show, then review". There is no external checking service.
4. **Search message.** One line, no inline buttons. Cancelling is the first button of
   the reply keyboard while a search runs, and `/stop`.
5. **Deletion.** Owner only. Personal rows are deleted; financial rows stay under a
   negative pseudonym. Every backup has its own key, and destroying the key is how a
   backup expires, because a bot cannot delete messages older than 48 hours.
6. **Restore.** The full workflow exists, but the steps that write data refuse to run
   unless the database is explicitly marked as staging *and* holds no real members.
   Production can only validate a file.

## Order of work

1. Load-test script and baseline; regression tests for present behaviour.
2. Schema and shared helpers. 3. Matching. 4. Preference, privacy, browsing.
5. Admin operations, notices, audit. 6. Deletion and backup expiry.
7. Abuse limits and media review. 8. Outbox. 9. Dashboards. 10. Gifts and
Would You Rather. 11. Funnel, retention, cost. 12. Restore. 13. Full tests. 14. Docs.

## Out of scope

No deployment, no merge to `main`, no change to production data, secrets or
workflows, no new dependencies, no unrequested features.
