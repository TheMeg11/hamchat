// Telegram bridge, endpoint calls, formatting and Persian labels.
import { iconSvg } from './icons.js';

export const tg = window.Telegram?.WebApp ?? null;

export const session = { me: null, role: null, permissions: [], badges: {}, revision: 0, botUsername: '' };

export const can = (permission) => session.permissions.includes('*') || session.permissions.includes(permission);
export const isOwner = () => session.role === 'owner';
// Called after every mutation so views further down the stack know to reload.
export const touch = () => { session.revision += 1; };

export const ERRORS = {
  UNAUTHORIZED: 'هویت تلگرام تأیید نشد. پنل را از داخل ربات باز کنید.',
  FORBIDDEN: 'نقش شما به این بخش دسترسی ندارد.',
  OWNER_ONLY: 'این عملیات فقط برای مالک مجاز است.',
  NOT_FOUND: 'مورد پیدا نشد یا قبلاً حذف شده است.',
  USER_NOT_FOUND: 'کاربر پیدا نشد. شناسه عددی تلگرام را وارد کنید.',
  REASON_REQUIRED: 'دلیل را بنویسید (حداقل ۳ حرف).',
  INSUFFICIENT_COINS: 'موجودی کاربر برای این کسر کافی نیست.',
  INVALID_DELTA: 'مقدار سکه باید عددی غیر صفر و حداکثر یک میلیون باشد.',
  INVALID_DAYS: 'تعداد روز معتبر نیست.',
  INVALID_HOURS: 'مدت مسدودی معتبر نیست.',
  TARGET_IS_OWNER: 'این عملیات روی مالک ربات انجام نمی‌شود.',
  LOAD_FAILED: 'نوشتن داده‌ها ناموفق بود و همه‌چیز به قبل برگشت.',
  NOT_EQUAL: 'داده نوشته‌شده با فایل یکی نبود و همه‌چیز به قبل برگشت.',
  PHRASE_MISMATCH: 'عبارت تأیید درست نیست. آن را دقیقاً همان‌طور که نوشته شده وارد کنید.',
  WITHDRAWAL_PENDING: 'این کاربر درخواست برداشت باز دارد. اول آن را تعیین تکلیف کنید.',
  REFUND_OPEN: 'بازگشت Stars این کاربر هنوز تمام نشده است.',
  DELIVERY_OPEN: 'خریدی از این کاربر هنوز تحویل نشده است.',
  ORDER_OPEN: 'یک پرداخت این کاربر همین حالا در جریان است. چند دقیقه بعد دوباره امتحان کنید.',
  DATABASE_HAS_MEMBERS: 'این پایگاه داده کاربر واقعی دارد؛ بازگردانی روی آن ممکن نیست.',
  NOT_STAGING: 'این پایگاه داده برای بازگردانی علامت نخورده است. اینجا فقط بررسی فایل ممکن است.',
  BACKUP_FILES_MISSING: 'فایل‌های پشتیبان پیدا نشد. همه فایل‌ها را برای ربات بفرستید.',
  RESTORE_IN_PROGRESS: 'یک بازگردانی دیگر هنوز تمام نشده است.',
  RESTORE_NOT_READY: 'این مرحله دیگر ممکن نیست. صفحه را تازه کنید.',
  BACKUP_KEY_UNAVAILABLE: 'کلید این پشتیبان نابود شده یا در دسترس نیست.',
  BACKUP_DOWNLOAD_FAILED: 'دریافت فایل از تلگرام ناموفق بود.',
  BACKUP_CHUNKS_REQUIRED: 'یک یا چند فایل این پشتیبان کم است.',
  CHUNK_CHECKSUM_MISMATCH: 'یکی از فایل‌ها آسیب دیده است.',
  CHECKSUM_MISMATCH: 'فایل آسیب دیده است.',
  DECRYPTION_FAILED: 'فایل باز نشد.',
  MALFORMED_JSON: 'فایل اصلی پشتیبان آسیب دیده است.',
  INCOMPLETE_BACKUP: 'این پشتیبان مال نسخه دیگری از ربات است.',
  ROLLBACK_BACKUP_FAILED: 'پشتیبان پیش از شروع ساخته نشد، پس چیزی عوض نشد.',
  INVALID_AMOUNT: 'مبلغ درست نیست.',
  INVALID_DATE: 'تاریخ درست نیست.',
  TARGET_IS_ADMIN: 'فقط مالک می‌تواند این عملیات را روی یک مدیر انجام دهد.',
  RATE_LIMITED: 'تعداد درخواست‌ها زیاد است. یک دقیقه دیگر دوباره تلاش کنید.',
  BOT_BLOCKED: 'کاربر ربات را مسدود کرده است و پیام تحویل نمی‌شود.',
  SEND_FAILED: 'تلگرام پیام را نپذیرفت. دوباره تلاش کنید.',
  NOT_PENDING: 'این مورد قبلاً بررسی شده است.',
  NOT_ACTIVE: 'این گفتگو یا جستجو دیگر فعال نیست.',
  NOT_CANCELLABLE: 'این پخش دیگر قابل لغو نیست.',
  NOT_RETRYABLE: 'این پیام قابل ارسال دوباره نیست.',
  ALREADY_REFUNDED: 'این پرداخت قبلاً بازگشت خورده است.',
  ORDER_REFUNDED: 'سفارش این پرداخت قبلاً بازگشت خورده است.',
  NOT_REFUNDABLE: 'این پرداخت قابل بازگشت نیست.',
  AMBIGUOUS_REFUND: 'نتیجهٔ بازگشت قبلی نامشخص است. برای جلوگیری از پرداخت دوباره، وضعیت را در تراکنش‌های Stars ربات بررسی کنید.',
  REFUND_IN_PROGRESS: 'یک درخواست بازگشت برای این پرداخت در حال انجام است.',
  PAYMENT_NOT_VERIFIABLE: 'اطلاعات این پرداخت کامل نیست و بازگشت خودکار ممکن نیست.',
  TELEGRAM_REFUND_FAILED: 'تلگرام بازگشت را رد کرد. پولی جابه‌جا نشد.',
  REFUND_RECONCILIATION_REQUIRED: 'Stars برگشت داده شد ولی ثبت داخلی کامل نشد. این مورد را دستی بررسی کنید.',
  INVALID_TEXT: 'طول متن مجاز نیست.',
  INVALID_SCHEDULE: 'زمان ارسال باید در آینده باشد.',
  INVALID_MEDIA: 'فایل تصویر معتبر نیست.',
  UPLOAD_FAILED: 'بارگذاری تصویر انجام نشد. تصویر دیگری را امتحان کنید.',
  TOO_LARGE: 'فایل برای نمایش در پنل بزرگ است. آن را به چت خودتان بفرستید.',
  NOT_PREVIEWABLE: 'این نوع فایل در پنل نمایش داده نمی‌شود. آن را به چت خودتان بفرستید.',
  INVALID_FORMAT: 'شناسه فایل معتبر نیست.',
  INVALID_PACKAGE: 'شناسه، سکه و قیمت Stars را درست وارد کنید. شناسه فقط حروف انگلیسی، عدد، - و _ دارد.',
  INVALID_PROMO: 'کد، درصد (۱ تا ۹۰)، سقف استفاده و تاریخ انقضا را بررسی کنید.',
  PROMO_EXISTS: 'این کد تخفیف از قبل وجود دارد.',
  INVALID_ENTRY: 'هر مورد باید ۲ تا ۶۴ حرف باشد؛ حداکثر ۱۰۰ خط.',
  ALREADY_CLOSED: 'این تیکت بسته شده است.',
  RESOLUTION_REQUIRED: 'متن پاسخ را بنویسید (حداکثر ۲۰۰۰ حرف).',
  CONCURRENT_UPDATE: 'مدیر دیگری همین حالا این مورد را تغییر داد. دوباره باز کنید.',
  INVALID_MAX_BYTES: 'سقف حجم باید بین ۱ کیلوبایت تا ۵۰ مگابایت باشد.',
  INVALID_AD_CODE: 'نام لینک باید ۲ تا ۴۰ نویسه باشد: فقط حروف انگلیسی، عدد، - و _.',
  AD_CODE_TAKEN: 'لینکی با این نام از قبل ساخته شده است.',
  AD_CODE_IS_MEMBER_LINK: 'این نام با لینک شخصی یکی از کاربران یکی است. نام دیگری انتخاب کنید.',
  AD_HAS_RESULTS: 'این لینک آمار دارد و حذف نمی‌شود. می‌توانید آن را متوقف کنید.',
  NETWORK: 'ارتباط با سرور برقرار نشد. اینترنت را بررسی کنید و دوباره تلاش کنید.',
};

export class PanelError extends Error {
  constructor(code, fallback) {
    const base = String(code ?? '').split(':')[0];
    const text = base === 'INVALID_CONFIG'
      ? `مقدار «${String(code).split(':')[1] ?? ''}» مجاز نیست.`
      : ERRORS[base] ?? fallback ?? 'خطای پیش‌بینی‌نشده رخ داد. دوباره تلاش کنید.';
    super(text);
    this.code = code;
  }
}

export function callEndpoint(name, input = {}) {
  return new Promise((resolve, reject) => {
    if (!tg?.Serverless?.call) {
      reject(new PanelError('UNAUTHORIZED'));
      return;
    }
    tg.Serverless.call(name, input, (err, result) => {
      if (!err) { resolve(result); return; }
      const code = err.parameters?.code ?? (err.type === 'ENDPOINT_ERROR' ? null : err.type === 'INTERNAL' ? null : 'NETWORK');
      reject(new PanelError(code, err.type === 'ENDPOINT_ERROR' ? err.message : undefined));
    });
  });
}

export function haptic(kind = 'light') {
  const h = tg?.HapticFeedback;
  if (!h || !tg.isVersionAtLeast?.('6.1')) return;
  if (kind === 'success' || kind === 'error' || kind === 'warning') h.notificationOccurred(kind);
  else if (kind === 'select') h.selectionChanged();
  else h.impactOccurred(kind);
}

// ------------------------------------------------------- safe templates ----
class Raw { constructor(value) { this.value = value; } }
export const raw = (value) => new Raw(value);

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);

function part(value) {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (value instanceof Raw) return value.value;
  if (Array.isArray(value)) return value.map(part).join('');
  return esc(value);
}

// Every interpolated value is escaped unless it is itself an html`` fragment.
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i += 1) out += part(values[i]) + strings[i + 1];
  return new Raw(out);
}
export const icon = (name) => raw(iconSvg(name));

// ----------------------------------------------------------- formatting ----
const nf = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
export const num = (value) => nf.format(Number(value ?? 0));
export const compact = (value) => {
  const n = Number(value ?? 0);
  if (Math.abs(n) >= 1e9) return `${nf.format(n / 1e9)} میلیارد`;
  if (Math.abs(n) >= 1e6) return `${nf.format(n / 1e6)} میلیون`;
  return nf.format(n);
};
export const signed = (value) => `${Number(value) > 0 ? '+' : Number(value) < 0 ? '−' : ''}${num(Math.abs(Number(value)))}`;
export const percent = (ratio) => (ratio === null || ratio === undefined ? '—' : `${nf.format(Number(ratio) * 100)}٪`);

export function bytes(value) {
  const n = Number(value ?? 0);
  if (n >= 1048576) return `${nf.format(n / 1048576)} مگابایت`;
  if (n >= 1024) return `${nf.format(n / 1024)} کیلوبایت`;
  return `${nf.format(n)} بایت`;
}

export function toDate(value) {
  if (value === null || value === undefined || value === '' || value === 0) return null;
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date;
}
const dateTimeFormat = new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: 'short', day: 'numeric' });
const dayFormat = new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('fa-IR', { hour: '2-digit', minute: '2-digit' });
export const dateTime = (value) => { const d = toDate(value); return d ? dateTimeFormat.format(d) : '—'; };
export const dateOnly = (value) => { const d = toDate(value); return d ? dateFormat.format(d) : '—'; };
export const dayMonth = (value) => { const d = toDate(value); return d ? dayFormat.format(d) : '—'; };
export const timeOnly = (value) => { const d = toDate(value); return d ? timeFormat.format(d) : ''; };

export function ago(value) {
  const d = toDate(value);
  if (!d) return '—';
  const sec = Math.round((Date.now() - d.getTime()) / 1000);
  if (sec < 0) return dateTime(d);
  if (sec < 60) return 'همین حالا';
  if (sec < 3600) return `${num(Math.floor(sec / 60))} دقیقه پیش`;
  if (sec < 86400) return `${num(Math.floor(sec / 3600))} ساعت پیش`;
  if (sec < 7 * 86400) return `${num(Math.floor(sec / 86400))} روز پیش`;
  return dateFormat.format(d);
}
export function duration(ms) {
  const n = Number(ms ?? 0);
  return n < 1000 ? `${num(n)} میلی‌ثانیه` : `${num(n / 1000)} ثانیه`;
}
export const clip = (value, max = 90) => {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};
// Accepts Persian/Arabic digits and thousands separators typed by the admin.
export function parseNumber(value) {
  const s = String(value ?? '').replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 1776).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 1632)
    .replace(/[٬,\s]/g, '').replace(/[−–]/g, '-').replace(/^\+/, '');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}
export const newOpId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

// --------------------------------------------------------------- labels ----
export const ROLES = { owner: 'مالک', senior_admin: 'مدیر ارشد', moderator: 'ناظر', support: 'پشتیبان' };
export const REASONS = {
  harassment: 'توهین و آزار', sexual: 'محتوای جنسی یا نامناسب', spam: 'اسپم / تبلیغات', contact: 'درخواست پی‌وی / تماس', bad_name: 'نام نامناسب', other: 'سایر موارد',
  profanity: 'فحاشی', url: 'لینک', phone: 'شماره تلفن', email: 'ایمیل', handle: 'آیدی تلگرام', instagram: 'آیدی اینستاگرام',
};
export const reasonText = (key) => REASONS[key] ?? key ?? '—';
export const REPORT_STATUS = {
  pending: ['در انتظار', 'warn'], dismissed: ['رد شده', 'mute'], false_report: ['گزارش فیک', 'mute'], warned: ['اخطار', 'info'], banned: ['مسدود شد', 'bad'],
};
export const TICKET_STATUS = { open: ['باز', 'warn'], answered: ['پاسخ داده شد', 'good'], closed: ['بسته', 'mute'] };
export const WITHDRAW_STATUS = { preparing: ['در حال ثبت', 'info'], pending: ['در انتظار', 'warn'], paid: ['پرداخت شد', 'good'], rejected: ['رد شد', 'bad'] };
export const PAYMENT_STATUS = { succeeded: ['موفق', 'good'], refunded: ['بازگشت خورده', 'mute'], failed: ['ناموفق', 'bad'] };
export const BROADCAST_STATUS = {
  scheduled: ['زمان‌بندی شده', 'info'], queued: ['در صف', 'info'], running: ['در حال ارسال', 'warn'],
  completed: ['پایان یافت', 'good'], cancelled: ['لغو شد', 'mute'], failed: ['نیازمند بررسی', 'bad'],
};
export const REFUND_STATUS = {
  requested: ['ثبت شد', 'info'], approved: ['تأیید شد', 'info'], processing: ['در حال انجام', 'warn'], completed: ['انجام شد', 'good'], failed: ['ناموفق', 'bad'],
};
export const TX_TYPES = {
  admin_adjust: 'تغییر توسط مدیر', registration_bonus: 'هدیه ثبت‌نام', daily_bonus: 'پاداش روزانه', birthday_reward: 'هدیه تولد', referral_reward: 'پاداش دعوت',
  message_cost: 'هزینه پیام', message_refund: 'برگشت هزینه پیام', anon_dm: 'پیام ناشناس', anon_dm_refund: 'برگشت پیام ناشناس',
  gender_filter_cost: 'فیلتر جنسیت', gender_filter_refund: 'برگشت فیلتر جنسیت', reconnect_cost: 'اتصال مجدد', reconnect_refund: 'برگشت اتصال مجدد',
  shop_purchase: 'خرید از فروشگاه', shop_refund: 'برگشت خرید', star_purchase: 'خرید با Stars', star_refund_reversal: 'برگشت خرید Stars', referral_convert: 'تبدیل درآمد دعوت',
  game_entry: 'ورودی بازی', gift_coins_received: 'هدیه دریافتی', gift_visual: 'هدیه تصویری', superadmin_free_coins: 'سکه رایگان مدیر', superadmin_free_gift: 'هدیه رایگان مدیر', commission: 'پورسانت دعوت', reversal: 'برگشت پورسانت', convert: 'تبدیل به سکه',
  gift_benefit: 'هدیه VIP یا پیام بی‌نهایت', daily_question: 'سؤال روز', ad_gift: 'هدیه لینک تبلیغاتی', withdraw: 'برداشت', withdraw_refund: 'برگشت برداشت',
};
export const txText = (key) => TX_TYPES[key] ?? key;
export const MEDIA = {
  text: ['متن', 'message'], photo: ['عکس', 'image'], voice: ['پیام صوتی', 'mic'], video: ['ویدیو', 'film'], document: ['فایل', 'file'], audio: ['موسیقی', 'mic'],
  sticker: ['استیکر', 'sticker'], animation: ['گیف', 'film'], location: ['موقعیت مکانی', 'link'], contact: ['مخاطب', 'user'], video_note: ['پیام ویدیویی', 'film'], poll: ['نظرسنجی', 'chart'],
};
export const END_REASONS = {
  ended: 'پایان گفتگو', user_ended: 'پایان توسط کاربر', idle_timeout: 'بی‌فعالیتی', admin_ended: 'پایان توسط مدیر', banned: 'مسدودسازی کاربر', moderation_ban: 'مسدودی خودکار',
  search_cancelled: 'لغو جستجو', next: 'رفتن به نفر بعد', blocked: 'بلاک', partner_blocked_bot: 'مسدود کردن ربات', partner_unavailable: 'طرف مقابل در دسترس نبود',
};
export const GENDER = { male: 'مرد', female: 'زن', everyone: 'همه' };
export const LANGS = { fa: 'فارسی', en: 'انگلیسی', ru: 'روسی' };

export const AUDIT = {
  'users.banned': 'مسدودسازی کاربر', 'users.unbanned': 'رفع مسدودی', 'users.coins_adjusted': 'تغییر سکه', 'users.benefit_granted': 'اعطای اشتراک',
  'users.benefit_revoked': 'لغو اشتراک', 'users.note_added': 'افزودن یادداشت', 'users.note_removed': 'حذف یادداشت', 'users.tag_added': 'افزودن برچسب',
  'users.tag_removed': 'حذف برچسب', 'users.message_sent': 'ارسال پیام به کاربر', 'users.profile_reset': 'بازنشانی پروفایل', 'users.activity_ended': 'پایان چت کاربر',
  'users.messages_exported': 'خروجی پیام‌های کاربر', 'reports.conversation_viewed': 'مشاهده گفتگوی گزارش', 'reports.dismiss': 'رد گزارش',
  'reports.false_report': 'ثبت گزارش فیک', 'reports.warn': 'اخطار رسمی', 'reports.temp_ban': 'مسدودی ۲۴ ساعته', 'reports.perm_ban': 'مسدودی دائمی',
  'chats.list_viewed': 'باز کردن فهرست گفتگوها', 'chats.conversation_viewed': 'خواندن گفتگو', 'chats.media_viewed': 'مشاهده رسانه', 'chats.ended': 'پایان دادن به گفتگو',
  'chats.dequeued': 'خارج کردن از صف', 'broadcast.created': 'ایجاد پخش همگانی', 'broadcast.cancelled': 'لغو پخش همگانی', 'withdrawals.pay': 'پرداخت برداشت',
  'withdrawals.reject': 'رد برداشت', 'withdrawals.destination_revealed': 'مشاهده شماره حساب', 'payments.refund_requested': 'بازگشت Stars',
  'store.package_upserted': 'ویرایش بسته سکه', 'store.promo_created': 'ایجاد کد تخفیف', 'store.promo_toggled': 'تغییر وضعیت کد تخفیف', 'media.updated': 'تنظیم رسانه',
  'support.resolved': 'پاسخ به تیکت', 'moderation.word_added': 'افزودن کلمه ممنوع', 'moderation.word_removed': 'حذف کلمه ممنوع', 'moderation.phrase_added': 'افزودن عبارت مجاز',
  'moderation.phrase_removed': 'حذف عبارت مجاز', 'admins.added': 'افزودن مدیر', 'admins.updated': 'ویرایش مدیر', 'admins.removed': 'حذف مدیر', 'admins.permissions_updated': 'تغییر دسترسی نقش', 'admins.access_changed': 'تغییر دسترسی مدیر', 'admins.access_reset': 'بازگشت دسترسی مدیر به نقش',
  'ads.created': 'ساخت لینک تبلیغاتی', 'ads.updated': 'ویرایش لینک تبلیغاتی', 'ads.paused': 'توقف لینک تبلیغاتی', 'ads.resumed': 'فعال کردن لینک تبلیغاتی', 'ads.deleted': 'حذف لینک تبلیغاتی', 'ads.spend_added': 'ثبت هزینه تبلیغ', 'ads.spend_voided': 'باطل کردن هزینه تبلیغ',
  'backups.restore_validated': 'بررسی فایل پشتیبان', 'backups.restore_approved': 'تأیید بازگردانی', 'backups.restore_cancelled': 'لغو بازگردانی', 'backups.restore_rolled_back': 'برگرداندن بازگردانی', 'backups.restore_accepted': 'پایان بازگردانی', 'system.staging_marked': 'علامت پایگاه آزمایشی',
  'backups.requested': 'درخواست پشتیبان', 'backups.created': 'ایجاد پشتیبان', 'system.task_started': 'اجرای دستی وظیفه', 'system.message_retried': 'ارسال دوباره پیام', 'system.message_dismissed': 'حذف پیام ناموفق',
  'users.deleted': 'حذف دائمی کاربر', 'users.media_restored': 'نمایش دوباره عکس و ویدیو',
  'moderation.profile_reviewed': 'بررسی پروفایل', 'moderation.spam_cleared': 'صفر کردن امتیاز اسپم', 'payments.issue_resolved': 'بستن مشکل پرداخت', 'access.denied': 'تلاش بدون دسترسی',
  admin_added: 'افزودن مدیر', admin_removed: 'حذف مدیر',
};
export const AUDIT_RESULT = { ok: ['موفق', 'good'], started: ['شروع شد', 'info'], failed: ['ناموفق', 'bad'], denied: ['رد شد', 'warn'] };
// Names of the panel functions whose failed calls are recorded as panel.<name>.
const PANEL_CALLS = {
  updateUser: 'تغییر کاربر', updateSettings: 'تغییر تنظیمات', deleteUser: 'حذف دائمی کاربر', reviewProfile: 'بررسی پروفایل', refundPayment: 'بازگشت Stars', decideWithdrawal: 'رسیدگی به برداشت',
  decideReport: 'رسیدگی به گزارش', createBroadcast: 'پخش همگانی', manageBroadcast: 'پخش همگانی', updateCommerce: 'فروشگاه', manageAdmin: 'مدیران', manageAd: 'تبلیغات', manageChat: 'گفتگو',
  manageSystem: 'سیستم', updateModeration: 'فهرست کلمه‌ها', replySupport: 'پاسخ به تیکت', triggerBackup: 'پشتیبان‌گیری', exportUserMessages: 'خروجی پیام‌ها',
};
const SECTION_NAMES = { economy: 'اقتصاد', growth: 'رشد', matching: 'جفت‌یابی', moderation: 'نظارت', antispam: 'ضد اسپم', app: 'عمومی', privacy: 'حریم خصوصی', backup: 'پشتیبان', store: 'فروشگاه', monetization: 'قیمت‌ها' };
export function auditText(action) {
  if (AUDIT[action]) return AUDIT[action];
  if (action?.startsWith('panel.')) return `انجام نشد: ${PANEL_CALLS[action.slice(6)] ?? action.slice(6)}`;
  const settings = /^settings\.(\w+)_updated$/.exec(action ?? '');
  return settings ? `تغییر تنظیمات ${SECTION_NAMES[settings[1]] ?? settings[1]}` : action;
}
