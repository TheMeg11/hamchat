// Multilingual profanity + contact-information moderation filter.
import { DEFAULT_ALLOWLIST, DEFAULT_DICTIONARY } from './profanity.js';
import { toAsciiDigits } from './text.js';

const CHAR_MAP = {
  'ي': 'ی', 'ك': 'ک', 'ة': 'ه', 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ؤ': 'و',
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b',
  '@': 'a', '$': 's', '!': 'i', '€': 'e', '£': 'l',
  // Cyrillic & fullwidth homoglyphs
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x',
  'і': 'i', 'ј': 'j', 'һ': 'h', 'ԁ': 'd', 'ѕ': 's', 'ⅼ': 'l',
  'ａ': 'a', 'ｂ': 'b', 'ｃ': 'c', 'ｅ': 'e', 'ｏ': 'o', 'ｓ': 's', 'ｔ': 't',
};

const DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640\u200B-\u200F\u2060\uFEFF]/g;
const SEPARATOR_RE = /[^\p{L}\p{N}]+/gu;
const REPEAT_RE = /(.)\1{2,}/g;

const URL_RE = /(?:https?:\/\/|www\.)\S+/i;
const TG_LINK_RE = /\b(?:t\.me|telegram\.me)\/\S+/i;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.\w{2,}\b/i;
const HANDLE_RE = /(?<![\w.])@[A-Za-z0-9_]{4,}/;
const PHONE_RE = /\+?\d[\d\s\-()]{8,16}\d/g;
const PHONE_STRICT_RE = /^(?:\+?98|0)?9\d{9}$/;
const IG_RE = /(?<![\p{L}\p{N}])(?:instagram|insta|اینستاگرام|اینستا)(?:م|ی من)?\s*[:\-]?\s*[A-Za-z0-9._]{3,}/iu;

// «کس» also means "person": «هر کس»، «کس دیگه‌ای». Only these neighbours clear it.
const PERSON_WORD = 'کس';
const PERSON_BEFORE = new Set(['هر', 'هیچ', 'یک', 'یه', 'چه', 'همه', 'اون', 'ان', 'این', 'تنها', 'کدوم', 'کدام']);
const PERSON_AFTER = /^(?:دیگ|خاص|که|ی|نیست|هست|نبود|بود|ندار|رو|را)/;
const PERSON_NEVER_AFTER = /^(?:کش|خل|شعر|لیس|مادر|خواهر|نن|عمه|خار|مغز|پاره)/;

export function normalize(text) {
  let t = toAsciiDigits(String(text ?? '')).toLowerCase();
  let mapped = '';
  for (let i = 0; i < t.length; i++) {
    mapped += CHAR_MAP[t[i]] ?? t[i];
  }
  return mapped.replace(DIACRITICS_RE, '').replace(REPEAT_RE, '$1$1');
}

// Finds listed words without guessing: a whole word, a word inside a longer one
// (four letters or more), a word split over two («کس کش») and a word spelled out
// with separators («f.u.c.k»). Look-alike guessing used to block «کی» and «کم».
export function checkProfanity(text, dictionary = DEFAULT_DICTIONARY, allowlist = DEFAULT_ALLOWLIST) {
  const words = normalize(text).split(/\s+/).flatMap((chunk) => {
    const parts = chunk.split(SEPARATOR_RE).filter(Boolean);
    const joined = parts.join('');
    // «f.u.c.k» and «کی.ر» count as one word; «سلام.خوبی» stays two.
    return parts.length > 1 && (joined.length <= 4 || parts.every((part) => part.length === 1)) ? [joined] : parts;
  });
  if (!words.length) return { ok: true, reason: null, matched: null };
  const spelled = words.every((word) => word.length === 1) ? words.join('') : null;
  const stretched = /(.)\1{2,}/u.test(toAsciiDigits(String(text)).toLowerCase());
  const squeeze = (word) => word.replace(/(.)\1+/gu, '$1');
  const allow = new Set(allowlist.filter(Boolean).map((phrase) => normalize(phrase).replace(SEPARATOR_RE, '')));
  const isPerson = (i) => !PERSON_NEVER_AFTER.test(words[i + 1] ?? '')
    && (PERSON_BEFORE.has(words[i - 1]) || PERSON_AFTER.test(words[i + 1] ?? ''));

  for (const entry of dictionary) {
    const word = normalize(typeof entry === 'string' ? entry : entry.word).replace(SEPARATOR_RE, '');
    if (!word || allow.has(word)) continue;
    const hit = spelled === word || words.some((token, i) => {
      if (allow.has(token)) return false;
      if (token === word) return !(word === PERSON_WORD && isPerson(i));
      if (word.length >= 4 && token.includes(word)) return true;
      if (word.length >= 5 && token + (words[i + 1] ?? '') === word) return true;
      return stretched && token.length > 2 && /(.)\1/u.test(token) && squeeze(token) === squeeze(word);
    });
    if (hit) return { ok: false, reason: 'profanity', matched: word };
  }
  return { ok: true, reason: null, matched: null };
}

export function checkContact(text, config = {}) {
  const s = toAsciiDigits(String(text ?? ''));
  if (config.blockUrls !== false) {
    if (URL_RE.test(s) || TG_LINK_RE.test(s)) {
      return { ok: false, reason: 'url', matched: 'url' };
    }
  }
  if (EMAIL_RE.test(s)) {
    return { ok: false, reason: 'email', matched: 'email' };
  }
  if (config.blockPhoneNumbers !== false) {
    PHONE_RE.lastIndex = 0;
    let m;
    while ((m = PHONE_RE.exec(s)) !== null) {
      const normalized = m[0].replace(/[^\d+]/g, '');
      if (PHONE_STRICT_RE.test(normalized)) {
        return { ok: false, reason: 'phone', matched: 'phone' };
      }
    }
  }
  if (config.blockTelegramHandles !== false || config.blockInstagramIds !== false) {
    if (HANDLE_RE.test(s)) {
      return { ok: false, reason: 'handle', matched: 'handle' };
    }
  }
  if (config.blockInstagramIds !== false && IG_RE.test(s)) {
    return { ok: false, reason: 'instagram', matched: 'instagram' };
  }
  return { ok: true, reason: null, matched: null };
}

export function moderateText(text, config = {}, dictionary = DEFAULT_DICTIONARY, allowlist = DEFAULT_ALLOWLIST) {
  if (!text) return { ok: true, reason: null, matched: null };
  const prof = checkProfanity(text, dictionary, allowlist);
  if (!prof.ok) return prof;
  const contact = checkContact(text, config);
  if (!contact.ok) return contact;
  return { ok: true, reason: null, matched: null };
}

export function sanitizeSnippet(text, limit = 60) {
  const snippet = String(text ?? '').replace(/\s+/g, ' ').trim();
  return snippet.length > limit ? snippet.slice(0, limit) + '…' : snippet;
}
