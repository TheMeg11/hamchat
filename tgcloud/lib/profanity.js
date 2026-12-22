// Profanity word lists (fa, Finglish, en, ru) and false-positive allowlist.
export const FA_WORDS = [
  'کس', 'کص', 'کون', 'کیر', 'جنده', 'حرومزاده', 'حرامزاده',
  'ناموس', 'عوضی', 'هرزه', 'فاحشه', 'شلوق', 'لختی', 'سکسی', 'سیکسی',
  'پستون', 'خایه', 'کونده', 'کیرم', 'کصکش', 'کسکش', 'ممه', 'فک',
];

export const FA_FINGLISH = [
  'kos', 'koon', 'kir', 'jendeh', 'jende', 'kooni', 'koskesh', 'kirie',
  'haramzade', 'namoos', 'avazi', 'faheshe', 'sholough', 'khalaf',
];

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
