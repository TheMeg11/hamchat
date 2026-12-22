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
    leapJ = leapJ + div(jump, 33) * 8 + div(jump % 33, 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div((n % 33) + 3, 4);
  if (jump % 33 === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = (((n + 1) % 33) - 1) % 4;
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy, gm, gd) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4)
    + div(153 * ((gm + 9) % 12) + 2, 5)
    + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(j % 1461, 4) * 5 + 308;
  const gd = div(i % 153, 5) + 1;
  const gm = (div(i, 153) % 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy, jm, jd) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

export function jalaliToGregorian(jy, jm, jd) {
  return d2g(j2d(jy, jm, jd));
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
  const maxDay = jm <= 6 ? 31 : jm <= 11 ? 30 : jalCal(jy).leap === 0 ? 30 : 29;
  return jd <= maxDay;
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

export function ageGroupFor(age) {
  return age < 18 ? '13-17' : '18-60';
}

export function isBirthdayToday(birthMonth, birthDay, now = new Date()) {
  if (!birthMonth || !birthDay) return false;
  const today = tehranMonthDay(now);
  return today.month === birthMonth && today.day === birthDay;
}

export function currentTehranJalaliYear(now = new Date()) {
  const today = tehranMonthDay(now);
  return today.year - (today.month > 3 || (today.month === 3 && today.day >= 21) ? 621 : 622);
}

export function previousTehranDay(dayStr) {
  const [y, m, d] = String(dayStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}
