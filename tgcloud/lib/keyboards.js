// Keyboards: reply keyboards + Telegram Bot API 9.4 colored inline buttons.
// Pure module — zero database or network calls.
import { tr, LANG_NAMES } from './i18n.js';

const DANGER_EXACT = new Set(['chat_end', 'chat_block', 'chat_report', 'stop_search', 'chat_safety', 'fr_end']);
const DANGER_PARTS = ['cancel', 'reject', 'block', 'delete', 'frdel_', 'anon_report', '_ban', 'rp:false'];
const SUCCESS_EXACT = new Set(['chat_gift', 'bonus', 'm:coins', 'bage_ok', 'wallet', 'store', 'reg_accept']);
const SUCCESS_PARTS = ['buy', 'pay', 'confirm', 'accept', 'approve', 'claim', 'custom_coins', 'gift_', 'rw:convert', 'adm_bcf_fwd'];
const PRIMARY_EXACT = new Set([
  'search', 'chat_next', 'chat_fun', 'gh:home', 'm:fun', 'chat_more',
  'home_more', 'anon_reply', 'chat_back', 'chat_icebreaker', 'chat_wyr',
  'chat_compat', 'chat_addfriend', 'quick_connect', 'adm_bcf_copy', 'search_any',
]);
const PRIMARY_PARTS = ['m:recon', 'frdm_', 'gi:', 'gh:pick:', 'like:'];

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

export function homeReplyKeyboard(lang, { searching = false, isAdmin = false } = {}) {
  const rows = searching
    ? [
      [rbtn(tr(lang, 'btn_stop_search'), 'danger'), rbtn(tr(lang, 'btn_anon_dm_home'))],
      [rbtn(tr(lang, 'btn_games_hub')), rbtn(tr(lang, 'btn_friends'))],
      [rbtn(tr(lang, 'btn_profile')), rbtn(tr(lang, 'btn_more'))],
    ]
    : [
      [rbtn(tr(lang, 'btn_search'), 'primary'), rbtn(tr(lang, 'btn_anon_dm_home'))],
      [rbtn(tr(lang, 'btn_games_hub')), rbtn(tr(lang, 'btn_friends'))],
      [rbtn(tr(lang, 'btn_profile')), rbtn(tr(lang, 'btn_coins'), 'success')],
      [rbtn(tr(lang, 'btn_free_coins'), 'success'), rbtn(tr(lang, 'btn_more'))],
    ];
  if (isAdmin) {
    rows.push([rbtn(tr(lang, 'btn_admin_panel'))]);
  }
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}

export function chatReplyKeyboard(lang, { isFriendRoom = false } = {}) {
  if (isFriendRoom) {
    return {
      keyboard: [
        [rbtn(tr(lang, 'btn_chat_fun')), rbtn(tr(lang, 'btn_chat_card'))],
        [rbtn(tr(lang, 'btn_friend_room_end'), 'danger')],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }
  return {
    keyboard: [
      [rbtn(tr(lang, 'btn_chat_next'), 'primary'), rbtn(tr(lang, 'btn_chat_end'), 'danger')],
      [rbtn(tr(lang, 'btn_chat_fun')), rbtn(tr(lang, 'btn_chat_card'))],
      [rbtn(tr(lang, 'btn_chat_report_block'), 'danger'), rbtn(tr(lang, 'btn_chat_more'))],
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
      [btn(likeLabel, `like:${chatId}`), btn(tr(lang, 'btn_friend_room_end'), 'chat_end')],
    ]);
  }
  return inline([
    [
      btn(likeLabel, `like:${chatId}`),
      btn(tr(lang, 'btn_chat_next'), 'chat_next'),
    ],
    [
      btn(tr(lang, 'btn_chat_end'), 'chat_end'),
      btn(tr(lang, 'btn_chat_report_block'), 'chat_report_menu'),
    ],
  ]);
}

// Map reply-keyboard button text in ANY supported language back to an action key.
// Prevents button taps from ever being relayed to a chat partner.
const ACTION_KEYS = [
  ['btn_search', 'search'],
  ['btn_stop_search', 'stop_search'],
  ['btn_anon_dm_home', 'anon_hub'],
  ['btn_games_hub', 'games_hub'],
  ['btn_friends', 'friends'],
  ['btn_profile', 'profile'],
  ['btn_coins', 'coins'],
  ['btn_free_coins', 'free_coins'],
  ['btn_more', 'home_more'],
  ['btn_admin_panel', 'admin_panel'],
  ['btn_chat_next', 'chat_next'],
  ['btn_chat_end', 'chat_end'],
  ['btn_friend_room_end', 'chat_end'],
  ['btn_chat_fun', 'chat_fun'],
  ['btn_chat_card', 'chat_card'],
  ['btn_chat_report_block', 'chat_report_menu'],
  ['btn_chat_more', 'chat_more'],
];

const LABEL_TO_ACTION = new Map();
for (const [key, action] of ACTION_KEYS) {
  for (const lang of ['fa', 'en', 'ru']) {
    LABEL_TO_ACTION.set(tr(lang, key).trim(), action);
  }
}

export function actionForLabel(text) {
  if (typeof text !== 'string') return null;
  return LABEL_TO_ACTION.get(text.trim()) ?? null;
}

export function removeKeyboard() {
  return { remove_keyboard: true };
}
