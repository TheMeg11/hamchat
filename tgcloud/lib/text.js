// Pure text, HTML escaping, digit conversion, and formatting helpers.
// Safe for V8 isolates (no Node built-ins, no URL/atob globals assumed).

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

const FA_AR_DIGITS = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

export function toAsciiDigits(value) {
  return String(value ?? '').replace(/[۰-۹٠-٩]/g, (ch) => FA_AR_DIGITS[ch] ?? ch);
}

// Numbers in Persian messages use Persian digits.
export function digits(lang, value) {
  const text = String(value ?? '');
  return lang === 'en' || lang === 'ru' ? text : text.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
}

export function formatInt(n) {
  const num = Number(n ?? 0);
  if (!Number.isFinite(num)) return '0';
  return Math.trunc(num).toLocaleString('en-US');
}

export function truncate(text, limit = 60) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > limit ? clean.slice(0, limit) + '…' : clean;
}

export function randomHex(bytes = 8) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function newPublicId() {
  return 'U' + randomHex(4).toUpperCase();
}

// Short code for r…/c… links: 7 characters without look-alikes (0/o, 1/l/i),
// 31^7 = 27.5 billion combinations.
const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export function newLinkCode(length = 7) {
  let out = '';
  while (out.length < length) {
    const bytes = new Uint8Array(length * 2);
    crypto.getRandomValues(bytes);
    // 248 = 8 * 31: larger bytes are dropped so every character is equally likely.
    for (const b of bytes) if (b < 248 && out.length < length) out += CODE_ALPHABET[b % 31];
  }
  return out;
}

export function newToken(bytes = 18) {
  return randomHex(bytes);
}

export function safeJsonParse(raw, fallback = null) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function parseIntStrict(raw) {
  const s = toAsciiDigits(raw).trim();
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

export async function sha256Hex(text) {
  const enc = new TextEncoder().encode(String(text));
  const buf = await crypto.subtle.digest('SHA-256', enc);
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function utf8ByteLength(str) {
  return new TextEncoder().encode(String(str ?? '')).length;
}

export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.trunc(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function nowDate() {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}

export function nowUnixSec() {
  return Math.floor(Date.now() / 1000);
}

export function addSeconds(date, seconds) {
  const base = date instanceof Date ? date.getTime() : Number(date ?? Date.now());
  return new Date(base + seconds * 1000);
}

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'number') {
    return new Date(value > 1e12 ? value : value * 1000);
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function toIso(value) {
  const d = toDate(value);
  return d ? d.toISOString() : null;
}
