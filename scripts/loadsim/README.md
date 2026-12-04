# Load & persona simulation

Runs a real HamChat process against a **fake Bot API** that behaves like
Telegram and Bale in production:

- network latency per call (Telegram 40–120 ms, Bale 150–400 ms);
- flood control: per-chat token bucket + global cap. Exceeding it returns
  `429` with `retry_after`, and the chat stays penalised for that window;
- Telegram updates arrive by **webhook** POST, Bale updates by **long polling**;
- `403 bot was blocked` for users who blocked the bot.

Nothing touches real Telegram/Bale or the deployment database.

## Run

```sh
node scripts/loadsim/pg.mjs &            # throw-away Postgres on :55433 (needs `npm ci`)
# latency benchmark: uniform chatters, end-to-end delivery times
scripts/loadsim/run.sh mylabel on 6      # <label> <flood limits on|off> <pairs>
# bug hunt: newcomers, media senders, explorers, racers, blockers
scripts/loadsim/run.sh hunt on 10 --mode personas --newcomers 6 --seed 11
# compare another checkout (e.g. a git worktree of an older release)
REPO=/tmp/old-checkout scripts/loadsim/run.sh old on 6
```

Results go to `$OUT` (default `/tmp/hamchat-sim`): `res_<label>.json`, plus
`sim_<label>.log` and `app_<label>.log`. The script prints the app's errors at
the end. A `CancelledError` at the tail of `sim_*.log` is just the fake API
shutting down.

## Reading `res_<label>.json`

- `lat_*`: seconds from «user sends» to «partner's chat receives it».
- `lost`: texts that never arrived while the chat was still open and the
  sender had not been told it ended. `lost_why` shows what the bot said instead.
- `r429`: 429s the fake API had to return (should be ~0).
- `buttons`: response time per action.
- Personas mode only:
  - `issues`: no response, silent taps, stuck registration, undelivered media.
    `(info)` entries are expected behaviour.
  - `warn_texts` and `top_texts`: what users actually saw.
