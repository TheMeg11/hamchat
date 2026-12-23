// Local load test of the matching path, against the in-memory SDK mock.
//
//   node scripts/loadtest-matching.mjs [--root <checkout>] [--sizes 50,100] [--json]
//
// `--root` points at another checkout, so the same script measures an older
// version of the code. It never contacts Telegram or the cloud. What it can and
// cannot tell is written in docs/LOAD_TESTS.md.
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const root = path.resolve(option('--root', path.join(path.dirname(fileURLToPath(import.meta.url)), '..')));
const sizes = option('--sizes', '50,100,250,500,1000').split(',').map(Number);
const file = (p) => pathToFileURL(path.join(root, p)).href;

let queries = 0;
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function counted(...a) { queries++; return prepare.apply(this, a); };
console.warn = () => {};

await import(file('tests/mocks/register.mjs'));
const sdk = await import(file('tests/mocks/sdk.js'));
const { seedDefaults, getSetting, setSetting } = await import(file('tgcloud/lib/config.js'));
const { startRandomChat, matchHooks } = await import(file('tgcloud/lib/randomChat.js'));
const { runMatchCycle, enforceSearchTimeouts, recoverMatching } = await import(file('tgcloud/lib/matching.js'));
const { users } = await import(file('tgcloud/schema.js'));

// The same people in the same order in every run.
function random(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}
const percentile = (list, p) => (list.length ? list[Math.min(list.length - 1, Math.ceil(list.length * p) - 1)] : 0);
const round = (n) => Math.round(n * 100) / 100;

const SCENARIOS = {
  // 55 % men; half of everybody insists on the opposite gender.
  mixed(n) {
    const next = random(42);
    return Array.from({ length: n }, () => {
      const gender = next() < 0.55 ? 'male' : 'female';
      return { gender, filter: next() < 0.5 ? (gender === 'male' ? 'female' : 'male') : 'everyone' };
    });
  },
  // The oldest searchers cannot be matched with one another at all; the pairs
  // that can be made are all behind them.
  blocked_front(n) {
    const front = Math.floor(n * 0.7);
    return Array.from({ length: n }, (_, i) => (i < front
      ? { gender: 'male', filter: 'female' } : { gender: 'male', filter: 'male' }));
  },
};

async function run(name, size) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 23, 12) });
  sdk.resetDb();
  await seedDefaults();
  await setSetting('matching', { ...await getSetting('matching'), maxQueueSize: 5000 });
  const members = [];
  for (const [i, p] of SCENARIOS[name](size).entries()) {
    const [row] = await sdk.db.insert(users).values({
      tgId: 10_000 + i, publicId: `p${i}`, displayName: `User ${i}`, age: 25, birthDate: '2000-05-05', acceptedRulesAt: new Date(), gender: p.gender, browseFilter: p.filter,
      ...(users.filterChosen ? { filterChosen: true } : {}),
      language: 'fa', status: 'active',
      registrationCompletedAt: new Date(), registeredAt: new Date(), lastSeenAt: new Date(), discoverStatus: 'on',
    }).returning();
    members.push(row);
  }
  // Order in the line is one second apart, so "oldest first" is well defined.
  const latency = [];
  const errors = [];
  queries = 0;
  const started = performance.now();
  const tick = async () => {
    // Exactly what maintenanceTick runs in each version.
    const jobs = recoverMatching
      ? [() => recoverMatching(matchHooks), () => enforceSearchTimeouts(matchHooks), () => runMatchCycle({ maxPairs: 60, ...matchHooks })]
      : [enforceSearchTimeouts, () => runMatchCycle({ maxPairs: 6 })];
    for (const job of jobs) await job().catch((e) => errors.push(e.message));
  };
  // Everybody presses the button within ten seconds, all requests of one second overlapping.
  const perSecond = Math.ceil(size / 10);
  for (let i = 0; i < size; i += perSecond) {
    await Promise.all(members.slice(i, i + perSecond).map(async (m) => {
      const t = performance.now();
      try { await startRandomChat(m, { browse: false }); } catch (e) { errors.push(e.message); }
      latency.push(performance.now() - t);
    }));
    mock.timers.tick(1000);
  }
  const burstQueries = queries;
  const burstMs = performance.now() - started;
  // Then the minute task, until everybody is matched or has given up.
  let ticks = 0;
  let tickQueries = 0;
  while (ticks < 14) {
    mock.timers.tick(ticks ? 60_000 : 50_000);
    const before = queries;
    await tick();
    tickQueries = Math.max(tickQueries, queries - before);
    ticks++;
    if (!(await sdk.db.get("SELECT 1 AS x FROM queue_entries WHERE status IN ('waiting','matching') LIMIT 1"))) break;
  }
  const wallMs = performance.now() - started;
  const one = async (sql) => Number((await sdk.db.get(sql))?.n ?? 0);
  const waits = (await sdk.db.all("SELECT c.started_at - q.created_at AS w FROM queue_entries q JOIN chats c ON c.id = q.chat_id WHERE q.status = 'matched' AND c.status = 'active'"))
    .map((r) => Number(r.w)).sort((a, b) => a - b);
  latency.sort((a, b) => a - b);
  const matched = waits.length;
  return {
    scenario: name, searches: size, matched, expired: await one("SELECT COUNT(*) AS n FROM queue_entries WHERE status = 'expired'"),
    waitMedianSec: percentile(waits, 0.5), waitP95Sec: percentile(waits, 0.95), waitMaxSec: waits.at(-1) ?? 0,
    requestMedianMs: round(percentile(latency, 0.5)), requestP95Ms: round(percentile(latency, 0.95)),
    pairsPerCpuSec: Math.round(matched / 2 / (wallMs / 1000)), burstMs: Math.round(burstMs),
    queries, queriesPerSearch: round(burstQueries / size), worstTickQueries: tickQueries,
    errors: errors.length,
    doubleBooked: await one("SELECT COUNT(*) AS n FROM (SELECT user_id FROM chat_participants WHERE status = 'active' GROUP BY user_id HAVING COUNT(*) > 1)"),
    stuck: await one(`SELECT COUNT(*) AS n FROM queue_entries q WHERE q.status IN ('waiting','matching')
      OR (q.status = 'matched' AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = q.chat_id AND c.status = 'active'))`),
    firstError: errors[0],
  };
}

const results = [];
for (const name of Object.keys(SCENARIOS)) for (const size of sizes) results.push(await run(name, size));
mock.timers.reset();
if (args.includes('--json')) console.log(JSON.stringify(results, null, 2));
else console.table(results.map(({ firstError, ...r }) => (firstError ? { ...r, firstError } : r)));
