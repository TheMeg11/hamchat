// Birthday wishes: sent during the day, once per calendar year.
import { cache, db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { getSetting } from './config.js';
import { tehranDateTime } from './dates.js';
import { creditCoins } from './economy.js';
import { tr } from './i18n.js';
import { sendText } from './outbox.js';

const FROM_HOUR = 10;
const UNTIL_HOUR = 22;

export async function greetBirthdays({ now = new Date(), limit = 10 } = {}) {
  const [day, time] = tehranDateTime(now).split(/[ T]/);
  const hour = Number(time.slice(0, 2));
  if (hour < FROM_HOUR || hour >= UNTIL_HOUR) return 0;
  const coins = Math.max(0, Number((await getSetting('economy'))?.birthdayReward ?? 10));
  if (!coins || await cache.get(`bday:done:${day}`)) return 0;

  const [year, month, date] = day.split('-').map(Number);
  // Born on 29 February: celebrated on the 28th in ordinary years.
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
  const lastDate = month === 2 && date === 28 && !leap ? 29 : date;
  // The ledger entry is the record that this year's gift was given.
  const due = await db.all(`SELECT u.id FROM users u WHERE u.birth_month = :month AND u.birth_day BETWEEN :date AND :last
    AND u.status = 'active' AND u.bot_blocked = 0 AND u.registration_completed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM coin_transactions l WHERE l.reference = 'bday:' || u.id || ':' || :year) LIMIT :lim`,
  { ':month': month, ':date': date, ':last': lastDate, ':year': String(year), ':lim': limit });
  let sent = 0;
  for (const { id } of due) {
    const credit = await creditCoins(Number(id), coins, 'birthday_reward', { reference: `bday:${id}:${year}` });
    if (!credit.ok || credit.duplicate) continue;
    const user = await db.select().from(users).where(eq(users.id, Number(id))).get();
    await sendText(user.tgId, tr(user.language, 'birthday_greet', { name: user.displayName, coins }), { effect: 'party' })
      .catch((error) => console.warn('birthday greeting failed:', id, error?.message));
    sent++;
  }
  // Looked at again within the hour for members who have just joined.
  if (due.length < limit) await cache.set(`bday:done:${day}`, true, { ttl: 3600 });
  return sent;
}
