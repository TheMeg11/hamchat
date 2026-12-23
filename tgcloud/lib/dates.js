// Jalali/Gregorian conversion, age calculation, and Tehran time via Intl.
// Zero dependencies — Telegram Serverless provides full Intl with time zones.

const TEHRAN_TZ = 'Asia/Tehran';

const tehranDayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TEHRAN_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const tehranDateTimeFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TEHRAN_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function tehranDay(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return tehranDayFmt.format(d); // YYYY-MM-DD
}

export function tehranDateTime(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return tehranDateTimeFmt.format(d).replace(',', '');
}

export function tehranMonthDay(date = new Date()) {
  const [y, m, d] = tehranDay(date).split('-').map(Number);
  return { year: y, month: m, day: d };
}

// Accurate Jalali <-> Gregorian conversion (Borkowski / Jalaali algorithm)
function div(a, b) {
  return Math.trunc(a / b);
}

function mod(a, b) {
  return a - Math.trunc(a / b) * b;
}

function jalCal(jy) {
  const breaks = [
    -61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181,
    1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178,
  ];
  const gy = jy + 621;
  let leapJ = -14;
  let jp = breaks[0];
  let jump = 0;
  for (let i = 1; i < breaks.length; i++) {
    const jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy, gm, gd) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4)
    + div(153 * mod(gm + 9, 12) + 2, 5)
    + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy, jm, jd) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

export function jalaliToGregorian(jy, jm, jd) {
  if (!isValidJalaliDate(jy, jm, jd)) return null;
  return d2g(j2d(jy, jm, jd));
}

// Inverse of the same Julian-day algorithm. Keeping both directions in one
// module avoids rounding through a timezone or a JavaScript Date for birthdays.
export function gregorianToJalali(gy, gm, gd) {
  if (!isValidGregorianDate(gy, gm, gd)) return null;
  const jdn = g2d(gy, gm, gd);
  const greg = d2g(jdn);
  let jy = greg.gy - 621;
  let r = jalCal(jy);
  const newYear = g2d(greg.gy, 3, r.march);
  let k = jdn - newYear;
  let jm;
  let jd;
  if (k >= 0) {
    if (k <= 185) {
      jm = 1 + div(k, 31);
      jd = mod(k, 31) + 1;
      return { jy, jm, jd };
    }
    k -= 186;
  } else {
    // `r` deliberately remains the *current* Gregorian year's Jalali
    // cycle. The v1 algorithm uses its leap flag to account for the previous
    // year's final month; overwriting r here shifts every pre-Nowruz date.
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  jm = 7 + div(k, 30);
  jd = mod(k, 30) + 1;
  return { jy, jm, jd };
}

export function jalaliMonthLength(jy, jm) {
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || jm < 1 || jm > 12) return 0;
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  // jalCal's leap value 0 denotes a leap Jalali year (Esfand has 30 days).
  return jalCal(jy).leap === 0 ? 30 : 29;
}

export function gregorianMonthLength(gy, gm) {
  if (!Number.isInteger(gy) || !Number.isInteger(gm) || gm < 1 || gm > 12) return 0;
  return new Date(Date.UTC(gy, gm, 0)).getUTCDate();
}

export function isGregorianLeapYear(gy) {
  return Number.isInteger(gy) && (gy % 4 === 0 && (gy % 100 !== 0 || gy % 400 === 0));
}

export function isJalaliLeapYear(jy) {
  return Number.isInteger(jy) && jalCal(jy).leap === 0;
}

export function canonicalGregorianDate(gy, gm, gd) {
  if (!isValidGregorianDate(gy, gm, gd)) return null;
  return `${String(gy).padStart(4, '0')}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
}

export function parseCanonicalDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  if (!match) return null;
  const gy = Number(match[1]);
  const gm = Number(match[2]);
  const gd = Number(match[3]);
  return isValidGregorianDate(gy, gm, gd) ? { gy, gm, gd } : null;
}

export function isValidGregorianDate(gy, gm, gd) {
  if (!Number.isInteger(gy) || !Number.isInteger(gm) || !Number.isInteger(gd)) return false;
  if (gy < 1900 || gy > 2100 || gm < 1 || gm > 12 || gd < 1 || gd > 31) return false;
  const d = new Date(Date.UTC(gy, gm - 1, gd));
  return d.getUTCFullYear() === gy && d.getUTCMonth() === gm - 1 && d.getUTCDate() === gd;
}

export function isValidJalaliDate(jy, jm, jd) {
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) return false;
  if (jy < 1300 || jy > 1420 || jm < 1 || jm > 12 || jd < 1) return false;
  return jd <= jalaliMonthLength(jy, jm);
}

export function computeAge(birthYear, birthMonth, birthDay, now = new Date()) {
  if (!birthYear || !birthMonth || !birthDay) return 0;
  const today = tehranMonthDay(now);
  let age = today.year - birthYear;
  if (today.month < birthMonth || (today.month === birthMonth && today.day < birthDay)) {
    age -= 1;
  }
  return age;
}

// The bot is for adults only. Every age gate reads these two constants.
export const MIN_AGE = 18;
export const MAX_AGE = 90;

export function ageFromBirthDate(value, now = new Date()) {
  const date = parseCanonicalDate(value);
  return date ? computeAge(date.gy, date.gm, date.gd, now) : 0;
}

// Unix seconds of the last midnight in Tehran (UTC+03:30, no DST since 2022).
export function tehranDayStart(now = new Date()) {
  const sec = Math.floor(now.getTime() / 1000);
  return Math.floor((sec + 12600) / 86400) * 86400 - 12600;
}

export function isBirthdayToday(birthMonth, birthDay, now = new Date()) {
  if (!birthMonth || !birthDay) return false;
  const today = tehranMonthDay(now);
  return today.month === birthMonth && today.day === birthDay;
}

export function currentTehranJalaliYear(now = new Date()) {
  const today = tehranMonthDay(now);
  return gregorianToJalali(today.year, today.month, today.day)?.jy ?? (today.year - 621);
}

export function previousTehranDay(dayStr) {
  const [y, m, d] = String(dayStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}
