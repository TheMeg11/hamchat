# Load test of matching

`scripts/loadtest-matching.mjs` runs the real matching code against an in-memory
SQLite database and a simulated Telegram. Everybody starts a search within ten
(simulated) seconds, then the minute task runs until nobody waits, 14 times at most.

```sh
node --no-warnings scripts/loadtest-matching.mjs            # this checkout
node --no-warnings scripts/loadtest-matching.mjs --root DIR # another checkout
```

Before = `c071a88`, after = this branch, both measured on 23 December 2026 on the
same machine with the same people.

## `mixed`

55 % men; half of all want only the opposite gender, half want anybody.

| Searches | Matched | Still waiting at the end | Request, median / p95 (ms) | Queries per search | Most queries in one minute task |
| --- | --- | --- | --- | --- | --- |
| 50 | 48 → 48 | 0 → 0 | 19 / 28 → 11 / 23 | 48 → 25 | 17 → 19 |
| 100 | 100 → 100 | 0 → 0 | 41 / 52 → 19 / 23 | 74 → 27 | 4 → 4 |
| 250 | 250 → 250 | 0 → 0 | 200 / 331 → 48 / 70 | 148 → 31 | 4 → 4 |
| 500 | 500 → 500 | 0 → 0 | 678 / 847 → 108 / 133 | 273 → 32 | 4 → 4 |
| 1000 | 646 → 998 | 264 → 0 | 1619 / 1857 → 229 / 269 | 311 → 35 | 214 → 19 |

## `blocked_front`

The first 70 % of the line cannot be matched with one another; the last 30 % can. The best possible result is 30 % matched.

| Searches | Matched | Still waiting at the end | Request, median / p95 (ms) | Queries per search | Most queries in one minute task |
| --- | --- | --- | --- | --- | --- |
| 50 | 14 → 14 | 0 → 0 | 4 / 21 → 4 / 10 | 22 → 17 | 55 → 229 |
| 100 | 0 → 30 | 0 → 0 | 10 / 14 → 7 / 22 | 12 → 18 | 65 → 460 |
| 250 | 0 → 74 | 150 → 0 | 30 / 42 → 16 / 63 | 12 → 20 | 55 → 780 |
| 500 | 0 → 150 | 400 → 0 | 61 / 77 → 43 / 140 | 12 → 20 | 55 → 780 |
| 1000 | 0 → 300 | 900 → 0 | 137 / 160 → 100 / 529 | 13 → 22 | 55 → 780 |

No run had an error or a person in two chats.

## What this shows

- The old code looked only at the 60 oldest searches. When those could not be
  matched with one another, nobody behind them was ever matched.
- The work per search no longer grows with the number of people waiting.
- The minute task does more work than before when many wait without a partner,
  up to 780 queries in these runs.

## What it does not show

Milliseconds are from a local machine with one process, where a query has no
network time. On Telegram's servers a query may take longer and many run at once.
Use the numbers to compare two versions, not to predict response times.
