// Keyboards: reply keyboards + Telegram Bot API 9.4 colored inline buttons.
// Pure module — zero database or network calls.
import { tr, LANG_NAMES } from './i18n.js';

// Only confirmations, purchases and destructive actions are coloured by default,
// so the coloured buttons in the menus keep standing out.
const DANGER_EXACT = new Set(['chat_end', 'stop_search']);
const DANGER_PARTS = ['reject', 'block', 'adm:ban:', 'frdel_ok:'];
const SUCCESS_EXACT = new Set(['bonus', 'reg_accept']);
const SUCCESS_PARTS = ['confirm', 'accept', 'approve', 'live_ok:', 'fr:ok:'];
const PRIMARY_EXACT = new Set(['chat_next']);
const PRIMARY_PARTS = ['m:recon', 'anon_reply:', 'anon_open:'];

export function buttonStyle(callbackData = '') {
  const data = String(callbackData);
  if (DANGER_EXACT.has(data) || DANGER_PARTS.some((p) => data.includes(p))) return 'danger';
  if (SUCCESS_EXACT.has(data) || SUCCESS_PARTS.some((p) => data.includes(p))) return 'success';
  if (PRIMARY_EXACT.has(data) || PRIMARY_PARTS.some((p) => data.includes(p))) return 'primary';
  return undefined;
}

export function btn(text, callbackData, extra = {}) {
  const b = { text, callback_data: callbackData, ...extra };
  if (!b.style && !b.url && !b.copy_text && !b.web_app) {
    const style = buttonStyle(callbackData);
    if (style) b.style = style;
  }
  return b;
}

export function urlBtn(text, url, style) {
  const b = { text, url };
  if (style) b.style = style;
  return b;
}

export function copyBtn(text, copyText) {
  return { text, copy_text: { text: copyText } };
}

export function webAppBtn(text, url, style = 'primary') {
  return { text, web_app: { url }, style };
}

export function inline(rows) {
  return { inline_keyboard: rows.filter((r) => Array.isArray(r) && r.length > 0) };
}

function rbtn(text, style) {
  return style ? { text, style } : { text };
}

export function homeReplyKeyboard(lang, { isAdmin = false } = {}) {
  const rows = [
    [rbtn(tr(lang, 'btn_search'), 'success')],
    [rbtn(tr(lang, 'btn_anon_hub'), 'primary'), rbtn(tr(lang, 'btn_profile'))],
    [rbtn(tr(lang, 'btn_games_hub')), rbtn(tr(lang, 'btn_friends'))],
    [rbtn(tr(lang, 'btn_coins')), rbtn(tr(lang, 'btn_home_more'))],
  ];
  if (isAdmin) rows.push([rbtn(tr(lang, 'btn_admin'))]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}

// While a search runs, stopping it is the first thing on the keyboard.
export function searchReplyKeyboard(lang) {
  const home = homeReplyKeyboard(lang);
  return { ...home, keyboard: [[rbtn(tr(lang, 'btn_stop_search'), 'danger')], ...home.keyboard.slice(1)] };
}

export function chatReplyKeyboard(lang, { isFriendRoom = false } = {}) {
  if (isFriendRoom) {
    return {
      keyboard: [
        [rbtn(tr(lang, 'btn_rk_fun')), rbtn(tr(lang, 'btn_chat_partner'))],
        [rbtn(tr(lang, 'btn_chat_safety')), rbtn(tr(lang, 'btn_end'), 'danger')],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }
  return {
    keyboard: [
      [rbtn(tr(lang, 'btn_next'), 'primary'), rbtn(tr(lang, 'btn_end'), 'danger')],
      [rbtn(tr(lang, 'btn_rk_fun')), rbtn(tr(lang, 'btn_chat_partner'))],
      [rbtn(tr(lang, 'btn_chat_safety')), rbtn(tr(lang, 'btn_chat_more'))],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

export function languageKeyboard() {
  return inline([
    [
      btn(LANG_NAMES.fa, 'lang:fa'),
      btn(LANG_NAMES.en, 'lang:en'),
      btn(LANG_NAMES.ru, 'lang:ru'),
    ],
  ]);
}

export function matchCardKeyboard(lang, chatId, { liked = false, isFriendRoom = false } = {}) {
  const likeLabel = liked ? '❤️' : '🤍';
  if (isFriendRoom) {
    return inline([
      [btn(likeLabel, `like:${chatId}`), btn(tr(lang, 'btn_end'), 'chat_end')],
    ]);
  }
  return inline([
    [
      btn(likeLabel, `like:${chatId}`),
      btn(tr(lang, 'btn_next'), 'chat_next'),
    ],
    [
      btn(tr(lang, 'btn_end'), 'chat_end'),
      btn(tr(lang, 'btn_chat_safety'), 'chat_report_menu'),
    ],
  ]);
}

// Map reply-keyboard button text in ANY supported language back to an action key.
// Prevents button taps from ever being relayed to a chat partner.
const ACTION_KEYS = [
  ['btn_search', 'search'],
  ['btn_stop_search', 'stop_search'],
  ['btn_anon_hub', 'anon_hub'],
  ['btn_games_hub', 'games_hub'],
  ['btn_friends', 'friends'],
  ['btn_profile', 'profile'],
  ['btn_coins', 'coins'],
  ['btn_home_more', 'home_more'],
  ['btn_admin', 'admin_panel'],
  ['btn_next', 'chat_next'],
  ['btn_end', 'chat_end'],
  ['btn_rk_fun', 'chat_fun'],
  ['btn_chat_partner', 'chat_card'],
  ['btn_chat_safety', 'chat_report_menu'],
  ['btn_chat_more', 'chat_more'],
];

// Labels of earlier versions: Telegram keeps showing an old keyboard until the
// bot sends a new one, so those buttons must keep working.
const LEGACY_LABELS = {
  search: ['🔍 شروع گفت‌وگو', '🔍 Find partner', '🔍 Поиск собеседника'],
  anon_hub: ['💌 Anonymous msg'],
  games_hub: ['🎮 Играть с друзьями'],
  friends: ['👥 لیست دوستان', '👥 Friends list', '👥 Список друзей'],
  profile: ['👤 Profile & settings', '👤 Профиль и настройки'],
  coins: ['👛 کیف پول', '👛 Wallet', '👛 Кошелёк', '🎁 سکه رایگان', '🪙 Free coins', '🪙 Бесплатные монеты'],
  chat_end: ['🚪 پایان گفتگو', '🚪 پایان اتاق بازی', '🚪 Leave the room', '🚪 Выйти из комнаты'],
  chat_fun: ['🎲 بازی و سرگرمی', '🎲 Games & fun', '🎲 Игры и развлечения'],
  chat_card: ['👤 مشخصات هم‌چت', '👤 Анкета собеседника'],
  chat_report_menu: ['🛡 گزارش / بلاک', '🛡 Report / Block', '🛡 Жалоба / Блок'],
};

const LABEL_TO_ACTION = new Map();
for (const [action, labels] of Object.entries(LEGACY_LABELS)) {
  for (const label of labels) LABEL_TO_ACTION.set(label, action);
}
for (const [key, action] of ACTION_KEYS) {
  for (const lang of ['fa', 'en', 'ru']) LABEL_TO_ACTION.set(tr(lang, key).trim(), action);
}

export function actionForLabel(text) {
  if (typeof text !== 'string') return null;
  return LABEL_TO_ACTION.get(text.trim()) ?? null;
}

export function removeKeyboard() {
  return { remove_keyboard: true };
}
