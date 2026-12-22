// One-time bot setup (commands, descriptions, cached bot username) gated by kv.
import { api, kv } from 'sdk';
import { BOT_SETUP_VERSION, BOT_USERNAME_KV_KEY, WEBAPP_URL_KV_KEY } from './config.js';

const SETUP_DONE_KEY = `setup:done:${BOT_SETUP_VERSION}`;

export async function ensureBotSetup() {
  const done = await kv.get(SETUP_DONE_KEY);
  if (done) return;
  try {
    const me = await api.getMe();
    if (me?.username) {
      await kv.set(BOT_USERNAME_KV_KEY, me.username);
    }
    await api.setMyCommands({
      commands: [
        { command: 'start', description: 'شروع و منوی اصلی' },
        { command: 'search', description: 'شروع گفت‌وگوی ناشناس' },
        { command: 'stop', description: 'توقف جستجو یا پایان چت' },
        { command: 'next', description: 'رفتن به نفر بعدی' },
        { command: 'msg', description: 'ارسال یا دریافت پیام ناشناس' },
        { command: 'link', description: 'دریافت لینک ناشناس' },
        { command: 'friends', description: 'لیست دوستان' },
        { command: 'games', description: 'بازی با دوستان' },
        { command: 'profile', description: 'پروفایل من' },
        { command: 'coins', description: 'کیف پول و فروشگاه' },
        { command: 'bonus', description: 'پاداش روزانه' },
        { command: 'gift', description: 'ارسال هدیه' },
        { command: 'help', description: 'راهنما و قوانین' },
        { command: 'terms', description: 'قوانین و شرایط' },
        { command: 'support', description: 'پشتیبانی عمومی' },
        { command: 'paysupport', description: 'پشتیبانی پرداخت' },
        { command: 'admin', description: 'پنل مدیریت' },
      ],
    });
    const webappUrl = await kv.get(WEBAPP_URL_KV_KEY);
    if (webappUrl && typeof webappUrl === 'string' && webappUrl.startsWith('https://')) {
      await api.setChatMenuButton({
        menu_button: { type: 'web_app', text: 'هم‌چت', web_app: { url: webappUrl } },
      }).catch(() => {});
    }
    await kv.set(SETUP_DONE_KEY, true);
  } catch (e) {
    console.warn('ensureBotSetup skipped:', e?.message);
  }
}
