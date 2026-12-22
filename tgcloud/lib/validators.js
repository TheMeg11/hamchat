// Financial and input validators (pure JS, no external dependencies).
import { toAsciiDigits } from './text.js';

export function luhnCheck(cardDigits) {
  const digits = toAsciiDigits(cardDigits).replace(/[\s-]/g, '');
  if (!/^\d{16}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function validateIranIban(raw) {
  const cleaned = toAsciiDigits(raw).replace(/\s+/g, '').toUpperCase();
  const iban = cleaned.startsWith('IR') ? cleaned : `IR${cleaned}`;
  if (!/^IR\d{24}$/.test(iban)) return null;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const ch = rearranged[i];
    const val = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (let j = 0; j < val.length; j++) {
      remainder = (remainder * 10 + (val.charCodeAt(j) - 48)) % 97;
    }
  }
  return remainder === 1 ? iban : null;
}

export function parseDestination(raw) {
  const s = toAsciiDigits(raw).trim();
  const compact = s.replace(/[\s-]/g, '');
  if (/^\d{16}$/.test(compact) && luhnCheck(compact)) {
    return {
      type: 'card',
      full: compact,
      masked: `${compact.slice(0, 6)}******${compact.slice(-4)}`,
    };
  }
  const iban = validateIranIban(s);
  if (iban) {
    return {
      type: 'iban',
      full: iban,
      masked: `${iban.slice(0, 6)}****************${iban.slice(-4)}`,
    };
  }
  return null;
}

export function looksLikeFileId(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (s.startsWith('/') || s.length < 24 || s.length > 400) return false;
  return /^[A-Za-z0-9_\-+=/]+$/.test(s);
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function normalizeDisplayName(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

export function normalizeBio(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function normalizePromoCode(raw) {
  return toAsciiDigits(raw).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
}
