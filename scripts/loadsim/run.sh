#!/bin/bash
# HamChat realistic simulation — see scripts/loadsim/README.md
# usage: run.sh <label> <limits on|off> [pairs] [extra sim.py args...]
#   env: REPO (checkout to test, default this repo), OUT (default /tmp/hamchat-sim),
#        PG_URL (admin URL of a throw-away Postgres, default the one started by pg.mjs),
#        APP_ENV ("K=V K=V" extra app environment)
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
REPO=${REPO:-$ROOT}
OUT=${OUT:-/tmp/hamchat-sim}; mkdir -p "$OUT"
PG_URL=${PG_URL:-postgresql://postgres:sim@127.0.0.1:55433/postgres}
LABEL=$1; LIMITS=$2; PAIRS=${3:-6}; shift 3 2>/dev/null
PY=$ROOT/.venv/bin/python
DB=sim_${LABEL//[^a-z0-9]/_}
$PY - <<PYEOF
import asyncio, asyncpg
async def m():
    c = await asyncpg.connect("$PG_URL")
    await c.execute("DROP DATABASE IF EXISTS $DB WITH (FORCE)")
    await c.execute("CREATE DATABASE $DB")
    await c.close()
asyncio.run(m())
PYEOF
URL=postgresql+asyncpg://${PG_URL#postgresql://}; URL=${URL%/*}/$DB
$PY "$HERE/run_app.py" "$REPO" "$URL" 8100 $APP_ENV > "$OUT/app_$LABEL.log" 2>&1 &
APP=$!
$PY "$HERE/sim.py" --repo "$REPO" --db "$URL" --label "$LABEL" --limits "$LIMITS" --pairs "$PAIRS" \
    --json "$OUT/res_$LABEL.json" "$@" > "$OUT/sim_$LABEL.log" 2>&1
kill $APP; wait $APP 2>/dev/null
echo "result: $OUT/res_$LABEL.json"
echo "--- app log errors:"; grep -cE "ERROR|Traceback" "$OUT/app_$LABEL.log"
grep -E "ERROR|Error:|Exception" "$OUT/app_$LABEL.log" | sed -E 's/^[0-9-]+ [0-9:,]+ //' | sort | uniq -c | sort -rn | head -12
