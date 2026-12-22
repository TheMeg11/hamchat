// Unified curated content banks helper (all modules < 81 KB for V8 isolate efficiency).
import { COMPAT_QUESTIONS } from './compatBank.js';
import { ENTRIES as ASKQ } from './banks/askq.js';
import { ENTRIES as COMMON } from './banks/common.js';
import { ENTRIES as COOP } from './banks/coop.js';
import { ENTRIES as GUESS } from './banks/guess.js';
import { ENTRIES as MOOD } from './banks/mood.js';
import { ENTRIES as TRUTHDARE } from './banks/truthdare.js';

export const BANKS = {
  askq: ASKQ,
  common: COMMON,
  coop: COOP,
  guess: GUESS,
  mood: MOOD,
  truthdare: TRUTHDARE,
};

export function pickRandom(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

export function pickRandomCompatQuestions(count = 5) {
  const pool = [...COMPAT_QUESTIONS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(count, pool.length));
}

export function getCompatQuestion(id) {
  return COMPAT_QUESTIONS[Number(id)] ?? null;
}

export function localizedEntry(entry, lang = 'fa') {
  if (!entry) return '';
  if (typeof entry === 'string') return entry;
  const safe = lang === 'en' || lang === 'ru' ? lang : 'fa';
  return entry[safe] ?? entry.fa ?? entry.en ?? entry.text ?? entry.question ?? entry.prompt ?? JSON.stringify(entry);
}

export function pickIcebreaker(lang = 'fa') {
  const e = pickRandom(ASKQ) ?? pickRandom(COMMON);
  return localizedEntry(e, lang);
}

export function pickWouldYouRather(lang = 'fa') {
  const e = pickRandom(COMMON) ?? pickRandom(ASKQ);
  return localizedEntry(e, lang);
}

export function pickTruthDare(lang = 'fa') {
  const e = pickRandom(TRUTHDARE);
  return localizedEntry(e, lang);
}

export function pickCoopPrompt(lang = 'fa') {
  const e = pickRandom(COOP);
  return localizedEntry(e, lang);
}
