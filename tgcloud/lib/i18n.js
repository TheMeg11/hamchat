// Trilingual UI helper (fa default, en, ru) — Telegram-only.
import { STRINGS } from './i18nData.js';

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
  ru: ['Фарвардин', 'Ордибехешт', 'Хордад', 'Тир', 'Мордад', 'Шахривар', 'Механ', 'Абан', 'Азар', 'Дей', 'Бахман', 'Эсфанд'],
};

export const GREGORIAN_MONTHS = {
  fa: ['ژانویه', 'فوریه', 'مارس', 'آوریل', 'مه', 'ژوئن', 'ژوئیه', 'اوت', 'سپتامبر', 'اکتبر', 'نوامبر', 'دسامبر'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ru: ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'],
};

const EXTRA_STRINGS = {
  btn_games_hub: {
    fa: '🎮 بازی با دوستان',
    en: '🎮 Play with friends',
    ru: '🎮 Игры с друзьями',
  },
  btn_anon_dm_home: {
    fa: '💌 پیام ناشناس',
    en: '💌 Anonymous message',
    ru: '💌 Анонимное сообщение',
  },
  btn_free_coins: {
    fa: '🎁 سکه رایگان',
    en: '🎁 Free coins',
    ru: '🎁 Бесплатные монеты',
  },
  btn_more: {
    fa: '☰ بیشتر',
    en: '☰ More',
    ru: '☰ Ещё',
  },
  btn_chat_more: {
    fa: '☰ گزینه‌های بیشتر',
    en: '☰ More options',
    ru: '☰ Ещё опции',
  },
  btn_stop_search: {
    fa: '🛑 توقف جستجو',
    en: '🛑 Stop search',
    ru: '🛑 Остановить поиск',
  },
  btn_chat_next: {
    fa: '⏭ نفر بعدی',
    en: '⏭ Next',
    ru: '⏭ Далее',
  },
  btn_chat_end: {
    fa: '🚪 پایان چت',
    en: '🚪 End chat',
    ru: '🚪 Завершить',
  },
  btn_friend_room_end: {
    fa: '🚪 پایان اتاق بازی',
    en: '🚪 Close game room',
    ru: '🚪 Закрыть комнату',
  },
  btn_chat_fun: {
    fa: '🎮 بازی و سرگرمی',
    en: '🎮 Games & fun',
    ru: '🎮 Игры и развлечения',
  },
  btn_chat_card: {
    fa: '🪪 کارت همچت',
    en: '🪪 Partner card',
    ru: '🪪 Карточка собеседника',
  },
  btn_chat_report_block: {
    fa: '🚩 گزارش / بلاک',
    en: '🚩 Report / Block',
    ru: '🚩 Жалоба / Блок',
  },
  btn_admin_panel: {
    fa: '🛠 پنل مدیریت',
    en: '🛠 Admin panel',
    ru: '🛠 Админ-панель',
  },
  btn_open_webapp: {
    fa: '🌐 باز کردن پنل مدیریتی',
    en: '🌐 Open Admin Mini App',
    ru: '🌐 Открыть админ Mini App',
  },
};

export function monthName(calendar, month, lang = 'fa') {
  const safeLang = lang === 'en' || lang === 'ru' ? lang : 'fa';
  const names = calendar === 'gregorian' ? GREGORIAN_MONTHS[safeLang] : JALALI_MONTHS[safeLang];
  return names?.[Number(month) - 1] ?? String(month ?? '');
}

export function tr(lang, key, vars = {}) {
  const safeLang = lang === 'en' || lang === 'ru' ? lang : 'fa';
  const entry = EXTRA_STRINGS[key] ?? STRINGS[key];
  let template;
  if (!entry) {
    template = key;
  } else if (typeof entry === 'string') {
    template = entry;
  } else {
    template = entry[safeLang] ?? entry.fa ?? entry.en ?? key;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  ));
}

export function genderLabel(gender, lang = 'fa') {
  const safeLang = lang === 'en' || lang === 'ru' ? lang : 'fa';
  return GENDER_LABEL[gender]?.[safeLang] ?? gender;
}
