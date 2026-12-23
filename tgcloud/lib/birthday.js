// Server-validated inline birthday picker for registration.
// Drafts live in the existing users.state JSON row; no per-selection rows are
// created. Callback payloads are short and are bound to a random draft nonce.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import {
  MAX_AGE,
  MIN_AGE,
  canonicalGregorianDate,
  computeAge,
  currentTehranJalaliYear,
  gregorianToJalali,
  isValidGregorianDate,
  isValidJalaliDate,
  jalaliMonthLength,
  jalaliToGregorian,
  gregorianMonthLength,
  tehranDay,
  tehranMonthDay,
} from './dates.js';
import { digits, newToken } from './text.js';
import { btn, inline } from './keyboards.js';
import { monthName } from './i18n.js';
import { tr } from './i18n.js';
import { editText, sendText } from './outbox.js';

export const BIRTHDAY_MIN_AGE = MIN_AGE;
export const BIRTHDAY_MAX_AGE = MAX_AGE;
export const BIRTHDAY_DRAFT_TTL_SEC = 15 * 60;
export const BIRTHDAY_YEAR_PAGE_SIZE = 20;

const ACTIONS = new Set(['c', 'y', 'm', 'd', 'b', 'x', 'p', 'ok']);

export function createBirthdayDraft(calendar = 'jalali', now = new Date()) {
  return {
    id: newToken(4),
    calendar: calendar === 'gregorian' ? 'gregorian' : 'jalali',
    stage: 'calendar',
    page: 0,
    year: null,
    month: null,
    day: null,
    updatedAt: Math.floor(now.getTime() / 1000),
    // Reading now here makes drafts created in tests deterministic to inspect;
    // expiry is always checked against the supplied callback time as well.
    createdAt: Math.floor(now.getTime() / 1000),
  };
}

function validDraft(draft, now = new Date()) {
  if (!draft || typeof draft.id !== 'string' || !/^[0-9a-f]{8}$/.test(draft.id)) return false;
  const updated = Number(draft.updatedAt ?? draft.createdAt ?? 0);
  return Number.isFinite(updated) && Math.floor(now.getTime() / 1000) - updated <= BIRTHDAY_DRAFT_TTL_SEC;
}

export function getBirthdayDraft(user, now = new Date()) {
  const draft = user?.state?.birthDraft;
  return validDraft(draft, now) ? draft : null;
}

async function saveDraft(user, draft) {
  const state = {
    ...(user.state && typeof user.state === 'object' ? user.state : {}),
    step: 'reg_birth',
    birthDraft: draft,
  };
  await db.update(users).set({ state }).where(eq(users.id, user.id)).run();
  user.state = state;
  return draft;
}

export async function beginBirthday(user, { reset = false } = {}) {
  const existing = !reset ? getBirthdayDraft(user) : null;
  if (existing) return existing;
  return await saveDraft(user, createBirthdayDraft('jalali'));
}

export function birthdayCallbackData(draft, action, value = '') {
  if (!validDraft(draft) || !ACTIONS.has(action)) throw new Error('INVALID_BIRTHDAY_CALLBACK');
  return `bd:${draft.id}:${action}${value === '' ? '' : `:${value}`}`;
}

export function parseBirthdayCallback(data) {
  const parts = String(data ?? '').split(':');
  if (parts[0] !== 'bd' || parts.length < 3 || parts.length > 4) return null;
  const [, id, action, value = ''] = parts;
  if (!/^[0-9a-f]{8}$/.test(id) || !ACTIONS.has(action) || !/^[a-z0-9-]*$/.test(value)) return null;
  return { id, action, value };
}

export function birthdayYearOptions(calendar = 'jalali', now = new Date()) {
  const today = tehranMonthDay(now);
  const current = calendar === 'gregorian' ? today.year : currentTehranJalaliYear(now);
  const first = current - BIRTHDAY_MAX_AGE - 1;
  // Start at the newest year in which everybody is already an adult, whatever
  // their month and day (2026 -> 2007, 1405 -> 1386).
  const last = current - BIRTHDAY_MIN_AGE - 1;
  const result = [];
  for (let year = last; year >= first; year--) {
    // Keep years which contain at least one date in the existing age window.
    // The exact day is still validated again at confirmation.
    let possible = false;
    for (let month = 1; month <= 12 && !possible; month++) {
      const length = calendar === 'gregorian'
        ? gregorianMonthLength(year, month)
        : jalaliMonthLength(year, month);
      for (const day of [1, length]) {
        let greg;
        if (calendar === 'gregorian') greg = { gy: year, gm: month, gd: day };
        else greg = jalaliToGregorian(year, month, day);
        if (!greg) continue;
        const age = computeAge(greg.gy, greg.gm, greg.gd, now);
        if (age >= BIRTHDAY_MIN_AGE && age <= BIRTHDAY_MAX_AGE) {
          possible = true;
          break;
        }
      }
    }
    if (possible) result.push(year);
  }
  return result;
}

export function birthdayYearPage(draft, now = new Date()) {
  const years = birthdayYearOptions(draft.calendar, now);
  const pages = Math.max(1, Math.ceil(years.length / BIRTHDAY_YEAR_PAGE_SIZE));
  const page = Math.max(0, Math.min(pages - 1, Number(draft.page) || 0));
  return { years, pages, page, items: years.slice(page * BIRTHDAY_YEAR_PAGE_SIZE, (page + 1) * BIRTHDAY_YEAR_PAGE_SIZE) };
}

export function birthdayMonthLength(draft) {
  if (!Number.isInteger(draft?.year) || !Number.isInteger(draft?.month)) return 0;
  return draft.calendar === 'gregorian'
    ? gregorianMonthLength(draft.year, draft.month)
    : jalaliMonthLength(draft.year, draft.month);
}

export function birthdayDays(draft) {
  const length = birthdayMonthLength(draft);
  return length ? Array.from({ length }, (_, i) => i + 1) : [];
}

export function validateBirthdaySelection(draft, now = new Date()) {
  if (!draft || (draft.calendar !== 'jalali' && draft.calendar !== 'gregorian')) {
    return { ok: false, reason: 'INVALID_DATE' };
  }
  const { year, month, day } = draft;
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return { ok: false, reason: 'INVALID_DATE' };
  }
  const sourceValid = draft.calendar === 'jalali'
    ? isValidJalaliDate(year, month, day)
    : isValidGregorianDate(year, month, day);
  if (!sourceValid) return { ok: false, reason: 'INVALID_DATE' };

  const greg = draft.calendar === 'jalali'
    ? jalaliToGregorian(year, month, day)
    : { gy: year, gm: month, gd: day };
  if (!greg || !isValidGregorianDate(greg.gy, greg.gm, greg.gd)) {
    return { ok: false, reason: 'INVALID_DATE' };
  }
  const canonical = canonicalGregorianDate(greg.gy, greg.gm, greg.gd);
  if (!canonical || canonical > tehranDay(now)) return { ok: false, reason: 'FUTURE_DATE' };
  const age = computeAge(greg.gy, greg.gm, greg.gd, now);
  if (age < BIRTHDAY_MIN_AGE) return { ok: false, reason: 'AGE_TOO_YOUNG', minAge: BIRTHDAY_MIN_AGE };
  if (age > BIRTHDAY_MAX_AGE) return { ok: false, reason: 'AGE_TOO_OLD', maxAge: BIRTHDAY_MAX_AGE };
  // Round-trip conversion is a defense against impossible Jalali dates and
  // accidental client-supplied canonical values.
  const roundTrip = gregorianToJalali(greg.gy, greg.gm, greg.gd);
  if (draft.calendar === 'jalali' && (!roundTrip || roundTrip.jy !== year || roundTrip.jm !== month || roundTrip.jd !== day)) {
    return { ok: false, reason: 'INVALID_DATE' };
  }
  return { ok: true, greg, canonical, age };
}

// Keyboard labels are replaced by the router's localized renderer. This helper
// accepts a language so it is also useful in isolated keyboard tests.
export function birthdayKeyboard(draft, lang = 'fa', now = new Date()) {
  const data = (action, value = '') => birthdayCallbackData(draft, action, value);
  const backCancel = () => [
    [btn(tr(lang, 'btn_step_back'), data('b'))],
  ];
  if (draft.stage === 'calendar') {
    return inline([
      [btn(tr(lang, 'birth_jalali'), data('c', 'j'))],
      [btn(tr(lang, 'birth_gregorian'), data('c', 'g'))],
    ]);
  }
  if (draft.stage === 'year') {
    const { items, page, pages } = birthdayYearPage(draft, now);
    const rows = [];
    for (let i = 0; i < items.length; i += 5) {
      rows.push(items.slice(i, i + 5).map((year) => btn(digits(lang, year), data('y', year))));
    }
    const pagination = [];
    if (page > 0) pagination.push(btn(tr(lang, 'birth_year_newer'), data('p', page - 1)));
    pagination.push(btn(digits(lang, `${page + 1}/${pages}`), data('p', page)));
    if (page + 1 < pages) pagination.push(btn(tr(lang, 'birth_year_older'), data('p', page + 1)));
    if (pagination.length) rows.push(pagination);
    rows.push(...backCancel());
    return inline(rows);
  }
  if (draft.stage === 'month') {
    const rows = [];
    for (let month = 1; month <= 12; month += 3) {
      rows.push([1, 2, 3].map((offset) => {
        const m = month + offset - 1;
        return btn(monthName(draft.calendar, m, lang), data('m', m));
      }));
    }
    rows.push(...backCancel());
    return inline(rows);
  }
  if (draft.stage === 'day') {
    const days = birthdayDays(draft);
    const rows = [];
    for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7).map((day) => btn(digits(lang, day), data('d', day))));
    rows.push(...backCancel());
    return inline(rows);
  }
  return inline([
    [btn(tr(lang, 'birthday_confirm'), data('ok'))],
    ...backCancel(),
  ]);
}

export function birthdayPromptKey(stage) {
  return ({
    calendar: 'birthday_select_calendar',
    year: 'birthday_select_year',
    month: 'birthday_select_month',
    day: 'birthday_select_day',
    confirm: 'birthday_confirm_prompt',
  })[stage] ?? 'birthday_select_calendar';
}

export function birthdayDisplay(draft, lang = 'fa') {
  if (!draft || !Number.isInteger(draft.year) || !Number.isInteger(draft.month) || !Number.isInteger(draft.day)) return '';
  const month = monthName(draft.calendar, draft.month, lang);
  return digits(lang, lang === 'fa' ? `${draft.day} ${month} ${draft.year}` : `${draft.year} ${month} ${draft.day}`);
}

// Edits the picker message in place when its id is known, so choosing a date
// does not flood the chat.
export async function showBirthdayStep(user, draft, { messageId = null, prefix = '' } = {}) {
  const text = prefix + tr(user.language, birthdayPromptKey(draft.stage), {
    date: birthdayDisplay(draft, user.language),
    month: Number.isInteger(draft.month) ? monthName(draft.calendar, draft.month, user.language) : '',
    maxday: birthdayMonthLength(draft) || '',
    minAge: digits(user.language, BIRTHDAY_MIN_AGE),
    maxAge: digits(user.language, BIRTHDAY_MAX_AGE),
  });
  const reply_markup = birthdayKeyboard(draft, user.language);
  if (messageId && await editText(user.tgId, messageId, text, { parse_mode: 'HTML', reply_markup })) return null;
  return await sendText(user.tgId, text, { parse_mode: 'HTML', reply_markup });
}

export async function applyBirthdayCallback(user, rawData, now = new Date()) {
  const parsed = parseBirthdayCallback(rawData);
  const current = getBirthdayDraft(user, now);
  if (!parsed || !current || parsed.id !== current.id) {
    return { ok: false, reason: 'EXPIRED_CALLBACK', expired: true };
  }
  const draft = { ...current, updatedAt: Math.floor(now.getTime() / 1000) };
  const { action, value } = parsed;
  const numeric = value === '' ? null : Number(value);

  if (action === 'x') {
    await db.update(users).set({ state: { ...(user.state ?? {}), step: 'reg_birth', birthDraft: null } })
      .where(eq(users.id, user.id)).run();
    user.state = { ...(user.state ?? {}), step: 'reg_birth', birthDraft: null };
    return { ok: true, cancelled: true };
  }
  if (action === 'b') {
    const previous = { calendar: 'calendar', year: 'calendar', month: 'year', day: 'month', confirm: 'day' }[draft.stage];
    if (!previous) return { ok: false, reason: 'INVALID_NAVIGATION' };
    draft.stage = previous;
    return { ok: true, draft: await saveDraft(user, draft) };
  }
  if (action === 'p') {
    if (draft.stage !== 'year' || numeric === null || !Number.isInteger(numeric)) return { ok: false, reason: 'INVALID_NAVIGATION' };
    const { pages } = birthdayYearPage(draft, now);
    draft.page = Math.max(0, Math.min(pages - 1, numeric));
    return { ok: true, draft: await saveDraft(user, draft) };
  }
  if (action === 'c') {
    if (draft.stage !== 'calendar' || !['j', 'g'].includes(value)) return { ok: false, reason: 'INVALID_DATE' };
    draft.calendar = value === 'j' ? 'jalali' : 'gregorian';
    draft.stage = 'year';
    draft.page = 0;
    draft.year = null;
    draft.month = null;
    draft.day = null;
    return { ok: true, draft: await saveDraft(user, draft) };
  }
  if (action === 'y') {
    if (draft.stage !== 'year' || numeric === null || !birthdayYearOptions(draft.calendar, now).includes(numeric)) {
      return { ok: false, reason: 'INVALID_DATE' };
    }
    draft.year = numeric;
    draft.month = null;
    draft.day = null;
    draft.stage = 'month';
    return { ok: true, draft: await saveDraft(user, draft) };
  }
  if (action === 'm') {
    if (draft.stage !== 'month' || numeric === null || numeric < 1 || numeric > 12) return { ok: false, reason: 'INVALID_DATE' };
    draft.month = numeric;
    if (draft.day && draft.day > (draft.calendar === 'gregorian'
      ? gregorianMonthLength(draft.year, draft.month)
      : jalaliMonthLength(draft.year, draft.month))) draft.day = null;
    draft.stage = 'day';
    return { ok: true, draft: await saveDraft(user, draft) };
  }
  if (action === 'd') {
    if (draft.stage !== 'day' || numeric === null || !birthdayDays(draft).includes(numeric)) {
      return { ok: false, reason: 'INVALID_DATE' };
    }
    draft.day = numeric;
    draft.stage = 'confirm';
    return { ok: true, draft: await saveDraft(user, draft) };
  }
  if (action === 'ok') {
    if (draft.stage !== 'confirm') return { ok: false, reason: 'INVALID_NAVIGATION' };
    const validation = validateBirthdaySelection(draft, now);
    if (!validation.ok) return validation;
    const { greg, canonical, age } = validation;
    const source = draft.calendar === 'jalali'
      ? { calendar: 'jalali', year: draft.year, month: draft.month, day: draft.day }
      : { calendar: 'gregorian', year: greg.gy, month: greg.gm, day: greg.gd };
    const state = { ...(user.state ?? {}), step: 'reg_gender', birthDraft: null };
    const updated = await db.update(users).set({
      age,
      birthYear: greg.gy,
      birthMonth: greg.gm,
      birthDay: greg.gd,
      birthCalendar: draft.calendar,
      birthDate: canonical,
      birthDisplay: source,
      state,
    }).where(eq(users.id, user.id)).returning();
    if (!updated.length) return { ok: false, reason: 'USER_NOT_FOUND' };
    user.state = state;
    return { ok: true, completed: true, draft: null, birthday: updated[0], validation };
  }
  return { ok: false, reason: 'INVALID_CALLBACK' };
}

export async function restartBirthday(user) {
  return await beginBirthday(user, { reset: true });
}
