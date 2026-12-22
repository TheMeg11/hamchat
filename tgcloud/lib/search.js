// Literal multilingual admin search normalization (Persian, Arabic, Latin).
import { toAsciiDigits } from './text.js';

export function normalizeQuery(value) {
  let s = String(value ?? '').normalize('NFKC');
  s = toAsciiDigits(s)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  return s;
}

export function escapeLike(query) {
  return String(query ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}
