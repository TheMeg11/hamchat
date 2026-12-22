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
const SEPARATOR_RE = /[^\p{L}\p{N}_]+/gu;
const NON_WORD_RE = /[^\p{L}\p{N}_]/gu;
const REPEAT_RE = /(.)\1{2,}/g;

const URL_RE = /(?:https?:\/\/|www\.)\S+/i;
const TG_LINK_RE = /\b(?:t\.me|telegram\.me)\/\S+/i;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.\w{2,}\b/i;
const HANDLE_RE = /(?<![\w.])@[A-Za-z0-9_]{4,}/;
const PHONE_RE = /\+?\d[\d\s\-()]{8,16}\d/g;
const PHONE_STRICT_RE = /^(?:\+?98|0)?9\d{9}$/;
const IG_RE = /\b(?:instagram|insta|اینستاگرام|اینستا)\s*[:\-]?\s*[A-Za-z0-9._]{3,}/i;

const SHORT_FA_WORDS = ['کس', 'کص', 'کیر', 'کون'];

export function normalize(text) {
  let t = toAsciiDigits(String(text ?? '')).toLowerCase();
  let mapped = '';
  for (let i = 0; i < t.length; i++) {
    mapped += CHAR_MAP[t[i]] ?? t[i];
  }
  return mapped.replace(DIACRITICS_RE, '').replace(REPEAT_RE, '$1$1');
}

export function tokens(text) {
  return normalize(text).split(SEPARATOR_RE).filter(Boolean);
}

// Fast LCS-based similarity ratio (matching Python's SequenceMatcher.ratio behavior)
function similarityRatio(a, b) {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  // Use simple DP over small strings (profanity tokens are short)
  if (m > 40 || n > 40) return 0;
  const prev = new Uint16Array(n + 1);
  const curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a.charCodeAt(i - 1) === b.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = prev[j] > curr[j - 1] ? prev[j] : curr[j - 1];
      }
    }
    prev.set(curr);
    curr.fill(0);
  }
  return (2 * prev[n]) / (m + n);
}

export function checkProfanity(text, dictionary = DEFAULT_DICTIONARY, allowlist = DEFAULT_ALLOWLIST) {
  const toks = tokens(text);
  const tokSet = new Set(toks);
  const allow = new Set();
  for (const a of allowlist) {
    if (!a) continue;
    const na = normalize(a);
    allow.add(na);
    allow.add(na.replace(/\s+/g, ''));
  }
  const joined = toks.join('');
  const compact = normalize(text).replace(NON_WORD_RE, '');

  for (const entry of dictionary) {
    const rawWord = typeof entry === 'string' ? entry : entry.word;
    const w = normalize(rawWord);
    if (!w || allow.has(w)) continue;
    if (tokSet.has(w)) {
      return { ok: false, reason: 'profanity', matched: w };
    }
    if (w.length >= 4 && joined.includes(w)) {
      for (const tok of toks) {
        if (tok.includes(w) && !allow.has(tok)) {
          return { ok: false, reason: 'profanity', matched: w };
        }
      }
      return { ok: false, reason: 'profanity', matched: w };
    }
    if (compact.length >= 2 && w === compact) {
      return { ok: false, reason: 'profanity', matched: w };
    }
    if (compact.length >= 3 && w.length >= 4) {
      if (w.length === compact.length + 1) {
        for (let i = 1; i < w.length; i++) {
          if (w.slice(0, i) + w.slice(i + 1) === compact) {
            return { ok: false, reason: 'profanity', matched: w };
          }
        }
      }
      if (w.length === compact.length + 2 && w.length >= 5) {
        for (let i = 1; i < w.length - 1; i++) {
          for (let j = i + 1; j < w.length; j++) {
            if (w.slice(0, i) + w.slice(i + 1, j) + w.slice(j + 1) === compact) {
              return { ok: false, reason: 'profanity', matched: w };
            }
          }
        }
      }
      if (w.slice(0, 2) === compact.slice(0, 2) && similarityRatio(w, compact) >= 0.6) {
        return { ok: false, reason: 'profanity', matched: w };
      }
    }
    if (compact.length === 2) {
      for (const sw of SHORT_FA_WORDS) {
        if (sw[0] === compact[0] && similarityRatio(sw, compact) >= 0.5) {
          return { ok: false, reason: 'profanity', matched: sw };
        }
      }
    }
  }
  return { ok: true, reason: null, matched: null };
}

export function checkDisplayName(name, dictionary = DEFAULT_DICTIONARY, allowlist = DEFAULT_ALLOWLIST) {
  const toks = tokens(name);
  const allow = new Set(allowlist.filter(Boolean).map((a) => normalize(a)));
  const compact = normalize(name).replace(NON_WORD_RE, '');
  for (const entry of dictionary) {
    const rawWord = typeof entry === 'string' ? entry : entry.word;
    const w = normalize(rawWord);
    if (!w || allow.has(w)) continue;
    if (toks.includes(w)) return { ok: false, reason: 'profanity', matched: w };
    if (compact && w === compact) return { ok: false, reason: 'profanity', matched: w };
    if (w.length >= 4) {
      for (const tok of toks) {
        if (tok.includes(w) && !allow.has(tok)) {
          return { ok: false, reason: 'profanity', matched: w };
        }
      }
    }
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
