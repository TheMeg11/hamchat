// Profile themes: Telegram has no colours for messages, so a theme is a frame
// around the profile card. Pure module — no database or network calls.
const line = (edge, stroke, middle) => `${edge} ${stroke} ${middle} ${stroke} ${edge}`;

export const THEMES = {
  ocean: { emoji: '🌊', fa: 'اقیانوس', en: 'Ocean', ru: 'Океан', frame: line('🌊', '～～～', '🐚') },
  garden: { emoji: '🌿', fa: 'باغ', en: 'Garden', ru: 'Сад', frame: line('🌿', '╌╌╌╌', '🌼') },
  blossom: { emoji: '🌸', fa: 'شکوفه', en: 'Blossom', ru: 'Цветение', frame: line('🌸', '┈┈┈┈', '🦋') },
  fire: { emoji: '🔥', fa: 'آتشین', en: 'Fire', ru: 'Огонь', frame: line('🔥', '━━━━', '⚡') },
  galaxy: { emoji: '🌌', fa: 'کهکشان', en: 'Galaxy', ru: 'Галактика', frame: line('🌌', '⋆ ˚ ⋆', '🪐') },
  // Not for sale: comes with VIP.
  royal: { emoji: '👑', fa: 'سلطنتی', en: 'Royal', ru: 'Королевская', frame: line('👑', '━━━━', '💎'), vipOnly: true },
};

export const themeSku = (key) => `theme_${key}`;

export function applyTheme(key, card) {
  const theme = THEMES[key];
  return theme ? `${theme.frame}\n${card}\n${theme.frame}` : card;
}
