// Profanity word lists (fa, Finglish, en, ru) and false-positive allowlist.
export const FA_WORDS = [
  'کس', 'کص', 'کون', 'کیر', 'جنده', 'حرومزاده', 'حرامزاده',
  'ناموس', 'عوضی', 'هرزه', 'فاحشه', 'لختی', 'سکسی', 'سیکسی',
  'پستون', 'خایه', 'کونده', 'کونی', 'کونت', 'کونش', 'کیرم', 'کیرت', 'کیرش', 'کیری',
  'کصت', 'کصکش', 'کسکش', 'کس‌خل', 'ممه',
];

export const FA_FINGLISH = [
  'kos', 'koon', 'kir', 'jendeh', 'jende', 'kooni', 'koskesh', 'kirie',
  'haramzade', 'namoos', 'avazi', 'faheshe',
];

// Shipped in earlier versions although they are everyday words («شلوغ», «فک کنم»).
export const RETIRED_WORDS = ['شلوق', 'فک', 'sholough', 'khalaf'];

export const EN_WORDS = [
  'fuck', 'fucking', 'bitch', 'asshole', 'cunt', 'motherfucker', 'whore',
  'slut', 'dickhead', 'faggot', 'nigger', 'retard', 'bastard', 'pussy',
];

export const RU_WORDS = [
  'бля', 'блядь', 'хуй', 'хуе', 'пизда', 'пизде', 'ебать', 'еба', 'сука',
  'гандон', 'мудак', 'шлюха', 'пидор', 'заебал', 'херня',
];

export const DEFAULT_ALLOWLIST = ['kun', 'kirsi', 'suka'];

export const DEFAULT_DICTIONARY = [
  ...FA_WORDS.map((word) => ({ word, severity: 'high', action: 'block_and_warn' })),
  ...EN_WORDS.map((word) => ({ word, severity: 'high', action: 'block_and_warn' })),
  ...RU_WORDS.map((word) => ({ word, severity: 'high', action: 'block_and_warn' })),
  ...FA_FINGLISH.map((word) => ({ word, severity: 'medium', action: 'block_and_warn' })),
];
