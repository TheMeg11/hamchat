import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, db } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users } from '../tgcloud/schema.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import {
  beginBirthday,
  applyBirthdayCallback,
  birthdayCallbackData,
  birthdayYearOptions,
  birthdayYearPage,
  validateBirthdaySelection,
  BIRTHDAY_DRAFT_TTL_SEC,
} from '../tgcloud/lib/birthday.js';
import {
  currentTehranJalaliYear,
  gregorianToJalali,
  isValidJalaliDate,
  jalaliToGregorian,
} from '../tgcloud/lib/dates.js';

test.beforeEach(() => resetDb());

test('Jalali leap-day boundaries and round trips', () => {
  assert.deepEqual(jalaliToGregorian(1403, 12, 30), { gy: 2025, gm: 3, gd: 20 });
  assert.deepEqual(jalaliToGregorian(1404, 1, 1), { gy: 2025, gm: 3, gd: 21 });
  assert.deepEqual(gregorianToJalali(2025, 3, 20), { jy: 1403, jm: 12, jd: 30 });
  assert.deepEqual(gregorianToJalali(2025, 3, 21), { jy: 1404, jm: 1, jd: 1 });
  assert.equal(isValidJalaliDate(1403, 12, 30), true);
  assert.equal(isValidJalaliDate(1404, 12, 30), false);

  // Exercise every Gregorian day in a broad range, not just Nowruz samples.
  for (let time = Date.UTC(2020, 0, 1); time <= Date.UTC(2030, 11, 31); time += 86400000) {
    const date = new Date(time);
    const jalali = gregorianToJalali(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    assert.ok(jalali, `missing Jalali date for ${date.toISOString()}`);
    const gregorian = jalaliToGregorian(jalali.jy, jalali.jm, jalali.jd);
    assert.deepEqual(gregorian, {
      gy: date.getUTCFullYear(), gm: date.getUTCMonth() + 1, gd: date.getUTCDate(),
    });
  }
});

test('birthday picker persists a canonical date and rejects callback replay', async () => {
  const { user } = await ensureUser({ id: 7101, first_name: 'Birthday' });
  const now = new Date();
  let draft = await beginBirthday(user);
  let result = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'c', 'j'), now);
  assert.equal(result.ok, true);
  draft = result.draft;

  const year = currentTehranJalaliYear(now) - 20;
  assert.ok(birthdayYearOptions('jalali', now).includes(year));
  assert.ok(birthdayYearPage(draft, now).pages >= 1);
  result = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'y', String(year)), now);
  assert.equal(result.ok, true);
  draft = result.draft;
  result = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'm', '1'), now);
  assert.equal(result.ok, true);
  draft = result.draft;
  result = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'd', '1'), now);
  assert.equal(result.ok, true);
  draft = result.draft;
  result = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'ok'), now);
  assert.equal(result.ok, true);
  assert.equal(result.completed, true);
  assert.equal(result.birthday.birthCalendar, 'jalali');
  assert.match(result.birthday.birthDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(result.birthday.age >= 18, true);
  assert.equal(result.birthday.state.step, 'reg_gender');

  const replay = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'ok'), now);
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'EXPIRED_CALLBACK');
  const saved = await db.select().from(users).where(eq(users.id, user.id)).get();
  assert.equal(saved.birthDate, result.birthday.birthDate);
});

test('birthday drafts expire and impossible/future dates fail closed', async () => {
  const { user } = await ensureUser({ id: 7102, first_name: 'Expiry' });
  const now = new Date();
  const draft = await beginBirthday(user);
  const expired = { ...draft, updatedAt: Math.floor(now.getTime() / 1000) - BIRTHDAY_DRAFT_TTL_SEC - 1 };
  await db.update(users).set({ state: { step: 'reg_birth', birthDraft: expired } }).where(eq(users.id, user.id)).run();
  user.state = { step: 'reg_birth', birthDraft: expired };
  const result = await applyBirthdayCallback(user, birthdayCallbackData(draft, 'c', 'j'), now);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'EXPIRED_CALLBACK');

  const future = {
    id: 'abcdef12', calendar: 'gregorian', stage: 'confirm',
    year: now.getUTCFullYear() + 1, month: 1, day: 1,
  };
  assert.equal(validateBirthdaySelection(future, now).reason, 'FUTURE_DATE');
  assert.equal(validateBirthdaySelection({
    ...future, year: 2023, month: 2, day: 29,
  }, now).reason, 'INVALID_DATE');
  assert.equal(validateBirthdaySelection({
    ...future, year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate(),
  }, now).reason, 'AGE_TOO_YOUNG');
});
