// Trilingual UI strings (fa default, en, ru) — Telegram-only.
export const STRINGS = {
  "birth_gregorian": {
    "fa": "🌍 میلادی",
    "en": "🌍 Gregorian",
    "ru": "🌍 Григорианская"
  },
  "birth_jalali": {
    "fa": "🌙 شمسی",
    "en": "🌙 Jalali (Solar Hijri)",
    "ru": "🌙 Солнечная хиджра"
  },
  "birth_year_newer": {
    "fa": "▶️ سال‌های جدیدتر",
    "en": "▶️ Newer years",
    "ru": "▶️ Младшие годы"
  },
  "birth_year_older": {
    "fa": "◀️ سال‌های قدیمی‌تر",
    "en": "◀️ Older years",
    "ru": "◀️ Старшие годы"
  },
  "btn_admin": {
    "fa": "🛡 پنل مدیریت",
    "en": "🛡 Admin panel",
    "ru": "🛡 Панель админа"
  },
  "file_lookup_failed": {
    "fa": "❌ این شناسه قابل بازیابی نیست.\n\nبه نظر می‌رسد file_id باشد، ولی ربات تلگرام آن را نمی‌شناسد (منقضی، حذف شده یا متعلق به ربات دیگری است).\n\n💡 شناسهٔ کامل را از پنل وب کپی کن و همین‌جا بفرست — نیازی به دستور نیست.",
    "en": "❌ This id cannot be resolved.\n\nIt looks like a file_id, but neither bot recognizes it (expired, deleted or owned by another bot).\n\n💡 Copy the full id from the web panel and paste it right here — no command needed.",
    "ru": "❌ Не удалось получить файл.\n\nПохоже на file_id, но ни один бот его не знает (истёк, удалён или принадлежит другому боту).\n\n💡 Скопируйте полный id из веб-панели и вставьте сюда — команда не нужна."
  },
  "file_lookup_found": {
    "fa": "🔍 شناسه پیدا شد\nنوع: {kind}\nحجم: {size}\n\n{file_id}",
    "en": "🔍 file_id resolved\nType: {kind}\nSize: {size}\n\n{file_id}",
    "ru": "🔍 file_id найден\nТип: {kind}\nРазмер: {size}\n\n{file_id}"
  },
  "msg_rejected_media_big": {
    "fa": "⚠️ این فایل خیلی بزرگه (حداکثر ۲۰ مگابایت).",
    "en": "🚫📦 File is too large (max 20 MB)",
    "ru": "🚫📦 Файл слишком большой (макс. 20 МБ)"
  },
  "pay_unavailable": {
    "fa": "⭐ خرید با Stars فعلاً خاموشه. بعداً دوباره سر بزن یا از /support بپرس.",
    "en": "🔌💳 Telegram Stars payments are currently disabled.\n⏳ Please try again later or contact support 🙏",
    "ru": "🔌💳 Оплата Telegram Stars сейчас отключена.\n⏳ Попробуйте позже или напишите в поддержку 🙏"
  },
  "birthday_confirm": {
    "fa": "✅ درسته",
    "en": "✅ Confirm birthday",
    "ru": "✅ Подтвердить дату рождения"
  },
  "birthday_select_year": {
    "fa": "🔢 سال تولدت رو انتخاب کن",
    "en": "🔢 Select your birth year",
    "ru": "🔢 Выберите год рождения"
  },
  "birthday_select_month": {
    "fa": "📆 ماه تولدت رو انتخاب کن",
    "en": "📆 Select your birth month",
    "ru": "📆 Выберите месяц рождения"
  },
  "birthday_select_day": {
    "fa": "📅 روز تولدت رو انتخاب کن",
    "en": "📅 Select your birth day",
    "ru": "📅 Выберите день рождения"
  },
  "birthday_confirm_prompt": {
    "fa": "🎂 تاریخ تولدت: {date}\nدرسته؟",
    "en": "🎂 Birthday: {date}\nPlease check it before confirming.",
    "ru": "🎂 Дата рождения: {date}\nПроверьте её перед подтверждением."
  },
  "birthday_restart": {
    "fa": "🔄 از اول انتخاب می‌کنم",
    "en": "🔄 Choose birthday again",
    "ru": "🔄 Выбрать дату заново"
  },
  "birthday_expired": {
    "fa": "⌛ خیلی طول کشید. از اول انتخاب کن.",
    "en": "This selection expired. Please choose your birthday again.",
    "ru": "Этот выбор истёк. Выберите дату рождения заново."
  },
  "birthday_invalid": {
    "fa": "⚠️ این تاریخ درست نیست. دوباره انتخاب کن.",
    "en": "The selected date is invalid. Please check the day and month again.",
    "ru": "Выбранная дата недействительна. Проверьте день и месяц."
  },
  "birthday_future": {
    "fa": "⚠️ تاریخ تولد نمی‌تونه در آینده باشه.",
    "en": "Your birthday cannot be in the future.",
    "ru": "Дата рождения не может быть в будущем."
  },
  "birthday_age_too_old": {
    "fa": "⛔ سن بیشتر از {maxAge} سال قبول نمی‌شه.",
    "en": "The maximum eligible age is {maxAge} years.",
    "ru": "Максимальный допустимый возраст — {maxAge} лет."
  },
  "private_room_opened": {
    "fa": "🎮 اتاق بازی خصوصی باز شد!",
    "en": "Private game room opened!",
    "ru": "Открыта игровая комната!"
  },
  "payment_review": {
    "fa": "⚠️ پولت رسید ولی باید بررسیش کنیم. از /paysupport بهمون خبر بده.",
    "en": "Payment received but needs support review. Use /paysupport.",
    "ru": "Платёж получен, но требует проверки поддержки. Используйте /paysupport."
  },
  "payment_invalid": {
    "fa": "⚠️ این پرداخت درست ثبت نشد. دوباره امتحان کن یا /paysupport رو بزن.",
    "en": "Payment data is invalid. Try again or open /paysupport.",
    "ru": "Данные платежа недействительны. Попробуйте ещё раз или откройте /paysupport."
  }
};
