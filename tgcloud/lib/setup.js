// One-time bot setup (commands, descriptions, cached bot username) gated by kv.
import { api, kv } from 'sdk';
import { BOT_SETUP_VERSION, BOT_USERNAME_KV_KEY, WEBAPP_URL_KV_KEY, getOwnerIds } from './config.js';

const COMMANDS = [
  ['start', '🏠 منوی اصلی', '🏠 Main menu', '🏠 Главное меню'],
  ['chat', '🎲 چت رندوم', '🎲 Random chat', '🎲 Случайный чат'],
  ['browse', '👀 دیدن پروفایل‌ها', '👀 Browse profiles', '👀 Смотреть профили'],
  ['link', '💌 لینک ناشناس من', '💌 My anonymous link', '💌 Моя анонимная ссылка'],
  ['profile', '👤 پروفایل من', '👤 My profile', '👤 Мой профиль'],
  ['coins', '🪙 سکه‌ها', '🪙 Coins', '🪙 Монеты'],
  ['help', '🆘 راهنما و پشتیبانی', '🆘 Help and support', '🆘 Помощь и поддержка'],
];

export const MENU_COMMANDS = Object.fromEntries(['fa', 'en', 'ru'].map((lang, i) => [
  lang, COMMANDS.map(([command, ...texts]) => ({ command, description: texts[i] })),
]));

const SETUP_DONE_KEY = `setup:done:${BOT_SETUP_VERSION}`;

export async function ensureBotSetup() {
  const done = await kv.get(SETUP_DONE_KEY);
  if (done) return;
  try {
    const me = await api.getMe();
    if (me?.username) {
      await kv.set(BOT_USERNAME_KV_KEY, me.username);
    }
    // Persian is the default; /admin stays out of the list on purpose and still
    // works for admins, as do the older commands when typed.
    for (const [lang, commands] of Object.entries(MENU_COMMANDS)) {
      await api.setMyCommands({ commands, ...(lang === 'fa' ? {} : { language_code: lang }) });
    }
    const webappUrl = await kv.get(WEBAPP_URL_KV_KEY);
    // Members see the command menu; only owners get the panel button there.
    await api.setChatMenuButton({ menu_button: { type: 'commands' } }).catch(() => {});
    if (typeof webappUrl === 'string' && webappUrl.startsWith('https://')) {
      for (const ownerId of await getOwnerIds()) {
        await api.setChatMenuButton({
          chat_id: ownerId, menu_button: { type: 'web_app', text: 'پنل مدیریت', web_app: { url: webappUrl } },
        }).catch(() => {});
      }
    }
    await kv.set(SETUP_DONE_KEY, true);
  } catch (e) {
    console.warn('ensureBotSetup skipped:', e?.message);
  }
}
