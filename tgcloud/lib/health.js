// Errors of the running bot, for the health page. Only a code and the place are
// kept: messages of errors can contain what a member wrote.
import { cache, db } from 'sdk';
import { securityEvents } from '../schema.js';
import { allowAction } from './rateGate.js';

// Temporary: Telegram or the platform was unavailable, the same call may work
// later. Everything else needs somebody to look at it.
export function classifyError(error) {
  const code = Number(error?.code);
  const text = String(error?.message ?? '');
  if (code === 429) return { area: 'telegram', code: '429', temporary: true };
  if (code >= 500 && code < 600) return { area: 'telegram', code: String(code), temporary: true };
  if (code >= 400 && code < 500) return { area: 'telegram', code: String(code), temporary: false };
  if (/SQLITE_BUSY|database is locked/i.test(text)) return { area: 'database', code: 'BUSY', temporary: true };
  if (/SQLITE|constraint failed|no such (table|column)/i.test(text)) return { area: 'database', code: 'SQL_ERROR', temporary: false };
  if (/timed? ?out|network|fetch failed|ECONN|socket/i.test(text)) return { area: 'network', code: 'NETWORK', temporary: true };
  return { area: 'code', code: String(error?.name ?? 'Error').slice(0, 40), temporary: false };
}

// Never throws. At most 20 rows a minute from one place, so a broken feature
// shows up without filling the table.
export async function recordError(source, error) {
  try {
    if (!await allowAction('errlog', source, 20, 60)) return;
    const kind = classifyError(error);
    await db.insert(securityEvents).values({ kind: 'runtime_error', severity: 'error', actorTgId: null, detail: { source, ...kind } }).run();
  } catch (failure) {
    console.error('error not recorded:', source, failure?.message);
  }
}

const hour = (at = Date.now()) => Math.floor(at / 3600_000);
const callsKey = (kind, h) => `calls:${kind}:${h}`;

// How many calls the errors belong to. The cache may forget them; the page says
// "unknown" then instead of showing a rate that is not true.
export async function countCall(kind) {
  await cache.incr(callsKey(kind, hour()), 1, { ttl: 26 * 3600 }).catch(() => {});
}

export async function callsLastDay(kind) {
  const now = hour();
  const values = await Promise.all(Array.from({ length: 24 }, (_, i) => cache.get(callsKey(kind, now - i)).catch(() => null)));
  return values.some((value) => value !== null) ? values.reduce((sum, value) => sum + Number(value ?? 0), 0) : null;
}

// For the handlers of incoming updates: the error still reaches the platform.
export async function watched(source, work) {
  await countCall('bot');
  try {
    return await work();
  } catch (error) {
    await recordError(source, error);
    throw error;
  }
}
