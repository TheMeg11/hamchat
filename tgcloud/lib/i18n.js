// Trilingual UI helper (fa default, en, ru) — Telegram-only.
import { STRINGS } from './i18nData.js';
import { FLOW_STRINGS, reasonMessage } from './i18nFlows.js';
import { gregorianToJalali, tehranDateTime } from './dates.js';
import { digits, formatInt } from './text.js';

export { reasonMessage };

export const LANG_NAMES = {
  fa: '🇮🇷 فارسی',
  en: '🇬🇧 English',
  ru: '🇷🇺 Русский',
};

export const GENDER_LABEL = {
  male: { fa: '👦 پسر', en: '👦 Boy', ru: '👦 Парень' },
  female: { fa: '👧 دختر', en: '👧 Girl', ru: '👧 Девушка' },
};

export const JALALI_MONTHS = {
  fa: ['🌸 فروردین', '🌿 اردیبهشت', '☀️ خرداد', '🔥 تیر', '🌾 مرداد', '🌅 شهریور', '🍂 مهر', '🍁 آبان', '🌧 آذر', '❄️ دی', '🌬 بهمن', '🌼 اسفند'],
  en: ['Farvardin', 'Ordibehesht', 'Khordad', 'Tir', 'Mordad', 'Shahrivar', 'Mehr', 'Aban', 'Azar', 'Dey', 'Bahman', 'Esfand'],
  ru: ['Фарвардин', 'Ордибехешт', 'Хордад', 'Тир', 'Мордад', 'Шахривар', 'Мехр', 'Абан', 'Азар', 'Дей', 'Бахман', 'Эсфанд'],
};

export const GREGORIAN_MONTHS = {
  fa: ['ژانویه', 'فوریه', 'مارس', 'آوریل', 'مه', 'ژوئن', 'ژوئیه', 'اوت', 'سپتامبر', 'اکتبر', 'نوامبر', 'دسامبر'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ru: ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'],
};

export function monthName(calendar, month, lang = 'fa') {
  const safeLang = lang === 'en' || lang === 'ru' ? lang : 'fa';
  const names = calendar === 'gregorian' ? GREGORIAN_MONTHS[safeLang] : JALALI_MONTHS[safeLang];
  return names?.[Number(month) - 1] ?? String(month ?? '');
}

export function tr(lang, key, vars = {}) {
  const safeLang = lang === 'en' || lang === 'ru' ? lang : 'fa';
  const entry = FLOW_STRINGS[key] ?? STRINGS[key];
  let template;
  if (!entry) {
    template = key;
  } else if (typeof entry === 'string') {
    template = entry;
  } else {
    template = entry[safeLang] ?? entry.fa ?? entry.en ?? key;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return match;
    // Numbers are localized; anything that must stay verbatim is passed as text.
    return typeof vars[name] === 'number' ? digits(safeLang, formatInt(vars[name])) : String(vars[name]);
  });
}

// A date in the reader's calendar and language, in Tehran time.
export function dateText(lang, date, { withTime = false } = {}) {
  const [day, time] = tehranDateTime(date).split(/[ T]/);
  const [gy, gm, gd] = day.split('-').map(Number);
  const jalali = lang === 'en' || lang === 'ru' ? null : gregorianToJalali(gy, gm, gd);
  const month = jalali ? JALALI_MONTHS.fa[jalali.jm - 1].replace(/^\S+ /, '') : monthName('gregorian', gm, lang);
  const text = jalali ? `${jalali.jd} ${month} ${jalali.jy}` : `${gd} ${month} ${gy}`;
  return digits(lang, withTime ? `${text}، ${time.slice(0, 5)}`.replace('،', jalali ? '،' : ',') : text);
}

const TIME_TAG_MAX_AHEAD = 1000 * 86400; // Telegram refuses dates further away than about three years

// Telegram shows this as "3 days ago" or "in 5 hours" and keeps it running; apps
// without support show the plain text inside.
export function liveTime(lang, date, fallback = null) {
  const unix = Math.floor(date.getTime() / 1000);
  const text = fallback ?? dateText(lang, date, { withTime: date.getTime() > Date.now() });
  return unix - Date.now() / 1000 > TIME_TAG_MAX_AHEAD ? text : `<tg-time unix="${unix}" format="r">${text}</tg-time>`;
}

export function genderLabel(gender, lang = 'fa') {
  const safeLang = lang === 'en' || lang === 'ru' ? lang : 'fa';
  return GENDER_LABEL[gender]?.[safeLang] ?? gender;
}
