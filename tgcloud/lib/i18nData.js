// Trilingual UI strings (fa default, en, ru) — Telegram-only.
export const STRINGS = {
  "accept": {
    "fa": "✅ قوانین رو می‌پذیرم",
    "en": "✅ I accept the rules",
    "ru": "✅ Принимаю правила"
  },
  "accept_rules": {
    "fa": "📖 لطفاً قوانین بالا رو با دقت بخون ⏳\nبرای ادامه باید قبولشون کنی ✅",
    "en": "📖 Please read the rules above carefully ⏳\nYou must accept them to continue ✅",
    "ru": "📖 Внимательно прочитайте правила выше ⏳\nДля продолжения их нужно принять ✅"
  },
  "addfriend_confirm_ask": {
    "fa": "آیا مطمئنی میخوای همچت {name} رو به دوستانت اضافه کنی؟",
    "en": "Do you really want to add {name} to your friends?",
    "ru": "Вы точно хотите добавить {name} в друзья?"
  },
  "admin_ban_notice": {
    "fa": "⛔ دسترسی حسابت توسط مدیریت به دلیل «{reason}» محدود شد.",
    "en": "⛔ Your account was restricted by the administration: \"{reason}\".",
    "ru": "⛔ Аккаунт ограничен администрацией: «{reason}»."
  },
  "admin_coins_deduct": {
    "fa": "🪙⚠️ مدیریت {amount} سکه از کیف پولت کم کرد.\n\n📝 دلیل: {reason}\n💰 موجودی فعلی: {balance} سکه",
    "en": "🪙⚠️ The administration deducted {amount} coins from your wallet.\n\n📝 Reason: {reason}\n💰 Current balance: {balance} coins",
    "ru": "🪙⚠️ Администрация списала {amount} монет.\n\n📝 Причина: {reason}\n💰 Баланс: {balance}"
  },
  "admin_coins_grant": {
    "fa": "🪙🎉 مدیریت {amount} سکه به کیف پولت اضافه کرد!\n\n📝 دلیل: {reason}\n💰 موجودی فعلی: {balance} سکه",
    "en": "🪙🎉 The administration added {amount} coins to your wallet!\n\n📝 Reason: {reason}\n💰 Current balance: {balance} coins",
    "ru": "🪙🎉 Администрация добавила {amount} монет!\n\n📝 Причина: {reason}\n💰 Баланс: {balance}"
  },
  "admin_direct_notice": {
    "fa": "📩🛡 پیام از طرف مدیریت هم‌چت:\n\n{body}",
    "en": "📩🛡 Message from HamChat Administration:\n\n{body}",
    "ru": "📩🛡 Сообщение от администрации HamChat:\n\n{body}"
  },
  "admin_support_reply": {
    "fa": "💬 پاسخ پشتیبانی ({ticket}):\n\n{body}",
    "en": "💬 Support reply ({ticket}):\n\n{body}",
    "ru": "💬 Ответ поддержки ({ticket}):\n\n{body}"
  },
  "admin_unban_notice": {
    "fa": "✅😊 محدودیت حسابت با تصمیم مدیریت برداشته شد!\n🌟 خوش برگشتی — می‌تونی دوباره هم‌چت پیدا کنی.",
    "en": "✅😊 The restriction on your account was lifted by the administration!\n🌟 Welcome back — you can find chat partners again.",
    "ru": "✅😊 Ограничение снято администрацией!\n🌟 С возвращением!"
  },
  "age_confirm_no": {
    "fa": "🔄 نه، اصلاح می‌کنم",
    "en": "🔄 No, let me fix it",
    "ru": "🔄 Нет, исправить"
  },
  "age_confirm_q": {
    "fa": "🎂🔢 سن شما {age} سال است، صحیح است؟",
    "en": "🎂🔢 You are {age} years old — is that correct?",
    "ru": "🎂🔢 Вам {age} лет — всё верно?"
  },
  "age_confirm_yes": {
    "fa": "✅ بله، صحیح است",
    "en": "✅ Yes, correct",
    "ru": "✅ Да, верно"
  },
  "alert_backup_fail": {
    "fa": "🚨 پشتیبان‌گیری شبانه کامل نشد: {detail}\n⚠️ داده‌ها بدون نسخه پشتیبان ماندند — از پنل، پشتیبان دستی بگیر.",
    "en": "🚨 Nightly backup failed: {detail}\n⚠️ Data left without a backup — take one manually from the panel.",
    "ru": "🚨 Ночной бэкап не удался: {detail}\n⚠️ Сделайте бэкап вручную."
  },
  "alert_poll_down": {
    "fa": "🚨 هشدار پایداری: دریافت آپدیت‌های {platform} بیش از {minutes} دقیقه است ناموفق بوده.\nآخرین خطا: {error}\nربات ممکنه پیام‌های کاربران را از دست بدهد — لاگ Railway را بررسی کن.",
    "en": "🚨 Stability alert: {platform} updates have failed for over {minutes} minutes.\nLast error: {error}\nThe bot may be losing user messages — check the Railway logs.",
    "ru": "🚨 Алерт: обновления {platform} не приходят {minutes} минут.\nОшибка: {error}"
  },
  "alert_scheduler": {
    "fa": "🚨 خطای زمان‌بند ربات: {error}",
    "en": "🚨 Bot scheduler error: {error}",
    "ru": "🚨 Ошибка планировщика: {error}"
  },
  "alert_webhook": {
    "fa": "🚨 هشدار وب‌هوک {platform}: {detail}\nمانده در صف: {pending}",
    "en": "🚨 {platform} webhook alert: {detail}\nPending updates: {pending}",
    "ru": "🚨 Алерт вебхука {platform}: {detail}\nВ очереди: {pending}"
  },
  "anon_blocked_info": {
    "fa": "⛔✅ فرستنده ناشناس بلاک شد.\n🚷 از این به بعد هیچ پیام ناشناسی از این فرستنده دریافت نمی‌کنی!",
    "en": "⛔✅ The anonymous sender was blocked.\n🚷 You will never receive anonymous messages from this sender again!",
    "ru": "⛔✅ Анонимный отправитель заблокирован.\n🚷 Вы больше не получите от него сообщений!"
  },
  "anon_dm_failed": {
    "fa": "⚠️💌 فعلاً امکان تحویل پیامت وجود نداره.\nلطفاً بعداً دوباره امتحان کن.\n🪙 اگر سکه‌ای کسر شده باشه، به حسابت برمی‌گرده.",
    "en": "⚠️💌 Your message could not be delivered right now.\nPlease try again later.\n🪙 Any deducted coins will be refunded.",
    "ru": "⚠️💌 Сейчас не удалось доставить сообщение.\nПопробуйте позже.\n🪙 Списанные монеты будут возвращены."
  },
  "anon_dm_no_coins": {
    "fa": "🪙😔 سکه‌هات برای ارسال پیام ناشناس کافی نیست!\n🎁 از «سکه‌های رایگان» بگیر یا از 🛒 فروشگاه سکه خرید کن و دوباره امتحان کن.",
    "en": "🪙😔 You don't have enough coins for an anonymous message!\n🎁 Grab free coins or buy some in the 🛒 store and try again.",
    "ru": "🪙😔 У вас недостаточно монет для анонимного сообщения!\n🎁 Получите бесплатные монеты или купите их в 🛒 магазине."
  },
  "anon_dm_sent": {
    "fa": "✅💌 پیام ناشناست با موفقیت ارسال شد!\n🕊 هنوز باز نشده؛ به‌محض اینکه گیرنده بازش کنه، بهت خبر می‌دیم.\n🎭 هویتت برای گیرنده نمایش داده نمی‌شه.",
    "en": "✅💌 Your anonymous message was sent!\n🕊 We’ll notify you when the recipient opens it.\n🎭 Your identity stays hidden.",
    "ru": "✅💌 Анонимное сообщение отправлено!\n🕊 Сообщим, когда получатель откроет его.\n🎭 Ваша личность скрыта."
  },
  "anon_envelope": {
    "fa": "💌✨ یک پیام ناشناس جدید داری!\n\n🎁 یک نفر برات پیامی گذاشته…\nبرای باز کردن پاکتت، دکمه زیر رو بزن 👇",
    "en": "💌✨ You have a new anonymous message!\n\n🎁 Someone left you a message…\nTap below to open your envelope 👇",
    "ru": "💌✨ У вас новое анонимное сообщение!\n\n🎁 Кто-то оставил вам сообщение…\nНажмите ниже, чтобы открыть конверт 👇"
  },
  "anon_gate_teaser": {
    "fa": "💌🎭 اومدی اینجا برای فرستادن یه پیام ناشناس به صاحب این لینک!\n\n✍️ فقط یک ثبت‌نام کوتاه (کمتر از ۳۰ ثانیه) مونده؛ بعدش خودکار می‌تونی پیامت رو بفرستی 🚀\n🎁 همین الان ثبت‌نامت رو کامل کن و سکه خوش‌آمدگویی هم بگیر!",
    "en": "💌🎭 You're here to send an anonymous message to the owner of this link!\n\n✍️ Just one short signup (under 30 seconds) — then you can send your message right away 🚀\n🎁 Complete your signup now and grab the welcome coins too!",
    "ru": "💌🎭 Вы здесь, чтобы отправить анонимное сообщение владельцу ссылки!\n\n✍️ Осталась короткая регистрация (меньше 30 секунд) — после неё сразу отправите сообщение 🚀\n🎁 Завершите регистрацию и получите приветственные монеты!"
  },
  "anon_hub_title": {
    "fa": "💌🎭 می‌خوای پیام ناشناس بفرستی یا پیام ناشناس دریافت کنی؟\n\n📤 ارسال — یه پیام ناشناس (متن، عکس، فیلم، ویس…) برای کسی که آی‌دیش رو داری بفرست؛ اون هیچ‌وقت نمی‌فهمه از طرف کی بوده 🤫\n\n📥 دریافت — لینک‌های ناشناس خودت رو بگیر و به اشتراک بذار؛ هر کی لینک رو باز کنه می‌تونه برات پیام ناشناس بفرسته 💌",
    "en": "💌🎭 Do you want to SEND an anonymous message or RECEIVE one?\n\n📤 Send — anonymously message anyone by their ID/username (text, photo, video, voice…); they will never know who it came from 🤫\n\n📥 Receive — grab your anonymous links and share them; anyone who opens a link can send you an anonymous message 💌",
    "ru": "💌🎭 Хочешь ОТПРАВИТЬ анонимное сообщение или ПОЛУЧИТЬ?\n\n📤 Отправить — анонимно напиши пользователю по ID/@username (текст, фото, видео, голос…); он никогда не узнает, от кого это 🤫\n\n📥 Получить — получи свои анонимные ссылки и поделись ими; любой, кто откроет ссылку, сможет написать тебе анонимно 💌"
  },
  "anon_link_info": {
    "fa": "🔗🎭 لینک ناشناس تو آماده‌ست!\n\n🔵 تلگرام:\n{tg_link}\n\nاین لینک رو با دوستات به اشتراک بذار تا برات پیام ناشناس بفرستن 💌",
    "en": "🔗🎭 Your anonymous link is ready!\n\n🔵 Telegram:\n{tg_link}\n\nShare it with friends so they can send you anonymous messages 💌",
    "ru": "🔗🎭 Ваша анонимная ссылка готова!\n\n🔵 Telegram:\n{tg_link}\n\nПоделитесь ею, чтобы получать анонимные сообщения 💌"
  },
  "anon_media_received": {
    "fa": "📬💌 یک رسانه ناشناس گرفتی!\n{text}",
    "en": "📬💌 You received an anonymous media message!\n{text}",
    "ru": "📬💌 Вам пришло анонимное медиа!\n{text}"
  },
  "anon_msg_intro": {
    "fa": "💌🎭 تو از طریق لینک ناشناس وارد شدی.\n\n✍️ پیامت رو بنویس تا کاملاً ناشناس برای صاحب این لینک ارسال بشه 🚀\n🕶 صاحب لینک هیچ‌وقت متوجه هویتت نمی‌شه!\n💡 می‌تونی هرچی دلت می‌خواد بگی — اعتراف، سؤال، تیکه یا یه پیام قشنگ 😍",
    "en": "💌🎭 You entered via an anonymous link.\n\n✍️ Write your message and it will be delivered completely anonymously to the link owner 🚀\n🕶 The owner will never know your identity!\n💡 Say anything — a confession, a question, a joke or something kind 😍",
    "ru": "💌🎭 Вы вошли по анонимной ссылке.\n\n✍️ Напишите сообщение — оно будет доставлено владельцу ссылки полностью анонимно 🚀\n🕶 Владелец никогда не узнает, кто вы!\n💡 Пишите что угодно — признание, вопрос, шутку или что-то доброе 😍"
  },
  "anon_msg_received": {
    "fa": "📬💌 یک پیام ناشناس جدید گرفتی!\n\n____________________\n{text}\n____________________",
    "en": "📬💌 You received a new anonymous message!\n\n____________________\n{text}\n____________________",
    "ru": "📬💌 Вам пришло анонимное сообщение!\n\n____________________\n{text}\n____________________"
  },
  "anon_msg_sent": {
    "fa": "✅💌 پیام ناشناست با موفقیت ارسال شد!\n🕊 هنوز باز نشده؛ به‌محض اینکه گیرنده بازش کنه، بهت خبر می‌دیم.\n🎭 هویتت برای گیرنده نمایش داده نمی‌شه.",
    "en": "✅💌 Your anonymous message was sent!\n🕊 We’ll notify you when the recipient opens it.\n🎭 Your identity stays hidden.",
    "ru": "✅💌 Анонимное сообщение отправлено!\n🕊 Сообщим, когда получатель откроет его.\n🎭 Ваша личность скрыта."
  },
  "anon_msg_stored": {
    "fa": "📥💌 پیامت ذخیره شد، اما اعلانی برای گیرنده ارسال نشد.\nاین وضعیت به معنی تحویل یا بازشدن پیام نیست.\n🪙 اگر هزینه‌ای برای این ارسال کسر شده باشه، برگردونده می‌شه.",
    "en": "📥💌 Your message was stored, but no notification was sent.\nThis does not mean it was delivered or opened.\n🪙 Any delivery charge will be refunded.",
    "ru": "📥💌 Сообщение сохранено, но уведомление не отправлено.\nЭто не означает доставку или открытие.\n🪙 Плата за доставку будет возвращена."
  },
  "anon_open_failed": {
    "fa": "⚠️ پیام باز نشد؛ لطفاً دوباره امتحان کن.",
    "en": "⚠️ Could not open the message. Please try again.",
    "ru": "⚠️ Не удалось открыть сообщение. Попробуйте ещё раз."
  },
  "anon_opened": {
    "fa": "📭 این پیام رو باز کردی.",
    "en": "📭 You opened this message.",
    "ru": "📭 Вы открыли это сообщение."
  },
  "anon_read_receipt": {
    "fa": "👀💌 گیرنده پیامت رو باز کرد!\n\n✨ پیام ناشناست حالا براش نمایش داده شده.\n🎭 هویتت همچنان برای گیرنده مخفیه.",
    "en": "👀💌 The recipient opened your message!\n\n✨ Your anonymous message has been displayed.\n🎭 Your identity is still hidden.",
    "ru": "👀💌 Получатель открыл ваше сообщение!\n\n✨ Ваше сообщение показано.\n🎭 Ваша личность по-прежнему скрыта."
  },
  "anon_reply_prompt": {
    "fa": "💬💌 برای پاسخ به این فرستنده ناشناس، پیامت رو همین‌جا بفرست ⬇️",
    "en": "💬💌 To reply to this anonymous sender, just send your message here ⬇️",
    "ru": "💬💌 Чтобы ответить этому анонимному отправителю, просто напишите здесь ⬇️"
  },
  "anon_reply_received": {
    "fa": "📬💬 به پیام ناشناست پاسخ داده شد!\n\n____________________\n{text}\n____________________",
    "en": "📬💬 The link owner replied to your anonymous message!\n\n____________________\n{text}\n____________________",
    "ru": "📬💬 Владелец ссылки ответил на ваше сообщение!\n\n____________________\n{text}\n____________________"
  },
  "anon_reply_sent": {
    "fa": "✅💌 پاسخت به صورت ناشناس ارسال شد!\n🕊 هنوز باز نشده؛ وقتی گیرنده بازش کنه، بهت خبر می‌دیم.",
    "en": "✅💌 Your anonymous reply was sent!\n🕊 We’ll notify you when the recipient opens it.",
    "ru": "✅💌 Ваш анонимный ответ отправлен!\n🕊 Сообщим, когда получатель откроет его."
  },
  "anon_report_confirm": {
    "fa": "🚩 تأیید گزارش پیام ناشناس\n\nدلیل: {reason}\nپیام گزارش‌شده:\n«{text}»\n\n⚠️ با زدن «تأیید»، اعلام می‌کنی این گزارش واقعیه. گزارش فیک باعث محرومیت خودت از گزارش‌دادن می‌شه.",
    "en": "🚩 Confirm the report of this anonymous message\n\nReason: {reason}\nReported message:\n«{text}»\n\n⚠️ By tapping «Confirm» you declare this report is genuine. Fake reports get you suspended from reporting.",
    "ru": "🚩 Подтвердите жалобу на анонимное сообщение\n\nПричина: {reason}\nСообщение:\n«{text}»\n\n⚠️ За ложные жалобы вы лишаетесь права жаловаться."
  },
  "anon_report_done": {
    "fa": "🚩✅ گزارش فرستنده ناشناس ثبت شد.\n🙏 از کمکت به پاک موندن فضا سپاسگزاریم!",
    "en": "🚩✅ The anonymous sender was reported.\n🙏 Thank you for keeping the community clean!",
    "ru": "🚩✅ На отправителя отправлена жалоба.\n🙏 Спасибо за помощь!"
  },
  "anon_send_ask_target": {
    "fa": "🔢🎯 آی‌دی عددی یا یوزرنیم (با @) همچت مورد نظرت رو بفرست:\n▪️ @username\n▪️ 123456789",
    "en": "🔢🎯 Send the numeric ID or @username of the person you want to message:\n▪️ @username\n▪️ 123456789",
    "ru": "🔢🎯 Отправьте числовой ID или @username пользователя:\n▪️ @username\n▪️ 123456789"
  },
  "anon_sender_blocked_notice": {
    "fa": "⛔🚫 صاحب لینک، دریافت پیام‌های ناشناس از سمت تو رو مسدود کرده است.",
    "en": "⛔🚫 The link owner has blocked anonymous messages from you.",
    "ru": "⛔🚫 Владелец ссылки заблокировал ваши анонимные сообщения."
  },
  "anon_target_found": {
    "fa": "✅ همچت پیدا شد!\n\n✍️ حالا پیامت رو بنویس تا به صورت ناشناس براش ارسال بشه.\n🎧 متن، عکس، فیلم، ویس و بقیه رسانه‌ها (با کپشن) پشتیبانی می‌شن.\n🤫 اون اصلاً نمی‌فهمه پیام از طرف کی بوده!",
    "en": "✅ User found!\n\n✍️ Now write your message and it will be delivered anonymously.\n🎧 Text, photo, video, voice and other media (with caption) are supported.\n🤫 They will never know who sent it!",
    "ru": "✅ Пользователь найден!\n\n✍️ Теперь напишите сообщение — оно будет доставлено анонимно.\n🎧 Поддерживаются текст, фото, видео, голос и другие медиа (с подписью).\n🤫 Он никогда не узнает, от кого это!"
  },
  "anon_target_not_found": {
    "fa": "❌ همچتی با این آی‌دی یا یوزرنیم عضو ربات نیست!\n\n🧐 آی‌دی عددی یا یوزرنیم (@) رو چک کن و دوباره امتحان کن.",
    "en": "❌ This user is not a member of the bot!\n\n🧐 Check the numeric ID or @username and try again.",
    "ru": "❌ Этот пользователь не участник бота!\n\n🧐 Проверьте ID или @username и попробуйте снова."
  },
  "appeal_sent": {
    "fa": "✅📋 اعتراضت ثبت شد.\n🔍 تیم بررسی، پرونده‌ت رو با دقت مطالعه می‌کنه و نتیجه از طریق همین ربات اعلام می‌شه.\n🙏 از صبرت متشکریم!",
    "en": "✅📋 Appeal recorded.\n🔍 The team will review your case and announce the result via this bot.\n🙏 Thank you for your patience!",
    "ru": "✅📋 Апелляция записана.\n🔍 Результат сообщат через бота. 🙏"
  },
  "ask_age": {
    "fa": "🎂👍 عالی! حالا سنت رو به عدد وارد کن (بین ۱۳ تا ۶۰) 🔢",
    "en": "🎂👍 Great! Now enter your age as a number (13 to 60) 🔢",
    "ru": "🎂👍 Отлично! Теперь введите возраст числом (13–60) 🔢"
  },
  "ask_appeal": {
    "fa": "✍️📝 متن اعتراضت رو بنویس:\n💡 (توضیح بده چرا فکر می‌کنی مسدودیت اشتباه بوده)",
    "en": "✍️📝 Write your appeal:\n💡 (Explain why you believe the ban was a mistake)",
    "ru": "✍️📝 Напишите текст апелляции:"
  },
  "ask_bio": {
    "fa": "📝✍️ بیوگرافی جدیدت رو بفرست (حداکثر ۱۰۰ کاراکتر).\n👥 این متن برای هم‌چت‌هات نمایش داده می‌شه. برای رد کردن /skip رو بفرست ⏭",
    "en": "📝✍️ Send your new bio (max 100 chars).\n👥 It is shown to your chat partners. /skip to skip ⏭",
    "ru": "📝✍️ Новая биография (макс. 100 символов). /skip — пропустить ⏭"
  },
  "ask_gender": {
    "fa": "🚻 جنسیتت رو انتخاب کن 👇",
    "en": "🚻 Select your gender 👇",
    "ru": "🚻 Выберите пол 👇"
  },
  "ask_name": {
    "fa": "😊🎉 قدم اولِ آشنایی!\nنام نمایشی خودت رو وارد کن (۳ تا ۲۰ کاراکتر) ✍️\n👥 این نام برای هم‌چت‌های ناشناس تو نمایش داده می‌شه:",
    "en": "😊🎉 First step!\nEnter your display name (3-20 characters) ✍️\n👥 This is what your anonymous partners will see:",
    "ru": "😊🎉 Первый шаг!\nВведите отображаемое имя (3–20 символов) ✍️\n👥 Его увидят ваши анонимные собеседники:"
  },
  "ask_new_age": {
    "fa": "🎂🔢 سن جدیدت رو وارد کن (۱۳ تا ۶۰):\n💰 هزینه این تغییر: {cost} سکه",
    "en": "🎂🔢 New age (13-60):\n💰 Cost: {cost} coins",
    "ru": "🎂🔢 Новый возраст (13–60):\n💰 Стоимость: {cost} монет"
  },
  "ask_new_name": {
    "fa": "📛✍️ نام نمایشی جدیدت رو وارد کن (۳ تا ۲۰ کاراکتر):\n💰 هزینه این تغییر: {cost} سکه",
    "en": "📛✍️ New display name (3-20 chars):\n💰 Cost: {cost} coins",
    "ru": "📛✍️ Новое имя (3–20):\n💰 Стоимость: {cost} монет"
  },
  "ask_photo": {
    "fa": "📷📸 عکس پروفایل جدیدت رو بفرست.\n⚠️🛡 این عکس فقط در چت‌های هم‌چت نمایش داده می‌شه. /skip برای رد کردن ⏭",
    "en": "📷📸 Send your new profile photo.\n⚠️🛡 Shown only on your platform, never transferred. /skip to skip ⏭",
    "ru": "📷📸 Новое фото. Показывается только на вашей платформе. /skip ⏭"
  },
  "ask_photo_reg": {
    "fa": "📷📸 حالا یک عکس پروفایل انتخاب کن (اختیاری — می‌تونی ردش کنی).\n⚠️🛡 عکس نامناسب یا +۱۸ باعث مسدودی حساب می‌شه!\n🔒 این عکس فقط در چت‌های هم‌چت نمایش داده می‌شه.",
    "en": "📷📸 Now pick a profile photo (optional — you can skip it).\n⚠️🛡 Inappropriate or +18 photos lead to an account ban!\n🔒 Shown only on your platform, never transferred.",
    "ru": "📷📸 Теперь выберите фото профиля (необязательно — можно пропустить).\n⚠️🛡 Неприличные или +18 фото ведут к блокировке аккаунта!\n🔒 Показывается только на вашей платформе."
  },
  "balance_inline_partner": {
    "fa": "هم‌چت: {n}",
    "en": "Partner: {n}",
    "ru": "Собеседник: {n}"
  },
  "balance_inline_self": {
    "fa": "تو: {n}",
    "en": "You: {n}",
    "ru": "Ты: {n}"
  },
  "balance_popup": {
    "fa": "این عدد نمایش‌دهندهٔ موجودی سکه‌هاست.\n🪙 موجودی فعلی تو: {mine}\n🪙 موجودی فعلی هم‌چت: {partner}",
    "en": "These numbers show coin balances.\n🪙 Your current balance: {mine}\n🪙 Partner's current balance: {partner}",
    "ru": "Эти числа показывают баланс монет.\n🪙 Ваш текущий баланс: {mine}\n🪙 Баланс собеседника: {partner}"
  },
  "balance_popup_expired": {
    "fa": "این گفت‌وگو دیگر فعال نیست؛ موجودی آن قابل نمایش نیست.",
    "en": "This chat is no longer active; its balances are unavailable.",
    "ru": "Этот чат больше не активен; баланс недоступен."
  },
  "banned_perm": {
    "fa": "⛔🔒 حسابت به‌صورت دائم مسدود شده.\n\n📌 دلیل: {reason}\n\n✍️ برای اعتراض به این تصمیم، دستور /appeal رو بفرست و متن اعتراضت رو بنویس.",
    "en": "⛔🔒 Your account has been permanently banned.\n\n📌 Reason: {reason}\n\n✍️ To appeal, send /appeal with your appeal text.",
    "ru": "⛔🔒 Аккаунт заблокирован навсегда.\n\n📌 Причина: {reason}\n\n✍️ Для апелляции отправьте /appeal."
  },
  "banned_until": {
    "fa": "⛔🕐 حسابت موقتاً مسدود شده.\n\n📌 دلیل: {reason}\n⏰ تا زمان: {until}\n\n🙏 اگه فکر می‌کنی اشتباهی رخ داده، بعد از پایان مهلت با پشتیبانی تماس بگیر.",
    "en": "⛔🕐 Your account is temporarily banned.\n\n📌 Reason: {reason}\n⏰ Until: {until}\n\n🙏 If you believe this is a mistake, contact support after the deadline.",
    "ru": "⛔🕐 Аккаунт временно заблокирован.\n\n📌 Причина: {reason}\n⏰ До: {until}"
  },
  "birth_gregorian": {
    "fa": "🌍 میلادی",
    "en": "🌍 Gregorian",
    "ru": "🌍 Григорианская"
  },
  "birth_intro": {
    "fa": "🎂📅 قدم بعدی: ثبت تاریخ تولد!\n\n📊 سن تو به‌صورت خودکار و دقیق از این تاریخ محاسبه می‌شه.\n⚠️ مهم: تاریخ تولد فقط یک‌بار ثبت می‌شه و بعدش قابل تغییر نیست — با دقت انتخاب کن.\n\n🌙 اول تقویم تولدت رو انتخاب کن 👇",
    "en": "🎂📅 Next step: your birth date!\n\n📊 Your age is calculated automatically and precisely from it.\n⚠️ Important: the birth date is set ONCE and cannot be changed later — choose carefully.\n\n🌙 First, pick your calendar 👇",
    "ru": "🎂📅 Следующий шаг: дата рождения!\n\n📊 Возраст рассчитывается автоматически и точно.\n⚠️ Важно: дату можно указать ОДИН раз — выбирайте внимательно.\n\n🌙 Сначала выберите календарь 👇"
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
  "birth_year_q": {
    "fa": "🔢 سال تولدت رو انتخاب کن 👇",
    "en": "🔢 Select your birth year 👇",
    "ru": "🔢 Выберите год рождения 👇"
  },
  "birthday_ask_day": {
    "fa": "🔢 روز تولدت در ماه {month} رو به عدد وارد کن (۱ تا {maxday}):",
    "en": "🔢 Enter your birth day in {month} (1 to {maxday}):",
    "ru": "🔢 Введите день рождения в {month} (1–{maxday}):"
  },
  "birthday_ask_month": {
    "fa": "📆 ماه تولدت رو انتخاب کن 👇",
    "en": "📆 Select your birth month 👇",
    "ru": "📆 Выберите месяц рождения 👇"
  },
  "birthday_ask_year": {
    "fa": "🔢 سال تولدت رو به عدد وارد کن (مثال: ۱۳۸۰):",
    "en": "🔢 Enter your birth year (e.g. 2001):",
    "ru": "🔢 Введите год рождения (напр. 2001):"
  },
  "birthday_gift_coins": {
    "fa": "🎁💰 به مناسبت روز تولدت، {coins} سکه کادو به کیفتم اضافه شد! سال خوبی داشته باشی! 🎉",
    "en": "🎁💰 Happy birthday! {coins} gift coins were added to your wallet! 🎉",
    "ru": "🎁💰 С днём рождения! {coins} монет зачислено в подарок! 🎉"
  },
  "birthday_greet": {
    "fa": "🎂🎉🎊 {name} عزیز، تولدت مبارک!\n🌟 آرزومندیم سالی پر از شادی و سکه داشته باشی! 🎁",
    "en": "🎂🎉🎊 Happy birthday, {name}!\n🌟 Wishing you a year full of joy and coins! 🎁",
    "ru": "🎂🎉🎊 С днём рождения, {name}!\n🌟 Желаем года радости и монет! 🎁"
  },
  "birthday_intro": {
    "fa": "🎂🎁 تاریخ تولدت رو ثبت کن!\n\n✨ مزایای ثبت تولد:\n🎉 یک‌بار {coins} سکه جایزه می‌گیری\n🎈 هر سال در روز تولدت {gift} سکه کادو می‌گیری\n📊 سنت خودکار و دقیق به‌روز می‌شه\n\n⚠️ مهم: تاریخ تولد فقط یک‌بار ثبت می‌شه و تغییرش ممکن نیست!\n❗ اگه اشتباه وارد کنی، حسابت مسدود می‌شه. با دقت وارد کن.\n\n📅 تقویم تو: شمسی 🌙\n🔢 اول، سال تولدت رو به عدد وارد کن (مثال: ۱۳۸۰):",
    "en": "🎂🎁 Register your birthday!\n\n✨ Benefits:\n🎉 One-time {coins} coin reward\n🎈 {gift} coin gift every year on your birthday\n📊 Your age updates automatically\n\n⚠️ Important: the birthday can be set ONCE and never changed!\n❗ A wrong entry leads to account suspension. Enter carefully.\n\n📅 Your calendar: Gregorian 🌍\n🔢 First, enter your birth year (e.g. 2001):",
    "ru": "🎂🎁 Зарегистрируйте день рождения!\n\n✨ Преимущества:\n🎉 Разовая награда {coins} монет\n🎈 {gift} монет каждый год в день рождения\n📊 Возраст обновляется автоматически\n\n⚠️ Важно: дату можно задать ОДИН раз, изменить нельзя!\n❗ Ошибка ведёт к блокировке аккаунта.\n\n📅 Календарь: григорианский 🌍\n🔢 Сначала введите год рождения (напр. 2001):"
  },
  "birthday_not_set": {
    "fa": "🎂❓ تولد: ثبت نشده",
    "en": "🎂❓ Birthday: not set",
    "ru": "🎂❓ День рождения: не указан"
  },
  "birthday_saved": {
    "fa": "🎉✅ عالی! تاریخ تولدت ثبت شد.\n🎁 {coins} سکه جایزه به کیفتم اضافه شد. سپاس! 🙏\n\n⚠️ یادت باشه: تاریخ تولد دیگه قابل تغییر نیست و اشتباه وارد کردن اون باعث مسدودی حسابت می‌شه!",
    "en": "🎉✅ Great! Birthday saved.\n🎁 {coins} reward coins added. Thanks! 🙏",
    "ru": "🎉✅ Отлично! День рождения сохранён.\n🎁 {coins} монет добавлено. Спасибо! 🙏"
  },
  "birthday_set": {
    "fa": "🎂✅ تولد: {date}",
    "en": "🎂✅ Birthday: {date}",
    "ru": "🎂✅ День рождения: {date}"
  },
  "block_done": {
    "fa": "⛔✅ همچت مسدود شد.\n🚷 از این پس هرگز — تحت هیچ شرایطی — باهاش هم‌چت نمی‌شی!",
    "en": "⛔✅ User blocked.\n🚷 You will never be matched with them again!",
    "ru": "⛔✅ Пользователь заблокирован навсегда."
  },
  "blocked_by_partner": {
    "fa": "⛔🔚 طرف مقابلت رو بلاک کرد و گفتگو پایان یافت.",
    "en": "⛔🔚 Your partner blocked you and the chat ended.",
    "ru": "⛔🔚 Собеседник заблокировал вас."
  },
  "bonus_already": {
    "fa": "😊✅ پاداش امروزت رو قبلاً دریافت کردی.\n⏰ پاداش فردا به وقت تهران فعال می‌شه 🕐\n💪 فعلاً می‌تونی با جستجوی هم‌چت یا دعوت دوستان سکه کسب کنی!",
    "en": "😊✅ You already claimed today's bonus.\n⏰ Tomorrow's bonus unlocks at midnight (Tehran time) 🕐\n💪 Meanwhile, earn coins by chatting or inviting friends!",
    "ru": "😊✅ Вы уже получили сегодняшний бонус.\n⏰ Завтрашний откроется в полночь по Тегерану 🕐"
  },
  "bonus_ok": {
    "fa": "🎁🎉 پاداش روزانه‌ات: {coins} سکه دریافت شد!\n⏰ فردا می‌تونی دوباره پاداش بگیری 🔥",
    "en": "🎁🎉 Daily bonus received: {coins} coins!\n⏰ Come back tomorrow for more 🔥",
    "ru": "🎁🎉 Ежедневный бонус: {coins} монет!\n⏰ Возвращайтесь завтра 🔥"
  },
  "boy": {
    "fa": "👦 پسر",
    "en": "👦 Boy",
    "ru": "👦 Мальчик"
  },
  "btn_accept_friendship": {
    "fa": "✅ قبول دوستی",
    "en": "✅ Accept friendship",
    "ru": "✅ Принять дружбу"
  },
  "btn_add_friend": {
    "fa": "➕ افزودن دوست",
    "en": "➕ Add friend",
    "ru": "➕ Добавить друга"
  },
  "btn_add_partner_friend": {
    "fa": "➕ افزودن به لیست دوستان",
    "en": "➕ Add to friends",
    "ru": "➕ В друзья"
  },
  "btn_admin": {
    "fa": "🛡 پنل مدیریت",
    "en": "🛡 Admin panel",
    "ru": "🛡 Панель админа"
  },
  "btn_anon_block": {
    "fa": "⛔ بلاک",
    "en": "⛔ Block",
    "ru": "⛔ Блок"
  },
  "btn_anon_hub": {
    "fa": "💌 پیام ناشناس",
    "en": "💌 Anonymous msg",
    "ru": "💌 Анонимное сообщение"
  },
  "btn_anon_link": {
    "fa": "🔗 لینک‌های ناشناس من",
    "en": "🔗 My anonymous links",
    "ru": "🔗 Мои анонимные ссылки"
  },
  "btn_anon_message": {
    "fa": "پیام ناشناس",
    "en": "Anonymous message",
    "ru": "Анонимное сообщение"
  },
  "btn_anon_open": {
    "fa": "👀 مشاهده پیام",
    "en": "👀 View message",
    "ru": "👀 Посмотреть сообщение"
  },
  "btn_anon_receive": {
    "fa": "📥 دریافت",
    "en": "📥 Receive",
    "ru": "📥 Получить"
  },
  "btn_anon_reply": {
    "fa": "💬 پاسخ",
    "en": "💬 Reply",
    "ru": "💬 Ответить"
  },
  "btn_anon_report": {
    "fa": "🚩 گزارش",
    "en": "🚩 Report",
    "ru": "🚩 Жалоба"
  },
  "btn_anon_retry": {
    "fa": "🔍 تلاش دوباره",
    "en": "🔍 Try again",
    "ru": "🔍 Попробовать снова"
  },
  "btn_anon_send": {
    "fa": "📤 ارسال",
    "en": "📤 Send",
    "ru": "📤 Отправить"
  },
  "btn_anon_to_hamchat": {
    "fa": "💌 پیام ناشناس به همچت",
    "en": "💌 Anonymous message",
    "ru": "💌 Анонимное сообщение"
  },
  "btn_back": {
    "fa": "🏠 بازگشت به منوی اصلی",
    "en": "🏠 Back to main menu",
    "ru": "🏠 В главное меню"
  },
  "btn_back_step": {
    "fa": "↩️ مرحله قبل",
    "en": "↩️ Previous step",
    "ru": "↩️ Назад"
  },
  "btn_back_wallet": {
    "fa": "↩️ بازگشت به کیف‌پول",
    "en": "↩️ Back to wallet",
    "ru": "↩️ К кошельку"
  },
  "btn_balance_partner": {
    "fa": "🪙 موجودی هم‌چت: {n}",
    "en": "🪙 Partner balance: {n}",
    "ru": "🪙 Баланс собеседника: {n}"
  },
  "btn_balance_self": {
    "fa": "🪙 موجودی من: {n}",
    "en": "🪙 My balance: {n}",
    "ru": "🪙 Мой баланс: {n}"
  },
  "btn_birthday": {
    "fa": "🎁 ثبت سال تولد (پاداش)",
    "en": "🎁 Set birth year (reward)",
    "ru": "🎁 Год рождения (награда)"
  },
  "btn_block": {
    "fa": "⛔ مسدود",
    "en": "⛔ Block",
    "ru": "⛔ Блок"
  },
  "btn_bonus": {
    "fa": "🎁 پاداش روزانه",
    "en": "🎁 Daily bonus",
    "ru": "🎁 Ежедневный бонус"
  },
  "btn_buy_coins_for_chat": {
    "fa": "🪙 خرید سکه برای هم‌چت",
    "en": "🪙 Buy coins for your chat",
    "ru": "🪙 Монеты для чата"
  },
  "btn_chat_back_panel": {
    "fa": "💬 بازگشت به پنل گفتگو",
    "en": "💬 Back to chat panel",
    "ru": "💬 К панели чата"
  },
  "btn_chat_compat": {
    "fa": "💞 تست تفاهم",
    "en": "💞 Compatibility test",
    "ru": "💞 Тест совместимости"
  },
  "btn_chat_end_now": {
    "fa": "🚪 اتمام مکالمه",
    "en": "🚪 End conversation",
    "ru": "🚪 Завершить разговор"
  },
  "btn_chat_games": {
    "fa": "🎮 بازی دونفره",
    "en": "🎮 2-Player games",
    "ru": "🎮 Игры на двоих"
  },
  "btn_chat_icebreaker": {
    "fa": "💡 یخ‌شکن",
    "en": "💡 Icebreaker topic",
    "ru": "💡 Тема для разговора"
  },
  "btn_chat_more": {
    "fa": "☰ امکانات بیشتر",
    "en": "☰ More options",
    "ru": "☰ Ещё функции"
  },
  "btn_chat_partner": {
    "fa": "👤 مشخصات هم‌چت",
    "en": "👤 Partner card",
    "ru": "👤 Анкета собеседника"
  },
  "btn_chat_safety": {
    "fa": "🛡 گزارش / بلاک",
    "en": "🛡 Report / Block",
    "ru": "🛡 Жалоба / Блок"
  },
  "btn_chat_tools": {
    "fa": "👛 سکه و امکانات",
    "en": "👛 Coins & perks",
    "ru": "👛 Монеты и опции"
  },
  "btn_chat_wyr": {
    "fa": "⚖️ چالش دوراهی (کدومش؟)",
    "en": "⚖️ Would you rather?",
    "ru": "⚖️ Что выберешь?"
  },
  "btn_coins": {
    "fa": "👛 کیف پول",
    "en": "👛 Wallet",
    "ru": "👛 Кошелёк"
  },
  "btn_coins_buy": {
    "fa": "🪙 خرید سکه",
    "en": "🪙 Buy coins",
    "ru": "🪙 Купить монеты"
  },
  "btn_confirm_no": {
    "fa": "❌ انصراف",
    "en": "❌ Cancel",
    "ru": "❌ Отмена"
  },
  "btn_confirm_yes": {
    "fa": "✅ بله",
    "en": "✅ Yes",
    "ru": "✅ Да"
  },
  "btn_copy_link": {
    "fa": "📋 کپی لینک",
    "en": "📋 Copy link",
    "ru": "📋 Копировать"
  },
  "btn_copy_link_telegram": {
    "fa": "📋 کپی لینک تلگرام",
    "en": "📋 Copy Telegram link",
    "ru": "📋 Копировать Telegram-ссылку"
  },
  "btn_edit_age": {
    "fa": "🎂 تغییر سن (۱۰ سکه)",
    "en": "🎂 Change age (10 coins)",
    "ru": "🎂 Возраст (10 монет)"
  },
  "btn_edit_bio": {
    "fa": "📝 تغییر بیوگرافی",
    "en": "📝 Change bio",
    "ru": "📝 Био"
  },
  "btn_edit_name": {
    "fa": "📛 تغییر نام (۱۰ سکه)",
    "en": "📛 Change name (10 coins)",
    "ru": "📛 Имя (10 монет)"
  },
  "btn_edit_photo": {
    "fa": "📷 تغییر عکس پروفایل",
    "en": "📷 Change photo",
    "ru": "📷 Фото"
  },
  "btn_emoji_none": {
    "fa": "⚪ بدون تزئین",
    "en": "⚪ Plain name",
    "ru": "⚪ Без оформления"
  },
  "btn_emoji_sets": {
    "fa": "🌿 ست ایموجی اسم",
    "en": "🌿 Name emoji set",
    "ru": "🌿 Эмодзи-набор"
  },
  "btn_end": {
    "fa": "🚪 پایان گفتگو",
    "en": "🚪 End chat",
    "ru": "🚪 Завершить"
  },
  "btn_find_hamchat": {
    "fa": "🔍 پیدا کردن همچت",
    "en": "🔍 Find a member",
    "ru": "🔍 Найти участника"
  },
  "btn_friend_del": {
    "fa": "🗑 حذف",
    "en": "🗑 Remove",
    "ru": "🗑 Удалить"
  },
  "btn_friend_msg": {
    "fa": "💌 پیام ناشناس",
    "en": "💌 Anonymous msg",
    "ru": "💌 Сообщение"
  },
  "btn_friend_no": {
    "fa": "خیر",
    "en": "No",
    "ru": "Нет"
  },
  "btn_friend_search": {
    "fa": "جستجوی دوست",
    "en": "Search friends",
    "ru": "Поиск друзей"
  },
  "btn_friend_yes": {
    "fa": "بله",
    "en": "Yes",
    "ru": "Да"
  },
  "btn_friends": {
    "fa": "👥 لیست دوستان",
    "en": "👥 Friends list",
    "ru": "👥 Список друзей"
  },
  "btn_games_hub": {
    "fa": "🎮 بازی با دوستان",
    "en": "🎮 Play with friends",
    "ru": "🎮 Играть с друзьями"
  },
  "btn_gift": {
    "fa": "🎁 هدیه به هم‌چت",
    "en": "🎁 Gift to partner",
    "ru": "🎁 Подарок собеседнику"
  },
  "btn_gift_history": {
    "fa": "🎁 تاریخچه هدیه‌ها",
    "en": "🎁 Gift history",
    "ru": "🎁 История подарков"
  },
  "btn_gift_note": {
    "fa": "✍️ پیام همراه هدیه",
    "en": "✍️ Message with the gift",
    "ru": "✍️ Сообщение к подарку"
  },
  "btn_gift_note_edit": {
    "fa": "✏️ ویرایش پیام همراه",
    "en": "✏️ Edit the message",
    "ru": "✏️ Изменить сообщение"
  },
  "btn_gift_note_remove": {
    "fa": "🗑 حذف پیام همراه",
    "en": "🗑 Remove the message",
    "ru": "🗑 Удалить сообщение"
  },
  "btn_gift_partner": {
    "fa": "🎁 هدیه سکه به هم‌چت",
    "en": "🎁 Gift coins to partner",
    "ru": "🎁 Подарить монеты собеседнику"
  },
  "btn_gift_to_hamchat": {
    "fa": "🎁 هدیه به همچت",
    "en": "🎁 Gift to member",
    "ru": "🎁 Подарок участнику"
  },
  "btn_give_gift": {
    "fa": "هدیه بده",
    "en": "give gift",
    "ru": "подарок"
  },
  "btn_help": {
    "fa": "❓ راهنمای کامل",
    "en": "❓ Full guide",
    "ru": "❓ Руководство"
  },
  "btn_hide_coin_gifts": {
    "fa": "🔴 پنهان کردن خلاصهٔ سکه‌های هدیه‌ای",
    "en": "🔴 Hide the gift-coin summary",
    "ru": "🔴 Скрыть сводку монет"
  },
  "btn_home_more": {
    "fa": "☰ بیشتر",
    "en": "☰ More",
    "ru": "☰ Ещё"
  },
  "btn_language": {
    "fa": "🌐 تغییر زبان",
    "en": "🌐 Change language",
    "ru": "🌐 Сменить язык"
  },
  "btn_myref": {
    "fa": "👥 دعوت دوستان",
    "en": "👥 Invite friends",
    "ru": "👥 Приглашения"
  },
  "btn_next": {
    "fa": "⏭ همچت بعدی",
    "en": "⏭ Next",
    "ru": "⏭ Следующий"
  },
  "btn_next_page": {
    "fa": "بعدی",
    "en": "Next",
    "ru": "Далее"
  },
  "btn_notify_prefs": {
    "fa": "🔔 اعلان‌ها",
    "en": "🔔 Notifications",
    "ru": "🔔 Уведомления"
  },
  "btn_payments": {
    "fa": "جزئیات پرداخت‌ها",
    "en": "Payment details",
    "ru": "Платежи"
  },
  "btn_play_partner": {
    "fa": "بازی با هم‌صحبت",
    "en": "play with partner",
    "ru": "играть"
  },
  "btn_play_with_friend": {
    "fa": "بازی با دوست",
    "en": "Play games",
    "ru": "Играть"
  },
  "btn_prev": {
    "fa": "قبلی",
    "en": "Previous",
    "ru": "Назад"
  },
  "btn_privacy_guide": {
    "fa": "🛡 حریم خصوصی",
    "en": "🛡 Privacy",
    "ru": "🛡 Приватность"
  },
  "btn_profile": {
    "fa": "👤 پروفایل من",
    "en": "👤 Profile & settings",
    "ru": "👤 Профиль и настройки"
  },
  "btn_profile_appearance": {
    "fa": "🎨 ظاهر پروفایل",
    "en": "🎨 Profile appearance",
    "ru": "🎨 Оформление"
  },
  "btn_profile_edit": {
    "fa": "✏️ ویرایش اطلاعات",
    "en": "✏️ Edit details",
    "ru": "✏️ Изменить данные"
  },
  "btn_profile_template": {
    "fa": " قالب پروفایل",
    "en": " Profile template",
    "ru": " Шаблон профиля"
  },
  "btn_ref_toman": {
    "fa": "کیف ریالی دعوت",
    "en": "Referral Toman wallet",
    "ru": "Toman-кошелёк"
  },
  "btn_report": {
    "fa": "🚩 گزارش",
    "en": "🚩 Report",
    "ru": "🚩 Жалоба"
  },
  "btn_report_cancel": {
    "fa": "✖️ انصراف از گزارش",
    "en": "✖️ Cancel report",
    "ru": "✖️ Отмена"
  },
  "btn_report_confirm": {
    "fa": "✅ تأیید و ثبت گزارش",
    "en": "✅ Confirm and submit",
    "ru": "✅ Подтвердить"
  },
  "btn_report_edit": {
    "fa": "✏️ تغییر مدرک",
    "en": "✏️ Change evidence",
    "ru": "✏️ Изменить"
  },
  "btn_report_next": {
    "fa": "➡️ ادامه",
    "en": "➡️ Continue",
    "ru": "➡️ Далее"
  },
  "btn_rewards": {
    "fa": "🎁 سکه رایگان",
    "en": "🪙 Free coins",
    "ru": "🪙 Бесплатные монеты"
  },
  "btn_rk_fun": {
    "fa": "🎲 بازی و سرگرمی",
    "en": "🎲 Games & fun",
    "ru": "🎲 Игры и развлечения"
  },
  "btn_rk_store": {
    "fa": "🪙 سکه‌های من",
    "en": "👛 Coins & shop",
    "ru": "👛 Монеты и магазин"
  },
  "btn_room_end": {
    "fa": "🚪 پایان اتاق بازی",
    "en": "🚪 Leave the room",
    "ru": "🚪 Выйти из комнаты"
  },
  "btn_search": {
    "fa": "🔍 شروع گفت‌وگو",
    "en": "🔍 Find partner",
    "ru": "🔍 Поиск собеседника"
  },
  "btn_settings_help": {
    "fa": "⚙️ تنظیمات و راهنما",
    "en": "⚙️ Settings & help",
    "ru": "⚙️ Настройки и помощь"
  },
  "btn_share_ref": {
    "fa": "📤 اشتراک‌گذاری لینک دعوت",
    "en": "📤 Share invite link",
    "ru": "📤 Поделиться ссылкой"
  },
  "btn_show_coin_gifts": {
    "fa": "🟢 نمایش خلاصهٔ سکه‌های هدیه‌ای",
    "en": "🟢 Show the gift-coin summary",
    "ru": "🟢 Показать сводку монет"
  },
  "btn_skip_photo": {
    "fa": "⏭ رد کردن",
    "en": "⏭ Skip",
    "ru": "⏭ Пропустить"
  },
  "btn_stop_search": {
    "fa": "🛑 توقف جستجو",
    "en": "🛑 Stop search",
    "ru": "🛑 Остановить поиск"
  },
  "btn_store": {
    "fa": "🛒 خرید سکه",
    "en": "🛒 Buy coins",
    "ru": "🛒 Купить монеты"
  },
  "btn_wallet_history": {
    "fa": "تاریخچهٔ سکه‌ها",
    "en": "Coin history",
    "ru": "История монет"
  },
  "chat_balances": {
    "fa": "🪙 موجودی من: {mine} سکه\n🪙 موجودی هم‌چت: {partner} سکه",
    "en": "🪙 My balance: {mine} coins\n🪙 Partner balance: {partner} coins",
    "ru": "🪙 Мой баланс: {mine} монет\n🪙 Баланс собеседника: {partner} монет"
  },
  "chat_controls_hint": {
    "fa": "⬇️💬 دکمه‌های کنترل گفتگو (همیشه در دسترست هستند):",
    "en": "⬇️💬 Chat control buttons (always available to you):",
    "ru": "⬇️💬 Кнопки управления чатом (всегда доступны):"
  },
  "chat_ended": {
    "fa": "🔚✅ گفتگو پایان یافت. امیدواریم لحظات خوبی داشتی 🌟",
    "en": "🔚✅ Chat ended. Hope you had a good time 🌟",
    "ru": "🔚✅ Чат завершён. Надеемся, было хорошо 🌟"
  },
  "chat_flow_cancelled": {
    "fa": "✅ لغو شد. برگشتی به گفتگو 💬",
    "en": "✅ Cancelled. Back to your chat 💬",
    "ru": "✅ Отменено. Возврат к чату 💬"
  },
  "chat_icebreaker_sent": {
    "fa": "💡🎲 موضوع پیشنهادی برای گپ:\n\n«{question}»\n\n✍️ نظرت رو همین الان برای هم‌چتت بنویس!",
    "en": "💡🎲 Conversation starter:\n\n\"{question}\"\n\n✍️ Type your answer right here in the chat!",
    "ru": "💡🎲 Тема для разговора:\n\n«{question}»\n\n✍️ Напишите свой ответ прямо в чат!"
  },
  "chat_idle_timeout": {
    "fa": "⌛😴 گفتگو به دلیل ۱۵ دقیقه بی‌فعالیتی، خودکار پایان یافت.\n🔍 هر وقت خواستی، هم‌چت جدیدی پیدا کن 👇",
    "en": "⌛😴 The chat ended after 15 minutes of inactivity.\n🔍 Find a new partner whenever you want 👇",
    "ru": "⌛😴 Чат завершён после 15 минут бездействия.\n🔍 Найдите нового собеседника 👇"
  },
  "chat_input_closed": {
    "fa": "ℹ️ کاری که نیمه‌کاره گذاشته بودی بسته شد و پیامت برای هم‌چتت ارسال شد 💬",
    "en": "ℹ️ The unfinished step was closed and your message was sent to your partner 💬",
    "ru": "ℹ️ Незавершённое действие закрыто, а сообщение отправлено собеседнику 💬"
  },
  "chat_kb_ready": {
    "fa": "🎉 یه هم‌چت پیدا شد!\n💬 هر چی بفرستی مستقیم و ناشناس برای «{name}» می‌ره.\n⌨️ دکمه‌های گفتگو پایین صفحه‌ست 👇",
    "en": "🎉 Partner found!\n💬 Everything you send goes anonymously to «{name}».\n⌨️ Chat buttons are at the bottom of the screen 👇",
    "ru": "🎉 Собеседник найден!\n💬 Всё, что вы отправите, анонимно получит «{name}».\n⌨️ Кнопки чата внизу экрана 👇"
  },
  "chat_more_title": {
    "fa": "☰💬 امکانات بیشتر گفتگو\nبا اینا گپ رو گرم‌تر کن 👇",
    "en": "☰💬 More chat options\nWarm up the conversation 👇",
    "ru": "☰💬 Ещё функции чата\nОживите разговор 👇"
  },
  "chat_partner_card": {
    "fa": "👤✨ مشخصات هم‌چت فعلی تو\n\n📛 نام نمایشی: {name}\n🎂 سن: {age} سال\n🚻 جنسیت: {gender}\n🏅 سطح: {level}\n📝 بیوگرافی: {bio}\n\n📊 این گفتگو: {msgs} پیام ردوبدل‌شده | ⏱ {mins} دقیقه",
    "en": "👤✨ Current partner card\n\n📛 Name: {name}\n🎂 Age: {age}\n🚻 Gender: {gender}\n🏅 Level: {level}\n📝 Bio: {bio}\n\n📊 This chat: {msgs} messages | ⏱ {mins} min",
    "ru": "👤✨ Анкета собеседника\n\n📛 Имя: {name}\n🎂 Возраст: {age}\n🚻 Пол: {gender}\n🏅 Уровень: {level}\n📝 Био: {bio}\n\n📊 Этот чат: {msgs} сообщ. | ⏱ {mins} мин"
  },
  "chat_rate_limit_soft": {
    "fa": "⏳ کمی صبر کن! بذار اول درباره همین موضوع گپ بزنید و چند ثانیه دیگه دوباره امتحان کن 😊",
    "en": "⏳ Hold on a few seconds — talk about the current prompt first 😊",
    "ru": "⏳ Подождите пару секунд — сначала обсудите текущий вопрос 😊"
  },
  "chat_safety_title": {
    "fa": "🛡⚖️ امنیت و حریم گفتگو\n\nاگر هم‌چتت قوانین رو نقض کرده یا مایل به ادامه ارتباط با این فرد نیستی، یکی از گزینه‌های زیر رو انتخاب کن 👇",
    "en": "🛡⚖️ Chat safety controls\n\nChoose an action if your partner broke the rules or you wish to block them 👇",
    "ru": "🛡⚖️ Безопасность чата\n\nВыберите действие ниже 👇"
  },
  "chat_tools_title": {
    "fa": "👛✨ کیف‌پول و امکانات سریع در حین چت\n\n🪙 موجودی فعلی: {coins} سکه\n{perks}\n\n💡 بدون خارج شدن از گفتگو می‌تونی سکه بگیری یا امکانات رو فعال کنی 👇",
    "en": "👛✨ Quick wallet & chat perks\n\n🪙 Balance: {coins} coins\n{perks}\n\n💡 Top up or manage perks without leaving your chat 👇",
    "ru": "👛✨ Кошелёк и функции в чате\n\n🪙 Баланс: {coins} монет\n{perks}\n\n💡 Пополняйте баланс, не выходя из чата 👇"
  },
  "choose_lang": {
    "fa": "🌐 زبانت رو انتخاب کن 👇",
    "en": "🌐 Choose your language 👇",
    "ru": "🌐 Выберите язык 👇"
  },
  "coins_back_partner": {
    "fa": "✅🪙 هم‌چتت دوباره سکه داره؛ گفتگو ادامه داره 💬",
    "en": "✅🪙 Your partner has coins again — the conversation continues 💬",
    "ru": "✅🪙 У собеседника снова есть монеты — разговор продолжается 💬"
  },
  "coins_back_self": {
    "fa": "✅🪙 سکه‌ات شارژ شد؛ چت ادامه داره 💬",
    "en": "✅🪙 Your coins are topped up — the chat continues 💬",
    "ru": "✅🪙 Монеты пополнены — чат продолжается 💬"
  },
  "coins_balance": {
    "fa": "🪙💰 موجودی کیف پولت: {coins} سکه\n\n✨ با سکه‌ها می‌تونی:\n🎯 در جستجو فیلتر جنسیت فعال کنی\n🎁 به هم‌چتت هدیه بدی",
    "en": "🪙💰 Your balance: {coins} coins\n\n✨ With coins you can:\n🎯 Use gender filters\n🎁 Gift your partner",
    "ru": "🪙💰 Баланс: {coins} монет\n\n✨ За монеты можно:\n🎯 Фильтры пола\n🎁 Подарки"
  },
  "coins_out_partner": {
    "fa": "🪙 سکه دوستت تموم شد!\n\n🎁 می‌تونی بهش سکه هدیه بدی تا گفتگو ادامه پیدا کنه 💬",
    "en": "🪙 Your chat partner is out of coins!\n\n🎁 You can gift them coins so the conversation continues 💬",
    "ru": "🪙 У собеседника закончились монеты!\n\n🎁 Можно подарить ему монеты, чтобы продолжить разговор 💬"
  },
  "coins_out_self": {
    "fa": "🪙😕 سکه شما تمام شد!\n\n🛒 با استفاده از پنل زیر سکه خریداری کنید که چت ادامه پیدا کنه 💬",
    "en": "🪙😕 You're out of coins!\n\n🛒 Buy coins with the panel below so the chat can continue 💬",
    "ru": "🪙😕 У вас закончились монеты!\n\n🛒 Купите монеты в панели ниже, чтобы продолжить чат 💬"
  },
  "confirm_end_ask": {
    "fa": "🚪 مکالمه پایان یابد؟",
    "en": "🚪 End this conversation?",
    "ru": "🚪 Завершить разговор?"
  },
  "confirm_next_ask": {
    "fa": "⏭ به همچت بعدی برویم؟",
    "en": "⏭ Skip to the next user?",
    "ru": "⏭ Перейти к следующему?"
  },
  "custom_invoice_title": {
    "fa": "🪙 {coins} سکه هم‌چت (دلخواه)",
    "en": "🪙 {coins} HamChat coins (custom)",
    "ru": "🪙 {coins} монет HamChat"
  },
  "direct_msg_self": {
    "fa": "🙂😆 نمی‌تونی به خودت پیام ناشناس بفرستی! آدم مورد علاقه‌تمان هستی! 💙",
    "en": "🙂😆 You cannot send an anonymous message to yourself! You're already your favorite person 💙",
    "ru": "🙂😆 Нельзя отправить сообщение самому себе! 💙"
  },
  "edit_not_relayed": {
    "fa": "✏️ ویرایش پیام برای هم‌چتت ارسال نمی‌شه؛ اگه لازمه، متن درست رو دوباره بفرست.",
    "en": "✏️ Edits aren't sent to your partner — if needed, send the corrected text again.",
    "ru": "✏️ Правки не пересылаются собеседнику — при необходимости отправьте исправленный текст заново."
  },
  "emoji_invoice_desc": {
    "fa": "خرید دائمی ست ایموجی اسم — یک‌بار پرداخت، مالکیت همیشگی.",
    "en": "Permanent name emoji set — one payment, permanent ownership.",
    "ru": "Постоянный набор эмодзи — один платёж, владение навсегда."
  },
  "emoji_set_cleared": {
    "fa": "نام بدون تزئین شد.",
    "en": "Name decoration cleared.",
    "ru": "Оформление имени снято."
  },
  "emoji_set_selected": {
    "fa": "ست {emoji} فعال شد.",
    "en": "The {emoji} set is now active.",
    "ru": "Набор {emoji} активирован."
  },
  "emoji_sets_title": {
    "fa": "🌿 ست‌های ایموجی اسم\nیک ست بخر (پرداخت واقعی) و برای همیشه مال تو می‌ماند؛ فعال‌سازی هر زمان آزاد است.",
    "en": "🌿 Name emoji sets\nBuy once with real payment — ownership is permanent and switching is free.",
    "ru": "🌿 Наборы эмодзи\nПокупка один раз (реальная оплата) — навсегда, переключение бесплатно."
  },
  "ended_friend_unavailable": {
    "fa": "⚠️ افزودن این هم‌چت به دوستان در دسترس نیست.",
    "en": "⚠️ This partner cannot be added to friends.",
    "ru": "⚠️ Этого собеседника нельзя добавить в друзья."
  },
  "file_lookup_denied": {
    "fa": "⛔ این دستور فقط برای سوپرادمین است.",
    "en": "⛔ This command is for the super admin only.",
    "ru": "⛔ Эта команда только для суперадмина."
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
  "file_lookup_usage": {
    "fa": "📎 شناسهٔ فایل (file_id) را بعد از دستور بفرست:\n/file <file_id>\n\nیا همان شناسه را بدون دستور، مستقیم همین‌جا پیست کن.",
    "en": "📎 Send the file_id after the command:\n/file <file_id>\n\nOr paste the id right here without any command.",
    "ru": "📎 Отправьте file_id после команды:\n/file <file_id>\n\nИли просто вставьте id сюда без команды."
  },
  "find_hamchat_found": {
    "fa": "🎉🔍 همچت پیدا شد!\n\n👤 نام نمایشی: {name}\n🆔 {username}\n✅ همچت عضو ربات هست 🥳\n\n🎁 هدیه بده یا 💌 پیام ناشناس بفرست 👇",
    "en": "🎉🔍 Member found!\n\n👤 Display name: {name}\n🆔 {username}\n✅ This member is on the bot 🥳\n\n🎁 Send a gift or 💌 an anonymous message 👇",
    "ru": "🎉🔍 Участник найден!\n\n👤 Имя: {name}\n🆔 {username}\n✅ Участник есть в боте 🥳\n\n🎁 Подарок или 💌 анонимное сообщение 👇"
  },
  "find_hamchat_intro": {
    "fa": "🔍🎯 پیدا کردن همچت\n\n✍️ یوزرنیم یا آیدی عددی هم‌چتی که می‌خوای بهش پیام ناشناس بدی یا کادو بفرستی رو بنویس 👇\n▪️ مثال یوزرنیم: @username\n▪️ مثال آیدی عددی: 123456789",
    "en": "🔍🎯 Find a member\n\n✍️ Type the username or numeric ID of the member you want to gift or message anonymously 👇\n▪️ Username: @username\n▪️ Numeric ID: 123456789",
    "ru": "🔍🎯 Найти участника\n\n✍️ Введите @username или числовой ID участника, которому хотите отправить подарок или анонимное сообщение 👇"
  },
  "find_hamchat_miss": {
    "fa": "😕🔍 همچتی با این یوزرنیم یا آیدی عضو ربات نیست.\n\n💡 یوزرنیم رو دوباره با دقت بنویس (با @ یا بدون @).\n🔒 فقط یوزرنیم کسی که عضو ربات هست نتیجه میده.",
    "en": "😕🔍 No member with this username or ID is on the bot.\n\n💡 Double-check the username (with or without @).\nOnly members of the bot can be found.",
    "ru": "😕🔍 Участника с таким username или ID нет в боте.\n\n💡 Проверьте username (с @ или без)."
  },
  "find_hamchat_rate": {
    "fa": "⏳ کمی صبر کن؛ چند دقیقه بعد دوباره جستجو کن 🔍",
    "en": "⏳ Hold on — try again in a few minutes 🔍",
    "ru": "⏳ Подождите — повторите через пару минут 🔍"
  },
  "find_hamchat_self": {
    "fa": "😄🙂 این همچت خودتی! 😄\nنمی‌تونی به خودت پیام ناشناسیا کادو بفرستی 💙",
    "en": "😄🙂 That's you! You can't gift or message yourself 💙",
    "ru": "😄🙂 Это вы! Себе подарок и анонимное сообщение не отправить 💙"
  },
  "flow_cancelled": {
    "fa": "✅ لغو شد. هر وقت خواستی از منوی اصلی ادامه بده.",
    "en": "✅ Cancelled. Continue from the main menu whenever you like.",
    "ru": "✅ Отменено. Продолжайте из главного меню."
  },
  "free_gift_ok": {
    "fa": "🎁 {coins} سکه رایگان به هم‌چتت هدیه داده شد.",
    "en": "🎁 {coins} coins were gifted to your chat partner for free.",
    "ru": "🎁 {coins} монет подарено вашему собеседнику бесплатно."
  },
  "free_topup_ok": {
    "fa": "✅ {coins} سکه بدون پرداخت به کیف پولت اضافه شد (سوپر ادمین).",
    "en": "✅ {coins} coins added to your wallet with no payment (super admin).",
    "ru": "✅ {coins} монет зачислено без оплаты (супер админ)."
  },
  "friend_added": {
    "fa": "✅👥 «{name}» به لیست دوستانت اضافه شد!\n💌 از لیست دوستان می‌تونی هر وقت خواستی بهش پیام ناشناس بدی.",
    "en": "✅👥 \"{name}\" was added to your friends list!\n💌 Message them anonymously anytime from the friends list.",
    "ru": "✅👥 «{name}» добавлен в друзья!\n💌 Отправляйте анонимные сообщения в любой момент."
  },
  "friend_added_via_link": {
    "fa": "✅ دوستی ثبت شد. حالا در فهرست دوستان یکدیگر هستید.",
    "en": "✅ You are now friends — both lists updated.",
    "ru": "✅ Дружба подтверждена — списки обновлены."
  },
  "friend_already": {
    "fa": "شما قبلاً دوست هستید.",
    "en": "You are already friends.",
    "ru": "Вы уже друзья."
  },
  "friend_exists": {
    "fa": "😊👤 این همچت از قبل توی لیست دوستانته!",
    "en": "😊👤 This user is already in your friends list!",
    "ru": "😊👤 Этот пользователь уже в друзьях!"
  },
  "friend_gone": {
    "fa": "⚠️ این همچت دیگه در ربات عضو نیست؛ از لیست دوستان حذفش کن.",
    "en": "⚠️ This user is no longer a member; remove them from your list.",
    "ru": "⚠️ Пользователя больше нет; удалите его из списка."
  },
  "friend_invite_open": {
    "fa": "👥 «{name}» تو را به دوستی دعوت کرده است.\nبرای پذیرش، دکمهٔ زیر را بزن:",
    "en": "👥 «{name}» invited you to be friends.\nPress the button below to accept:",
    "ru": "👥 «{name}» приглашает вас в друзья.\nНажмите кнопку ниже:"
  },
  "friend_link_text": {
    "fa": "🔗 لینک دعوت دوستی تو (قابل استفادهٔ مکرر):\n{link}\n\nهرکس با این لینک بیاید، می‌تواند دوستی را بپذیرد؛ پذیرش همیشه با دکمهٔ «قبول دوستی» انجام می‌شود.",
    "en": "🔗 Your friendship invitation link (reusable):\n{link}\n\nAnyone opening it can accept with the explicit «Accept friendship» button — no one is befriended automatically.",
    "ru": "🔗 Ваша ссылка-приглашение (многоразовая):\n{link}\n\nПринять дружбу можно только кнопкой «Принять дружбу»."
  },
  "friend_menu_title": {
    "fa": "👥 {name}\nیک گزینه را انتخاب کن:",
    "en": "👥 {name}\nPick an option:",
    "ru": "👥 {name}\nВыберите:"
  },
  "friend_msg_intro": {
    "fa": "💌 پیام ناشناس برای «{name}»\n\n✍️ متن پیامت رو بنویس تا کاملاً ناشناس بهش برسه 🕶",
    "en": "💌 Anonymous message to \"{name}\"\n\n✍️ Write your text — it will be delivered anonymously 🕶",
    "ru": "💌 Анонимное сообщение для «{name}»\n\n✍️ Напишите текст — он будет доставлен анонимно 🕶"
  },
  "friend_play_title": {
    "fa": "🎮 بازی با {name}\nیک بازی را انتخاب کن — اتاق دوستان رایگان است.",
    "en": "🎮 Play with {name}\nPick a game — friend rooms are free.",
    "ru": "🎮 Игра с {name}\nВыберите игру — комнаты друзей бесплатны."
  },
  "friend_remove_confirm": {
    "fa": "🗑 «{name}» از فهرست دوستان تو حذف شود؟\n(فقط برای تو حذف می‌شود؛ فهرست او تغییری نمی‌کند.)",
    "en": "🗑 Remove «{name}» from your friends?\n(Only your list changes; theirs stays intact.)",
    "ru": "🗑 Удалить «{name}» из списка друзей?\n(Изменится только ваш список.)"
  },
  "friend_removed": {
    "fa": "🗑✅ «{name}» از لیست دوستانت حذف شد.",
    "en": "🗑✅ \"{name}\" was removed from your friends list.",
    "ru": "🗑✅ «{name}» удалён из друзей."
  },
  "friend_room_closed": {
    "fa": "🚪 از اتاق بازی خارج شدی. امیدواریم خوش گذشته باشه 🌟",
    "en": "🚪 You left the room. Hope you had fun 🌟",
    "ru": "🚪 Вы вышли из комнаты. Надеемся, было весело 🌟"
  },
  "friend_room_idle": {
    "fa": "⌛ اتاق بازی به خاطر بی‌فعالیتی بسته شد.\n🎮 هر وقت خواستی یه دعوت تازه بفرست 👇",
    "en": "⌛ The game room closed after inactivity.\n🎮 Send a fresh invite any time 👇",
    "ru": "⌛ Комната закрыта из-за бездействия.\n🎮 Отправьте новое приглашение 👇"
  },
  "friend_room_panel_title": {
    "fa": "🎮💞 اتاق خصوصی تو و «{name}»\nهر پیامی بفرستی مستقیم برای دوستت می‌ره و همهٔ بازی‌ها اینجا رایگانه 🎁\nهر وقت خواستی با «🚪 پایان اتاق بازی» خارج شو 👇",
    "en": "🎮💞 Private room with «{name}»\nEverything you send goes straight to your friend and every game here is free 🎁\nLeave any time with «🚪 Leave the room» 👇",
    "ru": "🎮💞 Приватная комната с «{name}»\nВсё, что вы отправите, получит друг, и все игры здесь бесплатны 🎁\nВыйти можно кнопкой «🚪 Выйти из комнаты» 👇"
  },
  "friend_room_partner_left": {
    "fa": "🚪 دوستت اتاق بازی رو ترک کرد.\n🎮 برای یه بازی دیگه از «بازی با دوستان» یه دعوت تازه بفرست.",
    "en": "🚪 Your friend left the room.\n🎮 Send a fresh invite from «Play with friends» for another game.",
    "ru": "🚪 Друг вышел из комнаты.\n🎮 Отправьте новое приглашение из «Играть с друзьями»."
  },
  "friend_search_prompt": {
    "fa": "🔎 نام یا شناسهٔ دوست را بفرست (فهرست دوستان جستجو می‌شود):",
    "en": "🔎 Send a friend's name or id (searches your friends only):",
    "ru": "🔎 Отправьте имя или id друга (поиск только среди друзей):"
  },
  "friends_empty": {
    "fa": "📭 هنوز دوستی توی لیستت نیست!\n\n💡 در حین گفتگو، دکمه «➕ افزودن به لیست دوستان» رو بزن تا هم‌چت‌های خوبت ذخیره بشن.",
    "en": "📭 No friends in your list yet!\n\n💡 While chatting, tap \"➕ Add to friends\" to save good partners.",
    "ru": "📭 Пока никого нет!\n\n💡 Во время чата нажмите «➕ В друзья», чтобы сохранить собеседника."
  },
  "friends_empty_explained": {
    "fa": "👥 هنوز دوستی اضافه نکرده‌ای.\nبا «➕ افزودن دوست» یک لینک دعوت بساز و برای دوستانت بفرست؛ وقتی قبول کنند، اینجا دیده می‌شوند.",
    "en": "👥 No friends yet.\nTap «➕ Add friend» to create an invitation link and send it to people — accepted invitations appear here.",
    "ru": "👥 Друзей пока нет.\nНажмите «➕ Добавить друга», создайте ссылку и отправьте её — принявшие приглашение появятся здесь."
  },
  "friends_title": {
    "fa": "👥✨ لیست دوستان تو\n\n🔮 با هر دوست می‌تونی هر وقت خواستی پیام ناشناس بفرستی — حتی اگه هفته‌ها از گفتگوت گذشته باشه!\n\n👥 تعداد دوستان: {count}",
    "en": "👥✨ Your friends list\n\n🔮 You can send an anonymous message to any friend anytime — even weeks later!\n\n👥 Friends: {count}",
    "ru": "👥✨ Список друзей\n\n🔮 Любому другу можно отправить анонимное сообщение в любой момент!\n\n👥 Друзей: {count}"
  },
  "game_gate_teaser": {
    "fa": "🎮 یکی از دوستات تو رو به بازی در هم‌چت دعوت کرده!\n⏱ اول ثبت‌نام ۳۰ ثانیه‌ای رو کامل کن؛ بلافاصله بعدش وارد اتاق بازی می‌شی.",
    "en": "🎮 A friend invited you to play on HamChat!\n⏱ Finish the 30-second signup first — you'll enter the game room right after.",
    "ru": "🎮 Друг пригласил вас поиграть!\n⏱ Сначала пройдите регистрацию за 30 секунд — сразу после неё вы попадёте в комнату."
  },
  "gender_filter_q": {
    "fa": "🎯🔍 دنبال چه کسی باشیم؟\n\n▪️ ✅ گزینه «همه» رایگانه.\n▪️ 💎 فیلترهای جنسیت {cost} سکه هزینه دارن که فقط در صورت اتصال موفق پرداخت می‌شه (جستجوی ناموفق رایگانه 😉)",
    "en": "🎯🔍 Who should we look for?\n\n▪️ ✅ \"Everyone\" is free.\n▪️ 💎 Gender filters cost {cost} coins, charged only on a successful match (failed searches are free 😉)",
    "ru": "🎯🔍 Кого искать?\n\n▪️ ✅ «Все» — бесплатно.\n▪️ 💎 Фильтры пола — {cost} монет, только при успешном соединении 😉"
  },
  "gf_boys": {
    "fa": "👦 فقط پسر",
    "en": "👦 Boys only",
    "ru": "👦 Только мальчики"
  },
  "gf_everyone": {
    "fa": "👥 همه (رایگان)",
    "en": "👥 Everyone (free)",
    "ru": "👥 Все (бесплатно)"
  },
  "gf_girls": {
    "fa": "👧 فقط دختر",
    "en": "👧 Girls only",
    "ru": "👧 Только девочки"
  },
  "gift_catalog_title": {
    "fa": "🎁💎 هدیه به «{name}»\n\n🪙 موجودی تو: {coins} سکه\n🎯 هدیه رو انتخاب کن؛ گیرنده و قیمت قبل از پرداخت تأیید می‌شه 👇",
    "en": "🎁💎 Gift for \"{name}\"\n\n🪙 Your balance: {coins} coins\n🎯 Pick a gift; recipient and price are confirmed before payment 👇",
    "ru": "🎁💎 Подарок для «{name}»\n\n🪙 Баланс: {coins} монет\n🎯 Выберите подарок; получатель и цена подтверждаются до оплаты 👇"
  },
  "gift_coin_title": {
    "fa": "🪙 خرید سکه برای هم‌چت\n💳 فقط با پرداخت واقعی (استارز / تومان) — از کیف‌پول تو کسر نمی‌شود.",
    "en": "🪙 Buy coins for your chat\n💳 Real payment only (Stars / Toman) — never from your wallet.",
    "ru": "🪙 Монеты для чата\n💳 Только реальная оплата (Stars / Toman) — не из кошелька."
  },
  "gift_hist_empty": {
    "fa": "{view}\nهنوز هدیه‌ای ثبت نشده است.",
    "en": "{view}\nNo gifts recorded yet.",
    "ru": "{view}\nПодарков пока нет."
  },
  "gift_hist_received": {
    "fa": "هدیه‌های دریافتی",
    "en": "Received gifts",
    "ru": "Полученные подарки"
  },
  "gift_hist_sent": {
    "fa": "هدیه‌های ارسالی",
    "en": "Sent gifts",
    "ru": "Отправленные подарки"
  },
  "gift_hist_title": {
    "fa": "{view}\n{items}",
    "en": "{view}\n{items}",
    "ru": "{view}\n{items}"
  },
  "gift_note_ask": {
    "fa": "✍️💌 متن پیامی که همراه هدیه برای همچتت میره رو بنویس (حداکثر ۳۰۰ کاراکتر):\n\n💡 برای انصراف «لغو» رو بزن.",
    "en": "✍️💌 Write the message that will be delivered with your gift (max 300 chars):\n\n💡 Send «لغو» to cancel.",
    "ru": "✍️💌 Напишите сообщение, которое уйдёт вместе с подарком (до 300 символов):\n\n💡 «لغو» — отмена."
  },
  "gift_note_line": {
    "fa": "💌 پیام همراه هدیه:",
    "en": "💌 Message with the gift:",
    "ru": "💌 Сообщение к подарку:"
  },
  "gift_note_removed": {
    "fa": "🗑 پیام همراه حذف شد. حالا هدیه رو تأیید کن 👇",
    "en": "🗑 Message removed. Confirm the gift 👇",
    "ru": "🗑 Сообщение удалено. Подтвердите подарок 👇"
  },
  "gift_note_saved": {
    "fa": "✅ پیام همراه هدیه ذخیره شد! حالا هدیه رو تأیید کن 👇",
    "en": "✅ Message saved! Confirm the gift 👇",
    "ru": "✅ Сообщение сохранено! Подтвердите подарок 👇"
  },
  "gift_popup_none": {
    "fa": "🎁 هنوز هدیه‌ای در این گفتگو ثبت نشده است.",
    "en": "🎁 No gifts recorded in this conversation yet.",
    "ru": "🎁 В этом разговоре подарков пока нет."
  },
  "gift_received": {
    "fa": "🎉🎁 هدیه گرفتی!\n🥰 هم‌چت ناشناست برات {coins} سکه هدیه فرستاد. چقدر مهربون! 💝",
    "en": "🎉🎁 You received a gift!\n🥰 Your anonymous partner gifted you {coins} coins. How kind! 💝",
    "ru": "🎉🎁 Вам подарок!\n🥰 Анонимный собеседник подарил {coins} монет. 💝"
  },
  "gift_sent_payer": {
    "fa": "🎁🚀 هدییت با موفقیت اهدا شد!\n😊 هم‌چتت {coins} سکه کادو گرفت. چه کار قشنگی! ✨",
    "en": "🎁🚀 Your gift was delivered!\n😊 Your partner received {coins} coins. How sweet! ✨",
    "ru": "🎁🚀 Подарок доставлен!\n😊 Собеседник получил {coins} монет. ✨"
  },
  "gift_title": {
    "fa": "🎁💎 هدیه به هم‌چت\n\n✨ می‌تونی با پرداخت، سکه هدیه به هم‌چتت بدی!\n💡 نمونه: با پرداخت {price}، {coins} سکه به هم‌چتت هدیه داده می‌شه 🎉\n\n🎯 بسته هدییت رو انتخاب کن 👇",
    "en": "🎁💎 Gift to your partner\n\n✨ Pay to gift coins to your chat partner!\n💡 Example: pay {price} to gift {coins} coins 🎉\n\n🎯 Choose a gift package 👇",
    "ru": "🎁💎 Подарок собеседнику\n\n✨ Оплатите и подарите монеты!\n💡 Пример: {price} = {coins} монет 🎉\n\n🎯 Выберите пакет 👇"
  },
  "girl": {
    "fa": "👧 دختر",
    "en": "👧 Girl",
    "ru": "👧 Девочка"
  },
  "guess_correct_word": {
    "fa": "🎉 آفرین! درست حدس زدی: {word}",
    "en": "🎉 Correct! You guessed: {word}",
    "ru": "🎉 Верно! Ответ: {word}"
  },
  "guess_wrong_word": {
    "fa": "❌ اشتباه بود؛ دوباره تلاش کن.",
    "en": "❌ Wrong guess — try again.",
    "ru": "❌ Неверно — попробуйте ещё."
  },
  "help_body": {
    "fa": "❓📖 راهنمای کامل ربات چت ناشناس هم‌چت\n\n🎯 چطور کار می‌کنه؟\nروی «جستجوی هم‌چت» بزن تا رباتت رو با یک همچت تصادفی در تلگرام کاملاً ناشناس وصل کنه 🎭\n🛡 هویتت محفوظ می‌مونه؛ فقط نام، سن، جنسیت و بیوگرافی‌ای که خودت وارد کردی نمایش داده می‌شه ✨\n\n🪙 سکه‌ها به چه دردی می‌خورن؟\n• 💬 ارسال هر پیام ۱ سکه هزینه داره (دستورات و دکمه‌ها رایگان‌ان)\n• 🎯 فیلتر جنسیت در جستجو ۵ سکه (فقط در صورت اتصال موفق)\n• 🪙 سکه رایگان: پاداش روزانه و دعوت دوستان! 🔥\n\n💌 امکانات ویژه:\n• 🔗 لینک ناشناس: لینک‌هات رو به اشتراک بذار تا دیگران برات پیام ناشناس بفرستن (/link)\n• 🎯 پیام ناشناس به همچت: با یوزرنیم یا آیدی برای هر عضوی پیام بفرست (/msg)\n• 👥 لیست دوستان: هم‌چت‌های خوبت رو به لیست دوستانت اضافه کن و هر وقت خواستی بهشون پیام ناشناس بده\n• 🎁 هدیه: در حین گفتگو به هم‌چتت سکه هدیه بده (/gift)!\n\n📋 دستورات سریع:\n🔍 /search — جستجوی هم‌چت\n⏭ /next — همچت بعدی\n🛑 /stop — توقف جستجو یا گفتگو\n👤 /profile — پروفایل و تنظیمات\n🪙 /coins — موجودی سکه\n👛 /wallet — کیف پول و خرید سکه\n🎁 /bonus — پاداش روزانه\n👥 /referral — دعوت دوستان\n🔗 /link — لینک ناشناس\n💌 /msg — پیام ناشناس به همچت\n🎁 /gift — هدیه به هم‌چت\n🌐 /language — تغییر زبان\n📜 /rules — قوانین\n💳 /paysupport — پشتیبانی پرداخت\n🚩 /report — گزارش تخلف\n⛔ /block — مسدودسازی\n✍️ /appeal — اعتراض به مسدودی دائمی\n🛡 /admin — پنل مدیریت (مدیران)\n\n💡✨ همه این کارها با دکمه‌های شیشه‌ای داخل منوها هم قابل انجام‌ان. شروع کن! 🚀",
    "en": "❓📖 Complete guide to HamChat — Anonymous Chat\n\n🎯 How does it work?\nTap \"Find partner\" and the bot connects you with a random user on Telegram completely anonymously 🎭\n🛡 Only the name, age, gender and bio you provided are shown ✨\n\n🪙 What are coins for?\n• 💬 Each message costs 1 coin (commands and buttons are free)\n• 🎯 Gender filter costs 5 coins (only on successful match)\n• 🎁 Free coins: daily bonus and inviting friends! 🔥\n\n💌 Special features:\n• 🔗 Anonymous link: share your links to receive anonymous messages (/link)\n• 🎯 Direct anonymous message: message any member by @username or ID (/msg)\n• 👥 Friends list: save great partners and message them anonymously anytime\n• 🎁 Gifts: send coins to your partner during a chat (/gift)!\n\n📋 Commands:\n🔍 /search ⏭ /next 🛑 /stop 👤 /profile 🪙 /coins 🛒 /store 🎁 /bonus 👥 /referral 🔗 /link 💌 /msg 🎁 /gift 🌐 /language 📜 /rules 💳 /paysupport 🚩 /report ⛔ /block ✍️ /appeal 🛡 /admin\n\n💡✨ Everything is also doable via the inline buttons. Enjoy! 🚀",
    "ru": "❓📖 Полное руководство\n\n🎯 Нажмите «Поиск» — бот соединит вас со случайным пользователем из Telegram анонимно 🎭\n🛡 Видны только имя, возраст, пол и био ✨\n\n🪙 Монеты:\n• 💬 Сообщение — 1 монета (команды бесплатны)\n• 🎯 Фильтр пола — 5 монет (при успехе)\n• 🎁 Бесплатные: бонус и приглашения! 🔥\n\n💌 Возможности:\n🔗 Анонимная ссылка (/link), 🎯 прямое сообщение (/msg), 👥 список друзей, 🎁 подарки (/gift)\n\n📋 Команды: 🔍 /search ⏭ /next 🛑 /stop 👤 /profile 🪙 /coins 🛒 /store 🎁 /bonus 👥 /referral 🔗 /link 💌 /msg 🎁 /gift 🌐 /language 📜 /rules 💳 /paysupport 🚩 /report ⛔ /block ✍️ /appeal 🛡 /admin\n\n💡✨ Всё доступно через кнопки. Приятного общения! 🚀"
  },
  "home_more_title": {
    "fa": "☰✨ امکانات بیشتر هم‌چت\nیکی رو انتخاب کن 👇",
    "en": "☰✨ More HamChat features\nPick one 👇",
    "ru": "☰✨ Другие функции HamChat\nВыберите 👇"
  },
  "in_chat_panel_title": {
    "fa": "💬✨ در حال گفتگو با «{name}» هستی!\nهر متنی یا رسانه‌ای بفرستی مستقیم برای هم‌چتت ارسال می‌شه 🕶\n🎯 از دکمه‌های گفتگومحور زیر برای داغ‌تر کردن گپ استفاده کن 👇",
    "en": "💬✨ You are chatting with \"{name}\"!\nAnything you send goes anonymously to your partner 🕶\n🎯 Use the conversation buttons below 👇",
    "ru": "💬✨ Вы в чате с «{name}»!\nВсё, что вы отправите, анонимно получит собеседник 🕶\n🎯 Используйте кнопки чата ниже 👇"
  },
  "invalid_input": {
    "fa": "❌😕 ورودی نامعتبره. لطفاً دوباره و طبق راهنما تلاش کن 💪",
    "en": "❌😕 Invalid input. Please try again following the guide 💪",
    "ru": "❌😕 Неверный ввод. Попробуйте снова 💪"
  },
  "invite_btn": {
    "fa": "⚡ اتصال سریع",
    "en": "⚡ Quick connect",
    "ru": "⚡ Быстрое соединение"
  },
  "invite_joined": {
    "fa": "✅🚀 به صف جستجو اضافه شدی. در حال یافتن هم‌چت... 🔍",
    "en": "✅🚀 You joined the search queue. Finding a partner... 🔍",
    "ru": "✅🚀 Вы в очереди. Ищем собеседника... 🔍"
  },
  "invite_msg": {
    "fa": "🔔⚡ یه همچت ناشناس در انتظار اتصاله!\n\n🚀 آماده یک گفتگوی ناشناس جدیدی؟ با یک کلیک به صف جستجو بپیوند 👇",
    "en": "🔔⚡ An anonymous user is waiting to connect!\n🚀 Ready for a new anonymous chat? Join the search queue with one tap 👇",
    "ru": "🔔⚡ Анонимный пользователь ждёт связи!\n🚀 Готовы к новому чату? Присоединяйтесь 👇"
  },
  "invoice_desc": {
    "fa": "خرید سکه برای چت ناشناس هم‌چت",
    "en": "HamChat Anonymous Chat coin purchase",
    "ru": "Покупка монет HamChat"
  },
  "kb_home_ready": {
    "fa": "🏠 منوی اصلی پایین صفحه آماده‌ست 👇",
    "en": "🏠 The main menu is at the bottom of the screen 👇",
    "ru": "🏠 Главное меню внизу экрана 👇"
  },
  "language_set": {
    "fa": "✅🌐 زبان به فارسی تغییر یافت.",
    "en": "✅🌐 Language changed to English.",
    "ru": "✅🌐 Язык изменён на русский."
  },
  "like_done": {
    "fa": "❤️ لایک شد",
    "en": "❤️ Liked",
    "ru": "❤️ Лайк"
  },
  "like_received": {
    "fa": "❤️ یه نفر پروفایلت رو لایک کرد!\n💖 مجموع لایک‌هات: {count}",
    "en": "❤️ Someone liked your profile!\n💖 Your total likes: {count}",
    "ru": "❤️ Кто-то лайкнул ваш профиль!\n💖 Всего лайков: {count}"
  },
  "like_unavailable": {
    "fa": "این کارت دیگه فعال نیست.",
    "en": "This card is no longer active.",
    "ru": "Эта карточка больше не активна."
  },
  "like_undone": {
    "fa": "🤍 لایک برداشته شد",
    "en": "🤍 Like removed",
    "ru": "🤍 Лайк убран"
  },
  "lvl_chatter": {
    "fa": "💬 چت‌بان",
    "en": "💬 Chatter",
    "ru": "💬 Собеседник"
  },
  "lvl_master": {
    "fa": "👑 استاد ناشناس",
    "en": "👑 Anonymous master",
    "ru": "👑 Мастер анонимности"
  },
  "lvl_newbie": {
    "fa": "🌱 تازه‌وارد",
    "en": "🌱 Newcomer",
    "ru": "🌱 Новичок"
  },
  "lvl_pro": {
    "fa": "🔥 هم‌چت‌بان حرفه‌ای",
    "en": "🔥 Pro chatter",
    "ru": "🔥 Профи"
  },
  "main_menu": {
    "fa": "🏠✨ منوی اصلی هم‌چت\n🎯 از دکمه‌های زیر استفاده کن 👇",
    "en": "🏠✨ HamChat main menu\n🎯 Use the buttons below 👇",
    "ru": "🏠✨ Главное меню HamChat\n🎯 Используйте кнопки ниже 👇"
  },
  "maintenance": {
    "fa": "🔧⏳ الان ربات در حالت تعمیر و نگهداریه.\n🌟 کمی بعد دوباره سر بزن — به‌زودی برمی‌گردیم! 🙏",
    "en": "🔧⏳ The bot is under maintenance.\n🌟 Please check back soon! 🙏",
    "ru": "🔧⏳ Бот на обслуживании. Скоро вернёмся! 🙏"
  },
  "matched": {
    "fa": "💬✅ وصل شدی!\n\n👤 نام: {name}\n🎂 سن: {age}\n🚻 {gender}\n📝 {bio}\n\n🔥 هر چی بفرستی (متن، عکس، ویس، ویدیو و...) کاملاً ناشناس برای طرف مقابل ارسال می‌شه 🕶\n🎯 برای رفتن به همچت بعدی، دکمه «همچت بعدی» رو بزن ⏭",
    "en": "💬✅ Connected!\n\n👤 Name: {name}\n🎂 Age: {age}\n🚻 {gender}\n📝 {bio}\n\n🔥 Everything you send (text, photos, voice, video...) is relayed completely anonymously 🕶\n🎯 Use \"Next\" to move to another user ⏭",
    "ru": "💬✅ Соединение установлено!\n\n👤 Имя: {name}\n🎂 Возраст: {age}\n🚻 {gender}\n📝 {bio}\n\n🔥 Всё, что отправите, пересылается полностью анонимно 🕶\n🎯 Кнопка «Следующий» — сменить собеседника ⏭"
  },
  "msg_not_delivered": {
    "fa": "⚠️ پیامت به هم‌چت نرسید (مشکل موقت ارتباط). هزینه‌اش برگشت داده شد؛ چند لحظه بعد دوباره بفرست 🔁",
    "en": "⚠️ Your message didn't reach your partner (temporary connection issue). It was not charged — please send it again in a moment 🔁",
    "ru": "⚠️ Сообщение не доставлено (временная ошибка связи). Монеты возвращены — отправьте ещё раз чуть позже 🔁"
  },
  "msg_rejected_contact": {
    "fa": "🚫📵 اشتراک‌گذاری اطلاعات تماس (لینک، شماره تلفن، ایمیل، آیدی شبکه‌های اجتماعی) طبق قوانین ممنوعه.\n💡🛡 امنیتت برای ما مهمه؛ گفتگو فقط داخل همین ربات انجام می‌شه.",
    "en": "🚫📵 Sharing contact information (links, phone numbers, emails, social IDs) is against the rules.\n💡🛡 Your safety matters; conversations stay inside this bot.",
    "ru": "🚫📵 Передача контактных данных запрещена правилами.\n💡🛡 Ваша безопасность важна; общение происходит только внутри бота."
  },
  "msg_rejected_media": {
    "fa": "🚫📷 ارسال این نوع رسانه در حال حاضر توسط مدیریت غیرفعال شده است. لطفاً بعداً دوباره تلاش کن ⏳",
    "en": "🚫📷 This media type is currently disabled by the administration. Please try again later ⏳",
    "ru": "🚫📷 Этот тип медиа сейчас отключён администрацией. Попробуйте позже ⏳"
  },
  "msg_rejected_media_big": {
    "fa": "🚫📦 حجم فایل بیش از حد مجازه (حداکثر ۲۰ مگابایت)",
    "en": "🚫📦 File is too large (max 20 MB)",
    "ru": "🚫📦 Файл слишком большой (макс. 20 МБ)"
  },
  "msg_rejected_profanity": {
    "fa": "🚫😠 پیامت به دلیل استفاده از الفاظ نامناسب ارسال نشد.\n⚠️ تکرار این رفتار باعث محدودیت موقت و سپس مسدود شدن حسابت می‌شه. لطفاً با احترام گفتگو کن 🙏",
    "en": "🚫😠 Your message was not delivered due to inappropriate language.\n⚠️ Repeating this will lead to restrictions and then a ban. Please chat respectfully 🙏",
    "ru": "🚫😠 Сообщение не отправлено из-за нецензурной лексики.\n⚠️ Повтор ведёт к ограничениям и блокировке. Общайтесь уважительно 🙏"
  },
  "msg_rejected_type": {
    "fa": "🚫 این نوع پیام (مثل تاس، نظرسنجی، استوری یا مکان‌نما) در چت ناشناس ارسال نمی‌شه.\n💡 متن، عکس، ویس، ویدیو، گیف و فایل قابل ارسالن ✅",
    "en": "🚫 This kind of message (dice, poll, story, venue…) can't be sent in an anonymous chat.\n💡 Text, photos, voice, video, GIFs and files work ✅",
    "ru": "🚫 Такой тип сообщения (кубик, опрос, история, место…) нельзя отправить в анонимном чате.\n💡 Текст, фото, голос, видео, GIF и файлы — можно ✅"
  },
  "name_age_changed": {
    "fa": "✅🎉 تغییر با موفقیت انجام شد و {cost} سکه از کیفتم کسر شد.",
    "en": "✅🎉 Changed successfully; {cost} coins were deducted.",
    "ru": "✅🎉 Изменено; списано {cost} монет."
  },
  "name_rejected": {
    "fa": "🚫📛 این نام نمایشی به دلیل داشتن واژگان نامناسب پذیرفته نمی‌شه.\n🙏 لطفاً یک نام مناسب انتخاب کن و دوباره بفرست:",
    "en": "🚫📛 This display name was rejected because it contains inappropriate words.\n🙏 Please pick a proper name and send it again:",
    "ru": "🚫📛 Это имя отклонено: оно содержит неприемлемые слова.\n🙏 Пожалуйста, выберите корректное имя:"
  },
  "next_wait": {
    "fa": "⏳ برای رفتن به هم‌چت بعدی، {seconds} ثانیه دیگر صبر کن.",
    "en": "⏳ Wait {seconds} more seconds before skipping.",
    "ru": "⏳ До смены собеседника осталось {seconds} сек."
  },
  "no": {
    "fa": "❌ لغو",
    "en": "❌ Cancel",
    "ru": "❌ Отмена"
  },
  "no_active_ban": {
    "fa": "✅👌 هیچ مسدودی دائمی فعالی نداری که نیاز به اعتراض داشته باشه.",
    "en": "✅👌 You have no active permanent ban to appeal.",
    "ru": "✅👌 Нет активной перманентной блокировки."
  },
  "no_coins": {
    "fa": "🪙😞 سکه کافی برای این کار نداری.\n\n💡 راه‌های دریافت سکه:\n🎁 سکه رایگان (پاداش روزانه و دعوت دوستان)\n🛒 خرید از کیف پول",
    "en": "🪙😞 Not enough coins.\n\n💡 Ways to get coins:\n🎁 Get rewards (daily bonus & inviting friends)\n🛒 Buy from the wallet",
    "ru": "🪙😞 Недостаточно монет.\n\n💡 Способы получить:\n🎁 Награды (бонус и приглашения)\n🛒 Магазин"
  },
  "not_in_chat": {
    "fa": "🤔💬 الان در هیچ گفتگویی نیستی.\n🚀 برای شروع یک گفتگوی ناشناس جدید، دکمه زیر رو بزن 👇",
    "en": "🤔💬 You are not in any chat right now.\n🚀 Tap below to start a new anonymous chat 👇",
    "ru": "🤔💬 Сейчас вы не в чате.\n🚀 Нажмите ниже, чтобы начать новый чат 👇"
  },
  "notify_anon": {
    "fa": "پیام‌های ناشناس",
    "en": "Anonymous messages",
    "ru": "Анонимные сообщения"
  },
  "notify_friends": {
    "fa": "اعلان‌های دوستان",
    "en": "Friend-related actions",
    "ru": "События друзей"
  },
  "notify_games": {
    "fa": "درخواست‌ها و اعلان‌های بازی",
    "en": "Game requests and notices",
    "ru": "Игровые запросы"
  },
  "notify_gifts": {
    "fa": "اعلان‌های هدیه",
    "en": "Gifts",
    "ru": "Подарки"
  },
  "notify_prefs_title": {
    "fa": "🔔 اعلان‌ها\nهر دسته را می‌توانی خاموش کنی؛ عملکردهای اصلی ربات (تحویل هدیه، درخواست‌ها، پیام‌ها) همیشه انجام می‌شوند.",
    "en": "🔔 Notifications\nToggle any category; core operations (gifts, requests, messages) are never blocked by these settings.",
    "ru": "🔔 Уведомления\nКатегории можно отключать; основные операции никогда не блокируются."
  },
  "partner_left": {
    "fa": "🔚💨 طرف مقابل گفتگو رو ترک کرد.\n🔍 برای پیدا کردن هم‌چت جدید، دکمه زیر رو بزن 👇",
    "en": "🔚💨 Your partner left the chat.\n🔍 Tap below to find a new partner 👇",
    "ru": "🔚💨 Собеседник покинул чат.\n🔍 Нажмите ниже, чтобы найти нового 👇"
  },
  "partner_unreachable": {
    "fa": "🔌 هم‌چتت دیگه در دسترس نیست (ربات رو بسته یا حسابش غیرفعال شده)، برای همین گفتگو تموم شد. هزینهٔ آخرین پیامت برگشت داده شد.\n🔍 برای پیدا کردن هم‌چت جدید دکمهٔ زیر رو بزن 👇",
    "en": "🔌 Your partner is no longer reachable (they blocked the bot or deactivated their account), so the chat has ended. Your last message was not charged.\n🔍 Tap below to find a new partner 👇",
    "ru": "🔌 Собеседник больше недоступен (заблокировал бота или удалил аккаунт), чат завершён. Последнее сообщение не списано.\n🔍 Нажмите ниже, чтобы найти нового собеседника 👇"
  },
  "pay_ok": {
    "fa": "✅🎉 پرداخت با موفقیت انجام شد و {coins} سکه به کیف پولت اضافه شد!\n🛍 از خریدت سپاسگزاریم! 🙏",
    "en": "✅🎉 Payment successful — {coins} coins added to your wallet!\n🛍 Thank you for your purchase! 🙏",
    "ru": "✅🎉 Оплата успешна — {coins} монет зачислено!\n🛍 Спасибо за покупку! 🙏"
  },
  "pay_stars": {
    "fa": "⭐ {stars} ستاره = {coins} سکه",
    "en": "⭐ {stars} Stars = {coins} coins",
    "ru": "⭐ {stars} звёзд = {coins} монет"
  },
  "pay_support_btn": {
    "fa": "📩 ساخت تیکت پشتیبانی پرداخت",
    "en": "📩 Create payment support ticket",
    "ru": "📩 Создать тикет"
  },
  "pay_unavailable": {
    "fa": "🔌💳 پرداخت با ستاره تلگرام الان فعال نیست.\n⏳ لطفاً بعداً تلاش کن یا با پشتیبانی تماس بگیر 🙏",
    "en": "🔌💳 Telegram Stars payments are currently disabled.\n⏳ Please try again later or contact support 🙏",
    "ru": "🔌💳 Оплата Telegram Stars сейчас отключена.\n⏳ Попробуйте позже или напишите в поддержку 🙏"
  },
  "payments_empty": {
    "fa": "پرداختی ثبت نشده است.",
    "en": "No payments yet.",
    "ru": "Платежей пока нет."
  },
  "payments_title": {
    "fa": "💳 پرداخت‌های موفق (ارزها جدا):\n{items}",
    "en": "💳 Successful payments (currencies separate):\n{items}",
    "ru": "💳 Успешные платежи (валюты раздельно):\n{items}"
  },
  "paysupport": {
    "fa": "💳🆘 پشتیبانی پرداخت\n\n😕 پرداخت انجام شده اما سکه‌ها به حسابت اضافه نشدن؟\n\n1️⃣ چند دقیقه صبر کن و موجودیت رو با /coins بررسی کن ⏳\n2️⃣ اگه مشکل ادامه داشت، با دکمه زیر یک تیکت پشتیبانی بساز تا کارشناسامون سریع رسیدگی کنن 🚀",
    "en": "💳🆘 Payment support\n\n😕 Paid but coins were not added?\n\n1️⃣ Wait a few minutes and check /coins ⏳\n2️⃣ If the problem persists, create a support ticket below — our team will handle it ASAP 🚀",
    "ru": "💳🆘 Поддержка оплат\n\n😕 Оплата прошла, но монеты не зачислены?\n\n1️⃣ Подождите и проверьте /coins ⏳\n2️⃣ Если проблема осталась, создайте тикет ниже 🚀"
  },
  "privacy_guide_text": {
    "fa": "🛡 راهنمای حریم خصوصی (بر اساس داده‌های فعلی محصول):\n\n🟢 نمایش داده می‌شود: نام نمایشی، سن، جنسیت، بیو، متن پروفایل، تعداد لایک‌های دریافتی، شمارندهٔ هدیه‌های دریافتی، ست فعال ایموجی اسم.\n🔴 نمایش داده نمی‌شود: گزارش‌ها و وضعیت مسدودسازی، علت پایان گفتگو، جزئیات کیف‌پول، تراکنش‌های سکه، پرداخت‌ها، ترجیحات اعلان، داده‌های رشد، تحلیلی، لاگ‌های داخلی.\n\nوضعیت خلاصهٔ سکه‌های هدیه‌ای: {state}",
    "en": "🛡 Privacy guide (mirrors the actual data model):\n\n🟢 Visible: display name, age, gender, bio, profile text, received like count, received gift counter, active name emoji set.\n🔴 Not visible: reports and block status, chat end reasons, wallet details, coin transactions, payments, notification preferences, growth data, analytics, internal logs.\n\nReceived-gift-coin summary: {state}",
    "ru": "🛡 Конфиденциальность (по реальной модели данных):\n\n🟢 Видно: имя, возраст, пол, био, текст профиля, число лайков, счётчик подарков, активный набор эмодзи.\n🔴 Не видно: жалобы и блокировки, причины завершения чата, кошелёк, транзакции, платежи, настройки уведомлений, аналитика, внутренние логи.\n\nСводка подаренных монет: {state}"
  },
  "privacy_off": {
    "fa": "نمایش خلاصهٔ سکه‌های هدیه‌ای غیرفعال است.",
    "en": "The received-gift-coin summary is hidden.",
    "ru": "Сводка подаренных монет скрыта."
  },
  "privacy_on": {
    "fa": "نمایش خلاصهٔ سکه‌های هدیه‌ای فعال است.",
    "en": "The received-gift-coin summary is shown.",
    "ru": "Сводка подаренных монет показывается."
  },
  "profile_card": {
    "fa": "👤✨ پروفایل تو\n\n📛 نام: {name}\n🎂 سن: {age}\n🚻 جنسیت: {gender}\n📝 بیوگرافی: {bio}\n🪙 موجودی: {coins} سکه\n{birthday}\n{stats}",
    "en": "👤✨ Your profile\n\n📛 Name: {name}\n🎂 Age: {age}\n🚻 Gender: {gender}\n📝 Bio: {bio}\n🪙 Balance: {coins} coins\n{birthday}\n{stats}",
    "ru": "👤✨ Ваш профиль\n\n📛 Имя: {name}\n🎂 Возраст: {age}\n🚻 Пол: {gender}\n📝 Био: {bio}\n🪙 Баланс: {coins} монет\n{birthday}\n{stats}"
  },
  "profile_card_v3": {
    "fa": "{header}\n\n{birthday}",
    "en": "{header}\n\n{birthday}",
    "ru": "{header}\n\n{birthday}"
  },
  "profile_likes_line": {
    "fa": "❤️ لایک‌های پروفایل: {count}",
    "en": "❤️ Profile likes: {count}",
    "ru": "❤️ Лайки профиля: {count}"
  },
  "profile_menu_title": {
    "fa": "⚙️🔧 مدیریت پروفایل\n🎯 از دکمه‌های زیر انتخاب کن 👇",
    "en": "⚙️🔧 Profile management\n🎯 Choose an option 👇",
    "ru": "⚙️🔧 Управление профилем 👇"
  },
  "profile_stats": {
    "fa": "📊 آمار: {chats} گفتگو | {messages} پیام | {level}",
    "en": "📊 Stats: {chats} chats | {messages} messages | {level}",
    "ru": "📊 Статистика: {chats} чатов | {messages} сообщений | {level}"
  },
  "profile_template_note": {
    "fa": " قالب پروفایل — پیش‌نمایش زنده با داده‌های خودت.\nدکمه‌های «لایک» و «هدیه» فقط ظاهری هستند و در این پیش‌نمایش کاری انجام نمی‌دهند.\n\n{header}",
    "en": " Profile template — live preview with your own data.\nThe Like and Gift buttons are APPEARANCE ONLY here.\n\n{header}",
    "ru": " Шаблон профиля — предпросмотр с вашими данными.\nКнопки «Лайк» и «Подарок» здесь только декоративные.\n\n{header}"
  },
  "profile_updated": {
    "fa": "✅🎉 پروفایلت با موفقیت به‌روزرسانی شد.",
    "en": "✅🎉 Profile updated.",
    "ru": "✅🎉 Профиль обновлён."
  },
  "referral_count": {
    "fa": "🏆👥 دعوت‌های موفق تو تا الان: {count} نفر",
    "en": "🏆👥 Your successful referrals so far: {count}",
    "ru": "🏆👥 Успешных приглашений: {count}"
  },
  "referral_info": {
    "fa": "👥🔥 دعوت دوستان = سکه بی‌نهایت!\n\n💰 به ازای هر دوست که با لینک تو بیاد و ثبت‌نامش رو کامل کنه، بعد از اولین گفتگوش {coins} سکه به کیف «هر دوتون» اضافه می‌شه! 🎉\n\n🔵✨ لینک اختصاصی تلگرام:\n{tg_link}\n\n📋 نحوه کار:\n1️⃣ لینکت رو برای دوستات بفرست یا بذار توی استوری 📤\n2️⃣ دوستت با لینکت وارد ربات بشه و ثبت‌نام کنه ✅\n3️⃣ بعد از اولین گفتگوی موفقش، {coins} سکه به هر دوتون داده می‌شه! 🎁",
    "en": "👥🔥 Invite friends = endless coins!\n\n💰 For every friend who joins via your link and completes signup, {coins} coins go to BOTH wallets after their first chat! 🎉\n\n🔵✨ Your Telegram link:\n{tg_link}\n\n📋 How it works:\n1️⃣ Share your link with friends or post it in your story 📤\n2️⃣ Your friend joins via your link and registers ✅\n3️⃣ After their first successful chat, both of you receive {coins} coins! 🎁",
    "ru": "👥🔥 Приглашайте друзей = бесконечные монеты!\n\n💰 За каждого друга, пришедшего по вашей ссылке и завершившего регистрацию, после его первого чата {coins} монет получат ОБА! 🎉\n\n🔵✨ Ссылка Telegram:\n{tg_link}\n\n📋 Как это работает:\n1️⃣ Отправьте друзьям ссылку или разместите в сторис 📤\n2️⃣ Друг регистрируется по вашей ссылке ✅\n3️⃣ После его первого чата вы ОБА получите {coins} монет! 🎁"
  },
  "referral_top": {
    "fa": "🏅 برترین دعوت‌کنندگان این ماه:\n{list}",
    "en": "🏅 Top inviters this month:\n{list}",
    "ru": "🏅 Лучшие приглашающие:\n{list}"
  },
  "referral_top_empty": {
    "fa": "🏅 هنوز کسی لیست برترین‌ها رو پر نکرده — تو اولین باش!",
    "en": "🏅 Nobody is on the top list yet — be the first!",
    "ru": "🏅 Список пуст — станьте первым!"
  },
  "reg_done": {
    "fa": "🎉🎊 ثبت‌نامت کامل شد!\n\n🎁 {coins} سکه خوش‌آمدگویی به کیفتم اضافه شد 🪙✨\n🚀 حالا می‌تونی اولین هم‌چت ناشناست رو پیدا کنی. موفق باشی! 🍀",
    "en": "🎉🎊 Registration complete!\n\n🎁 {coins} welcome coins were added to your wallet 🪙✨\n🚀 Now find your first anonymous partner. Good luck! 🍀",
    "ru": "🎉🎊 Регистрация завершена!\n\n🎁 {coins} приветственных монет зачислено 🪙✨\n🚀 Найдите первого собеседника. Удачи! 🍀"
  },
  "reg_photo_saved": {
    "fa": "✅📷 عکس پروفایلت ذخیره شد!",
    "en": "✅📷 Your profile photo was saved!",
    "ru": "✅📷 Ваше фото профиля сохранено!"
  },
  "reg_resume_hint": {
    "fa": "👋🧩 ثبت‌نامت نیمه‌کاره مونده بود!\n\n🔒 تا وقتی ثبت‌نام تموم نشه، امکانات ربات (جستجوی هم‌چت، کیف پول و...) غیرفعاله.\n✨ بیا از همون جا که مونده بودی ادامه بدیم — کمتر از یه دقیقه زمان می‌بره 👇",
    "en": "👋🧩 Your signup was left unfinished!\n\n🔒 Bot features (searching, wallet, ...) stay locked until registration completes.\n✨ Let's continue where you left off — takes less than a minute 👇",
    "ru": "👋🧩 Регистрация была не завершена!\n\n🔒 Функции бота (поиск, кошелёк и т.д.) закрыты до окончания регистрации.\n✨ Продолжим с того же места — меньше минуты 👇"
  },
  "report_abuse": {
    "fa": "🤬 محتوای توهین‌آمیز",
    "en": "🤬 Abusive content",
    "ru": "🤬 Оскорбления"
  },
  "report_bad_name": {
    "fa": "📛 نام نامناسب",
    "en": "📛 Inappropriate name",
    "ru": "📛 Неподходящее имя"
  },
  "report_confirm_title": {
    "fa": "✅ مرحله ۳ از ۳ — تأیید نهایی\n\nدلیل: {reason}\nمدرک:\n{evidence}\n\n⚠️ با زدن «تأیید»، اعلام می‌کنی این گزارش واقعیه. اگه ناظر تشخیص بده گزارش فیکه، با {limit} گزارش فیک {days} روز از گزارش‌دادن محروم می‌شی.",
    "en": "✅ Step 3 of 3 — final confirmation\n\nReason: {reason}\nEvidence:\n{evidence}\n\n⚠️ By tapping «Confirm» you declare this report is genuine. {limit} reports judged fake by a moderator suspend your reporting for {days} days.",
    "ru": "✅ Шаг 3 из 3 — подтверждение\n\nПричина: {reason}\nДоказательства:\n{evidence}\n\n⚠️ Подтверждая, вы заявляете, что жалоба правдива. {limit} ложные жалобы = запрет жалоб на {days} дн."
  },
  "report_daily_limit": {
    "fa": "🚫 در ۲۴ ساعت گذشته به سقف {n} گزارش رسیدی و فعلاً نمی‌تونی گزارش جدید ثبت کنی.\n⛔ اگه کسی اذیتت می‌کنه، «بلاک» رو بزن.",
    "en": "🚫 You reached the limit of {n} reports in 24 hours.\n⛔ If someone bothers you, use «Block».",
    "ru": "🚫 Лимит {n} жалоб за 24 часа исчерпан.\n⛔ Используйте «Блок»."
  },
  "report_done": {
    "fa": "🚩✅ گزارشت همراه با مدرک ثبت شد.\n\n🔍 یک ناظر پیام‌هایی که انتخاب کردی رو بررسی می‌کنه و تصمیم می‌گیره.\n⚖️ گزارش‌های درست باعث برخورد با متخلف می‌شن؛ گزارش‌های فیک برای خود گزارش‌دهنده محرومیت دارن.\n🙏 از کمکت به پاک موندن فضای گفتگو سپاسگزاریم!",
    "en": "🚩✅ Your report and its evidence were recorded.\n🔍 A moderator will review the messages you selected.\n⚖️ Genuine reports lead to action; fake reports get the reporter suspended.\n🙏 Thanks for keeping the community clean!",
    "ru": "🚩✅ Жалоба с доказательствами записана.\n🔍 Модератор проверит выбранные сообщения.\n⚖️ За ложные жалобы автор лишается права жаловаться.\n🙏 Спасибо за помощь!"
  },
  "report_dup": {
    "fa": "ℹ️😊 قبلاً این همچت رو در همین گفتگو گزارش کردی.\n✅ نگران نباش؛ گزارشت در صف بررسیه.",
    "en": "ℹ️😊 You already reported this user in this chat.\n✅ Your report is in the review queue.",
    "ru": "ℹ️😊 Вы уже жаловались на этого пользователя."
  },
  "report_expired": {
    "fa": "⌛ این فرم گزارش دیگه معتبر نیست (گفتگو تموم شده یا عوض شده). اگه هنوز لازمه، دوباره از دکمه «گزارش» شروع کن.",
    "en": "⌛ This report form is no longer valid (the chat ended or changed). Start again from «Report» if needed.",
    "ru": "⌛ Форма жалобы устарела. Начните заново с «Жалоба»."
  },
  "report_false_notice": {
    "fa": "⚠️ ناظر، گزارشی که ثبت کرده بودی رو نادرست (فیک) تشخیص داد.\n🚫 ثبت گزارش فیک باعث محرومیت از گزارش‌دادن و در صورت تکرار، مسدودی حساب می‌شه. لطفاً فقط تخلف واقعی رو گزارش کن.",
    "en": "⚠️ A moderator judged one of your reports to be false.\n🚫 Fake reports suspend your reporting and, if repeated, your account. Please only report real violations.",
    "ru": "⚠️ Модератор признал вашу жалобу ложной.\n🚫 Ложные жалобы ведут к запрету жалоб и блокировке."
  },
  "report_intro": {
    "fa": "🚩 ثبت گزارش تخلف — مرحله ۱ از ۳\n\n⚠️ قبل از ادامه بدون:\n• هر گزارش توسط ناظر و همراه با پیام‌های مدرک بررسی می‌شه.\n• گزارش فیک، شوخی یا از روی لجبازی باعث محرومیت خودت از گزارش‌دادن و در صورت تکرار، مسدودی حسابت می‌شه.\n• اگه فقط از هم‌چتت خوشت نیومده، «بعدی» یا «بلاک» کافیه؛ گزارش لازم نیست.\n\n👇 دلیل گزارش رو انتخاب کن:",
    "en": "🚩 Report a violation — step 1 of 3\n\n⚠️ Before you continue:\n• Every report is reviewed by a moderator together with the evidence messages.\n• Fake, joke or revenge reports get YOU suspended from reporting, and banned if repeated.\n• If you simply don't like your partner, use «Next» or «Block» — no report needed.\n\n👇 Choose the reason:",
    "ru": "🚩 Жалоба — шаг 1 из 3\n\n⚠️ Каждую жалобу проверяет модератор по доказательствам. За ложные жалобы вы лишаетесь права жаловаться, при повторе — блокировка. Если собеседник просто не понравился — нажмите «Далее» или «Блок».\n\n👇 Выберите причину:"
  },
  "report_name_evidence": {
    "fa": "📛 نام نمایشی هم‌چت: «{name}»",
    "en": "📛 Partner's display name: «{name}»",
    "ru": "📛 Имя собеседника: «{name}»"
  },
  "report_no_evidence": {
    "fa": "ℹ️ هم‌چتت هنوز پیامی نفرستاده (حداقل {n} پیام از طرف او لازمه)، پس چیزی برای گزارش «{reason}» وجود نداره.\n🚫 اگه نمی‌خوای باهاش حرف بزنی، از «بعدی» یا «بلاک» استفاده کن.",
    "en": "ℹ️ Your partner hasn't written anything yet (at least {n} message(s) from them are needed), so there is nothing to report as «{reason}».\n🚫 If you don't want to talk, use «Next» or «Block».",
    "ru": "ℹ️ Собеседник ещё ничего не написал (нужно минимум {n}), жаловаться не на что.\n🚫 Используйте «Далее» или «Блок»."
  },
  "report_other": {
    "fa": "📝 سایر",
    "en": "📝 Other",
    "ru": "📝 Другое"
  },
  "report_pick_required": {
    "fa": "☝️ برای ادامه حداقل یک پیام رو به‌عنوان مدرک انتخاب کن.",
    "en": "☝️ Select at least one message as evidence to continue.",
    "ru": "☝️ Отметьте хотя бы одно сообщение."
  },
  "report_pick_title": {
    "fa": "🧾 مرحله ۲ از ۳ — انتخاب مدرک\n\nدلیل: {reason}\n\nپیام(هایی) از هم‌چتت که خلاف قوانین بوده رو لمس کن تا تیک بخوره (حداقل یکی). فقط پیام‌های خود هم‌چتت اینجا نمایش داده می‌شن و همین‌ها برای ناظر فرستاده می‌شن.",
    "en": "🧾 Step 2 of 3 — pick the evidence\n\nReason: {reason}\n\nTap the message(s) from your partner that broke the rules (at least one). Only your partner's own messages are listed, and exactly these are sent to the moderator.",
    "ru": "🧾 Шаг 2 из 3 — доказательства\n\nПричина: {reason}\n\nОтметьте сообщение(я) собеседника, нарушившие правила (минимум одно). Именно они уйдут модератору."
  },
  "report_reason_title": {
    "fa": "🚩⚖️ دلیل گزارشت رو انتخاب کن 👇",
    "en": "🚩⚖️ Select the reason for your report 👇",
    "ru": "🚩⚖️ Выберите причину жалобы 👇"
  },
  "report_spam": {
    "fa": "📢 اسپم",
    "en": "📢 Spam",
    "ru": "📢 Спам"
  },
  "report_suspended": {
    "fa": "⛔ به‌خاطر ثبت گزارش‌های نادرست، امکان گزارش‌دادن تا {days} روز دیگه برات غیرفعاله.\n✅ همچنان می‌تونی هم‌چت‌ها رو بلاک کنی.",
    "en": "⛔ Because of false reports, reporting is disabled for you for {days} more day(s).\n✅ You can still block users.",
    "ru": "⛔ Из-за ложных жалоб вы не можете жаловаться ещё {days} дн.\n✅ Блокировать по-прежнему можно."
  },
  "report_too_early": {
    "fa": "⏳ گفتگو تازه شروع شده. برای جلوگیری از گزارش‌های عجولانه، {sec} ثانیه دیگه دوباره امتحان کن.\n🚫 اگه نمی‌خوای ادامه بدی، «بعدی» یا «بلاک» رو بزن.",
    "en": "⏳ The chat has only just started. To prevent hasty reports, try again in {sec} seconds.\n🚫 If you don't want to continue, use «Next» or «Block».",
    "ru": "⏳ Чат только начался. Попробуйте через {sec} с.\n🚫 Или нажмите «Далее» / «Блок»."
  },
  "report_warning": {
    "fa": "⚠️ اخطار رسمی هم‌چت\n\nبر اساس گزارش‌های ثبت‌شده و بررسی ناظر، رفتارت در یکی از گفتگوها خلاف قوانین بود. لطفاً قوانین رو رعایت کن؛ تکرار تخلف به مسدود شدن حساب منجر می‌شه 🙏",
    "en": "⚠️ Official HamChat warning\n\nAfter user reports and a moderator review, your behaviour in a chat broke the rules. Please follow the rules — repeated violations lead to a ban 🙏",
    "ru": "⚠️ Официальное предупреждение HamChat\n\nПо жалобам и после проверки модератором ваше поведение в чате нарушило правила. Повторные нарушения приведут к блокировке 🙏"
  },
  "rescue_reminder_1": {
    "fa": "👋🤗 سلام! دیدیم ثبت‌نامت نیمه‌کاره مونده.\n\n🎭 همه‌چی از همون قدمی که موندی آماده‌ست: انتخاب نام و تاریخ تولد و تمام!\n🎁 با کامل کردن ثبت‌نام، سکه خوش‌آمدگویی منتظرته — و می‌تونی فوراً اولین هم‌چت ناشناست رو شروع کنی 🚀",
    "en": "👋🤗 Hi! We noticed your signup is unfinished.\n\n🎭 Everything is ready to continue from the step you left: just a name and a birth date!\n🎁 Complete your signup to claim the welcome coins and start your first anonymous chat 🚀",
    "ru": "👋🤗 Привет! Мы заметили, что регистрация не завершена.\n\n🎭 Всё готово для продолжения: имя и дата рождения — и готово!\n🎁 Завершите регистрацию, получите приветственные монеты и начните первый чат 🚀"
  },
  "rescue_reminder_2": {
    "fa": "⏰🔔 فقط چند قدم تا ورود به هم‌چت مونده!\n\n💬 اگه ثبت‌نامت رو کامل کنی، همین الان می‌تونی با آدم‌های جدید چت کنی.\n🎁 سکه خوش‌آمدگویی + پاداش روزانه منتظرت هستن 😍",
    "en": "ⰰ🔔 Only a few steps left to join HamChat!\n\n💬 Complete your signup and start chatting with new people right away.\n🎁 Welcome coins + daily bonus are waiting for you 😍",
    "ru": "⏰🔔 Осталось несколько шагов до входа в HamChat!\n\n💬 Завершите регистрацию и начните общаться прямо сейчас.\n🎁 Монеты и бонус ждут вас 😍"
  },
  "rescue_reminder_3": {
    "fa": "🌅 آخرین یادآوری!\n\nاگه می‌خوای هم‌چت ناشناس تجربه کنی، ثبت‌نامت فقط یه قدم فاصله داره. اگه نه، دیگر مزاحمت نمی‌شیم 🙏\nبهمون بگو: با پاسخ دادن به همین پیام (هر متنی) می‌تونی هر وقت خواستی دوباره شروع کنی.",
    "en": "🌅 Last reminder!\n\nIf you'd like to try anonymous chatting, your signup is one step away. Otherwise we won't bother you again 🙏\nYou can always restart by replying to this message with anything.",
    "ru": "🌅 Последнее напоминание!\n\nЕсли хотите попробовать анонимный чат — регистрация в одном шаге. Иначе больше не побеспокоим 🙏\nОтветьте на это сообщение, чтобы начать заново."
  },
  "rewards_title": {
    "fa": "🪙✨ سکه رایگان\n\nاز این راه‌ها سکه رایگان بگیر 👇",
    "en": "🪙✨ Free coins\n\nGet free coins via the options below 👇",
    "ru": "🪙✨ Бесплатные монеты\n\nСпособы получить монеты 👇"
  },
  "rk_chat_placeholder": {
    "fa": "پیامت رو برای هم‌چت بنویس…",
    "en": "Message your partner…",
    "ru": "Сообщение собеседнику…"
  },
  "room_kb_ready": {
    "fa": "🎮 وارد اتاق خصوصی با «{name}» شدی!\n⌨️ دکمه‌های اتاق پایین صفحه‌ست 👇",
    "en": "🎮 You are in a private room with «{name}»!\n⌨️ Room buttons are at the bottom of the screen 👇",
    "ru": "🎮 Вы в приватной комнате с «{name}»!\n⌨️ Кнопки комнаты внизу экрана 👇"
  },
  "rules_body": {
    "fa": "📜 قوانین استفاده از ربات چت ناشناس\n\n۱️⃣ احترام متقابل الزامی است؛ هرگونه فحاشی و دشنام، توهین، تهدید و آزار و اذیت ممنوع است 🚫\n۲️⃣ درخواست چت در پی‌وی یا ادامه گفت‌گو خارج از ربات ممنوع است؛ تبادل هرگونه اطلاعات تماس (شماره تلفن، لینک، آیدی شبکه‌های اجتماعی) نیز ممنوع است 📵\n۳️⃣ هرگونه درخواست یا ارسال محتوای جنسی و +۱۸، مبتذل، خشونت‌آمیز یا غیرقانونی ممنوع است ⛔\n۴️⃣ ارسال اسپم، تبلیغات ناخواسته و پیام‌های تکراری ممنوع است؛ افشای اطلاعات شخصی دیگران بدون رضایت آن‌ها نیز مجاز نیست 🚷\n۵️⃣ گزارش تخلف: در صورت مشاهده هرگونه آزار، تهدید یا نقض قوانین، از دکمه «گزارش» یا دستور /report استفاده کنید 🚩\n۶️⃣ نقض قوانین به اخطار، محدودیت موقت و سپس مسدودی تدریجی منجر می‌شود ⚠️\n۷️⃣ حداقل سن مجاز برای استفاده از ربات ۱۳ سال است 🎂\n۸️⃣ جعل هویت یا وانمودکردن به شخص دیگر (اعم از افراد واقعی یا همچت‌های دیگر) ممنوع است 🎭\n\n✅ با ادامه استفاده از ربات، این قوانین را می‌پذیرید.",
    "en": "📜 Rules for using the Anonymous Chat bot\n\n1️⃣ Mutual respect is mandatory; swearing, insults, threats and harassment are forbidden 🚫\n2️⃣ Asking to chat in DMs or continuing the conversation outside the bot is forbidden; sharing contact information (phone numbers, links, social media IDs) is also forbidden 📵\n3️⃣ Any request for or sending of sexual / +18, obscene, violent or illegal content is forbidden ⛔\n4️⃣ Spam, unwanted advertising and repeated messages are forbidden; disclosing other people's personal information without consent is also not allowed 🚷\n5️⃣ Report violations: if you see harassment, threats or rule-breaking, use the \"Report\" button or /report 🚩\n6️⃣ Breaking the rules leads to a warning, temporary restriction and then progressive bans ⚠️\n7️⃣ The minimum age to use this bot is 13 🎂\n8️⃣ Impersonating another person (real people or other members) is forbidden 🎭\n\n✅ By continuing to use the bot, you accept these rules.",
    "ru": "📜 Правила использования бота анонимного чата\n\n1️⃣ Взаимное уважение обязательно; ругань, оскорбления, угрозы и домогательства запрещены 🚫\n2️⃣ Просьбы перейти в личные сообщения или продолжить общение вне бота запрещены; передача контактных данных (телефоны, ссылки, соцсети) также запрещена 📵\n3️⃣ Любые просьбы или отправка сексуального / +18, непристойного, жестокого или незаконного контента запрещены ⛔\n4️⃣ Спам, реклама и повторяющиеся сообщения запрещены; раскрытие личных данных других без согласия не допускается 🚷\n5️⃣ Сообщить о нарушении: кнопка «Жалоба» или /report 🚩\n6️⃣ Нарушения ведут к предупреждению, ограничению и затем блокировке ⚠️\n7️⃣ Минимальный возраст для использования бота — 13 лет 🎂\n8️⃣ Выдавать себя за другого человека (реальных людей или других участников) запрещено 🎭\n\n✅ Продолжая пользоваться ботом, вы принимаете эти правила."
  },
  "rules_full": {
    "fa": "📜 قوانین استفاده از ربات چت ناشناس\n\n۱️⃣ احترام متقابل الزامی است؛ هرگونه فحاشی و دشنام، توهین، تهدید و آزار و اذیت ممنوع است 🚫\n۲️⃣ درخواست چت در پی‌وی یا ادامه گفت‌گو خارج از ربات ممنوع است؛ تبادل هرگونه اطلاعات تماس (شماره تلفن، لینک، آیدی شبکه‌های اجتماعی) نیز ممنوع است 📵\n۳️⃣ هرگونه درخواست یا ارسال محتوای جنسی و +۱۸، مبتذل، خشونت‌آمیز یا غیرقانونی ممنوع است ⛔\n۴️⃣ ارسال اسپم، تبلیغات ناخواسته و پیام‌های تکراری ممنوع است؛ افشای اطلاعات شخصی دیگران بدون رضایت آن‌ها نیز مجاز نیست 🚷\n۵️⃣ گزارش تخلف: در صورت مشاهده هرگونه آزار، تهدید یا نقض قوانین، از دکمه «گزارش» یا دستور /report استفاده کنید 🚩\n۶️⃣ نقض قوانین به اخطار، محدودیت موقت و سپس مسدودی تدریجی منجر می‌شود ⚠️\n۷️⃣ حداقل سن مجاز برای استفاده از ربات ۱۳ سال است 🎂\n۸️⃣ جعل هویت یا وانمودکردن به شخص دیگر (اعم از افراد واقعی یا همچت‌های دیگر) ممنوع است 🎭\n\n✅ با ادامه استفاده از ربات، این قوانین را می‌پذیرید.\n\n📖 لطفاً قوانین بالا رو با دقت بخون ⏳\nبرای ادامه باید قبولشون کنی ✅",
    "en": "📜 Rules for using the Anonymous Chat bot\n\n1️⃣ Mutual respect is mandatory; swearing, insults, threats and harassment are forbidden 🚫\n2️⃣ Asking to chat in DMs or continuing the conversation outside the bot is forbidden; sharing contact information (phone numbers, links, social media IDs) is also forbidden 📵\n3️⃣ Any request for or sending of sexual / +18, obscene, violent or illegal content is forbidden ⛔\n4️⃣ Spam, unwanted advertising and repeated messages are forbidden; disclosing other people's personal information without consent is also not allowed 🚷\n5️⃣ Report violations: if you see harassment, threats or rule-breaking, use the \"Report\" button or /report 🚩\n6️⃣ Breaking the rules leads to a warning, temporary restriction and then progressive bans ⚠️\n7️⃣ The minimum age to use this bot is 13 🎂\n8️⃣ Impersonating another person (real people or other members) is forbidden 🎭\n\n✅ By continuing to use the bot, you accept these rules.\n\n📖 Please read the rules above carefully ⏳\nYou must accept them to continue ✅",
    "ru": "📜 Правила использования бота анонимного чата\n\n1️⃣ Взаимное уважение обязательно; ругань, оскорбления, угрозы и домогательства запрещены 🚫\n2️⃣ Просьбы перейти в личные сообщения или продолжить общение вне бота запрещены; передача контактных данных (телефоны, ссылки, соцсети) также запрещена 📵\n3️⃣ Любые просьбы или отправка сексуального / +18, непристойного, жестокого или незаконного контента запрещены ⛔\n4️⃣ Спам, реклама и повторяющиеся сообщения запрещены; раскрытие личных данных других без согласия не допускается 🚷\n5️⃣ Сообщить о нарушении: кнопка «Жалоба» или /report 🚩\n6️⃣ Нарушения ведут к предупреждению, ограничению и затем блокировке ⚠️\n7️⃣ Минимальный возраст для использования бота — 13 лет 🎂\n8️⃣ Выдавать себя за другого человека (реальных людей или других участников) запрещено 🎭\n\n✅ Продолжая пользоваться ботом, вы принимаете эти правила.\n\n📖 Внимательно прочитайте правила выше ⏳\nДля продолжения их нужно принять ✅"
  },
  "rules_title": {
    "fa": "📜✨ قوانین ربات چت ناشناس",
    "en": "📜✨ Anonymous Chat Rules",
    "ru": "📜✨ Правила анонимного чата"
  },
  "search_cancel": {
    "fa": "✅👌 جستجو لغو شد. هر وقت آماده بودی دوباره تلاش کن 💪",
    "en": "✅👌 Search cancelled. Try again whenever you're ready 💪",
    "ru": "✅👌 Поиск отменён. Попробуйте снова, когда будете готовы 💪"
  },
  "search_still_waiting": {
    "fa": "🔍⏳ هنوز داری تو صف جستجویی!\n\n🌍 الان تعداد هم‌چت‌های آنلاین کمه و ممکنه چند دقیقه‌ای طول بکشه — نگران نباش، به‌محض اتصال یک همچت جدید، هم‌چتت خودکار وصل می‌شه ⚡\n\n💡 دو تا راه برای وصل شدن سریع‌تر:\n👥 ربات رو به دوستات معرفی کن (هم سریع‌تر وصل می‌شی، هم {coins} سکه جایزه دعوت می‌گیری!)\n⏳ یا چند دقیقه دیگه صبر کن تا هم‌چت‌های آنلاین بیشتر بشن",
    "en": "🔍⏳ You're still in the search queue!\n\n🌍 Fewer users are online right now, so it may take a few minutes — the moment a new user joins the queue, you'll be connected automatically ⚡\n\n💡 Two ways to connect faster:\n👥 Invite your friends (you'll connect sooner AND earn {coins} referral coins!)\n⏳ Or wait a few minutes for more users to come online",
    "ru": "🔍⏳ Вы всё ещё в очереди поиска!\n\n🌍 Сейчас меньше пользователей онлайн — как только кто-то придёт, вы соединитесь автоматически ⚡\n\n💡 Как ускорить:\n👥 Приглашайте друзей (и быстрее соединитесь, и получите {coins} монет!)\n⏳ Или подождите пару минут"
  },
  "search_timeout": {
    "fa": "⌛😔 متأسفانه الان هم‌چت مناسبی پیدا نشد.\n🌟 شاید کمی بعد هم‌چت‌های بیشتری آنلاین بشن؛ دوباره تلاش کن!",
    "en": "⌛😔 No suitable partner was found right now.\n🌟 More users may come online soon — try again!",
    "ru": "⌛😔 Подходящий собеседник не найден.\n🌟 Скоро может быть больше пользователей — попробуйте ещё раз!"
  },
  "searching": {
    "fa": "🔍⏳ در حال جستجوی هم‌چت ناشناس...\n\n⌛ ممکنه تا ۵ دقیقه طول بکشه.\n💡 پشیمان شدی؟ دکمه «توقف» رو بزن 🛑",
    "en": "🔍⏳ Searching for an anonymous partner...\n\n⌛ This may take up to 5 minutes.\n💡 Changed your mind? Tap \"Stop\" 🛑",
    "ru": "🔍⏳ Идёт поиск собеседника...\n\n⌛ Может занять до 5 минут.\n🌍 Собеседник может быть из Telegram.\n\n💡 Передумали? Нажмите «Стоп» 🛑"
  },
  "searching_kb": {
    "fa": "🔎 در حال جستجو… به محض پیدا شدن هم‌چت خبرت می‌کنیم.\n🛑 برای توقف، دکمهٔ «توقف جستجو» پایین صفحه رو بزن.",
    "en": "🔎 Searching… we will tell you as soon as a partner is found.\n🛑 Tap «Stop search» at the bottom to cancel.",
    "ru": "🔎 Идёт поиск… сообщим, как только найдём собеседника.\n🛑 Для отмены нажмите «Остановить поиск» внизу."
  },
  "settings_help_title": {
    "fa": "⚙️ تنظیمات و راهنما",
    "en": "⚙️ Settings & help",
    "ru": "⚙️ Настройки и помощь"
  },
  "still_searching": {
    "fa": "🔍⏳ هنوز داریم برات هم‌چت پیدا می‌کنیم؛ این پیام برای کسی ارسال نشد.\n🔔 به محض وصل شدن خبرت می‌کنیم.",
    "en": "🔍⏳ Still looking for a partner — this message wasn't sent to anyone.\n🔔 We'll notify you as soon as you're connected.",
    "ru": "🔍⏳ Всё ещё ищем собеседника — это сообщение никому не отправлено.\n🔔 Сообщим, как только вас соединим."
  },
  "store_custom": {
    "fa": "✏️ مقدار دلخواه",
    "en": "✏️ Custom amount",
    "ru": "✏️ Своя сумма"
  },
  "store_custom_ask": {
    "fa": "✍️🔢 تعداد سکه‌های مورد نظرت رو به عدد بفرست (حداقل {min}، حداکثر {max}).\n💰 نرخ: هر سکه {toman} تومان | هر ⭐ استارز = {cps} سکه",
    "en": "✍️🔢 Send the number of coins as a number (min {min}, max {max}).\n💰 Rate: {toman} Toman per coin | 1 ⭐ Star = {cps} coins",
    "ru": "✍️🔢 Отправьте количество монет числом (от {min} до {max}).\n💰 Курс: {toman} томанов за монету | 1 ⭐ = {cps} монет"
  },
  "store_custom_invalid": {
    "fa": "❌🔢 تعداد سکه باید عددی بین {min} و {max} باشه. دوباره تلاش کن:",
    "en": "❌🔢 Coin count must be a number between {min} and {max}. Try again:",
    "ru": "❌🔢 Количество монет — число от {min} до {max}. Попробуйте снова:"
  },
  "store_title": {
    "fa": "🛒💎 خرید سکه\n\n✨ سکه‌ها برای فیلتر جنسیت، هدیه دادن به هم‌چت‌ها و... استفاده می‌شن.\n🎯 بسته مورد نظرت رو انتخاب کن 👇",
    "en": "🛒💎 Buy coins\n\n✨ Coins are used for gender filters, gifting partners and more.\n🎯 Choose a package 👇",
    "ru": "🛒💎 Купить монеты\n\n�️ Монеты нужны для фильтров и подарков.\n🎯 Выберите пакет 👇"
  },
  "streak_line": {
    "fa": "🔥 استریک پاداش روزانه: {days} روز پیاپی!",
    "en": "🔥 Daily-bonus streak: {days} days in a row!",
    "ru": "🔥 Серия бонусов: {days} дней!"
  },
  "support_sent": {
    "fa": "✅📩 تیکت پشتیبانیات با شماره {ticket} ثبت شد.\n🚀 کارشناسامون در اسرع وقت پاسخ می‌دن. پاسخ در همین گفتگو برات ارسال می‌شه.",
    "en": "✅📩 Support ticket {ticket} created.\n🚀 We'll reply ASAP right here.",
    "ru": "✅📩 Тикет {ticket} создан. Ответ придёт сюда."
  },
  "tpl_gift": {
    "fa": "هدیه (ظاهری)",
    "en": "Gift (preview)",
    "ru": "Подарок (демо)"
  },
  "tpl_like": {
    "fa": "لایک (ظاهری)",
    "en": "Like (preview)",
    "ru": "Лайк (демо)"
  },
  "tpl_nonfunctional": {
    "fa": "این دکمه فقط بخشی از پیش‌نمایش قالب است.",
    "en": "This button is only part of the template preview.",
    "ru": "Кнопка только часть предпросмотра."
  },
  "under_13": {
    "fa": "⛔ حداقل سن مجاز برای استفاده از این ربات ۱۳ سال است.",
    "en": "⛔ The minimum allowed age to use this bot is 13.",
    "ru": "⛔ Минимальный допустимый возраст — 13 лет."
  },
  "wallet_hist_empty": {
    "fa": "هنوز تراکنشی ثبت نشده است.",
    "en": "No transactions yet.",
    "ru": "Операций пока нет."
  },
  "wallet_hist_title": {
    "fa": "🪙 آخرین تراکنش‌های سکه:\n{items}",
    "en": "🪙 Recent coin transactions:\n{items}",
    "ru": "🪙 Последние операции:\n{items}"
  },
  "wallet_title": {
    "fa": "👛💰 کیف پول هم‌چت\n\n🪙 موجودی: {coins} سکه\n\n✨ با سکه‌ها می‌تونی:\n🎯 در جستجو فیلتر جنسیت فعال کنی\n🎁 به هم‌چتت هدیه بدی",
    "en": "👛💰 HamChat wallet\n\n🪙 Balance: {coins} coins\n\n✨ With coins you can:\n🎯 Use gender filters\n🎁 Gift your partner",
    "ru": "👛💰 Кошелёк HamChat\n\n🪙 Баланс: {coins} монет\n\n✨ За монеты можно:\n🎯 Фильтры пола\n🎁 Подарки"
  },
  "wallet_title_v2": {
    "fa": "💰 کیف‌پول\n\n🪙 سکه: {coins}\n💵 موجودی ریالی (تومان): {toman}\n\nسکه و تومان جدا نگه داشته می‌شوند.",
    "en": "💰 Wallet\n\n🪙 Coins: {coins}\n💵 Toman balance: {toman}\n\nCoins and Toman stay separate.",
    "ru": "💰 Кошелёк\n\n🪙 Монеты: {coins}\n💵 Баланс (Toman): {toman}\n\nМонеты и Toman раздельно."
  },
  "welcome": {
    "fa": "👋🌟 سلام خوش اومدی!\nبه چت ناشناس هم‌چت خوش اومدی 🎭✨\nاینجا می‌تونی بدون افشای هویتت، با آدم‌های جدید و جالب گفتگو کنی 💬🔥\n\n🚀 برای شروع، زبان مورد نظرت رو انتخاب کن 👇",
    "en": "👋🌟 Hi there!\nWelcome to HamChat — Anonymous Chat 🎭✨\nTalk to new people without revealing your identity 💬🔥\n\n🚀 To start, pick your language 👇",
    "ru": "👋🌟 Привет!\nДобро пожаловать в анонимный чат HamChat 🎭✨\nОбщайтесь с новыми людьми, не раскрывая личность 💬🔥\n\n🚀 Для начала выберите язык 👇"
  },
  "chat_started_hint": {
    "fa": "💬 گفتگو شروع شد! پیامت رو بنویس یا از دکمه‌های زیر استفاده کن 👇",
    "en": "💬 Chat started! Send a message or use the buttons below 👇",
    "ru": "💬 Чат начался! Напишите сообщение или используйте кнопки ниже 👇"
  },
  "btn_cancel": {
    "fa": "❌ لغو",
    "en": "❌ Cancel",
    "ru": "❌ Отмена"
  },
  "birthday_confirm": {
    "fa": "✅ تأیید تاریخ تولد",
    "en": "✅ Confirm birthday",
    "ru": "✅ Подтвердить дату рождения"
  },
  "birthday_select_calendar": {
    "fa": "🎂 تاریخ تولدت رو انتخاب کن\nاول تقویم مورد نظرت رو انتخاب کن. سن مجاز {minAge} تا {maxAge} سال است.",
    "en": "🎂 Choose your birthday\nFirst choose a calendar. Eligible ages are {minAge}–{maxAge}.",
    "ru": "🎂 Выберите дату рождения\nСначала выберите календарь. Допустимый возраст: {minAge}–{maxAge} лет."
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
    "fa": "🎂 تاریخ تولد: {date}\nلطفاً قبل از تأیید بررسی کن.",
    "en": "🎂 Birthday: {date}\nPlease check it before confirming.",
    "ru": "🎂 Дата рождения: {date}\nПроверьте её перед подтверждением."
  },
  "birthday_cancelled": {
    "fa": "✅ انتخاب تاریخ تولد لغو شد. برای ادامه ثبت‌نام دوباره شروع کن.",
    "en": "Birthday selection cancelled. Restart registration to continue.",
    "ru": "Выбор даты рождения отменён. Начните регистрацию заново."
  },
  "birthday_restart": {
    "fa": "🔄 شروع دوباره انتخاب تاریخ",
    "en": "🔄 Choose birthday again",
    "ru": "🔄 Выбрать дату заново"
  },
  "birthday_expired": {
    "fa": "⌛ این انتخاب منقضی شده است. لطفاً از ابتدا دوباره انتخاب کن.",
    "en": "This selection expired. Please choose your birthday again.",
    "ru": "Этот выбор истёк. Выберите дату рождения заново."
  },
  "birthday_invalid": {
    "fa": "⚠️ تاریخ انتخاب‌شده معتبر نیست. روزهای ماه را دوباره بررسی کن.",
    "en": "The selected date is invalid. Please check the day and month again.",
    "ru": "Выбранная дата недействительна. Проверьте день и месяц."
  },
  "birthday_future": {
    "fa": "⚠️ تاریخ تولد نمی‌تواند در آینده باشد.",
    "en": "Your birthday cannot be in the future.",
    "ru": "Дата рождения не может быть в будущем."
  },
  "birthday_age_too_young": {
    "fa": "⛔ حداقل سن مجاز {minAge} سال است.",
    "en": "The minimum eligible age is {minAge} years.",
    "ru": "Минимальный допустимый возраст — {minAge} года."
  },
  "birthday_age_too_old": {
    "fa": "⛔ حداکثر سن مجاز {maxAge} سال است.",
    "en": "The maximum eligible age is {maxAge} years.",
    "ru": "Максимальный допустимый возраст — {maxAge} лет."
  },
  "reg_gender_prompt": {
    "fa": "⚧ جنسیتت رو انتخاب کن:",
    "en": "Select your gender:",
    "ru": "Выберите пол:"
  },
  "reg_cancelled": {
    "fa": "✅ مرحله فعلی لغو شد. برای ادامه با /start برگرد.",
    "en": "This step was cancelled. Use /start to continue registration.",
    "ru": "Текущий шаг отменён. Используйте /start для продолжения."
  },
  "registration_progress": {
    "fa": "مرحله {step} از {total}",
    "en": "Step {step} of {total}",
    "ru": "Шаг {step} из {total}"
  },
  "registration_complete": {
    "fa": "🎉 ثبت‌نامت کامل شد! عکس پروفایل اختیاری است و بعداً از تنظیمات پروفایل قابل اضافه کردن است.",
    "en": "Registration complete! A profile photo is optional and can be added later in profile settings.",
    "ru": "Регистрация завершена! Фото профиля необязательно и доступно позже в настройках."
  },
  "profile_photo_later": {
    "fa": "📷 عکس پروفایل اختیاری است؛ از بخش پروفایل می‌توانی آن را اضافه کنی.",
    "en": "A profile photo is optional; you can add one later in Profile.",
    "ru": "Фото профиля необязательно; его можно добавить позже в профиле."
  },
  "search_empty": {
    "fa": "🔎 در حال حاضر هیچ همدستی مناسبی در صف نیست. جستجو ذخیره شده و وقتی کاربری جدید وارد شود اعلان می‌گیری. زمان انتظار: {elapsed}",
    "en": "No suitable partner is in the queue right now. Your search is saved and we’ll notify you when someone joins. Waiting time: {elapsed}",
    "ru": "Сейчас нет подходящего собеседника в очереди. Поиск сохранён, мы уведомим вас при появлении нового пользователя. Ожидание: {elapsed}"
  },
  "search_waiting": {
    "fa": "⏳ جستجو فعال است. زمان انتظار: {elapsed}. اگر همدستی مناسب پیدا شود اعلان می‌گیری.",
    "en": "Search is active. Waiting time: {elapsed}. You’ll be notified when a suitable partner is found.",
    "ru": "Поиск активен. Время ожидания: {elapsed}. Мы уведомим вас при нахождении собеседника."
  },
  "search_unavailable": {
    "fa": "⚠️ جستجو در دسترس نیست ({reason}).",
    "en": "Search is unavailable ({reason}).",
    "ru": "Поиск недоступен ({reason})."
  },
  "search_cancelled": {
    "fa": "🛑 جستجو متوقف شد.",
    "en": "Search stopped.",
    "ru": "Поиск остановлен."
  },
  "search_invite": {
    "fa": "👉 لینک دعوت دوستان",
    "en": "Invite friends",
    "ru": "Пригласить друзей"
  },
  "search_elapsed": {
    "fa": "{minutes} دقیقه {seconds} ثانیه",
    "en": "{minutes}m {seconds}s",
    "ru": "{minutes} мин {seconds} сек"
  },
  "search_no_partner": {
    "fa": "همچنان منتظر همدستی مناسب هستیم؛ صف خالی یا فیلترها را پوشش نمی‌دهد.",
    "en": "Still waiting for a suitable partner; no eligible queue entry is available.",
    "ru": "Ждём подходящего собеседника; подходящих записей в очереди нет."
  },
  "search_recover": {
    "fa": "می‌توانی ربات رو ببندی و بعد با /start برگردی؛ جستجوی ذخیره‌شده ادامه پیدا می‌کنه.",
    "en": "You can leave and return with /start; your saved search will resume.",
    "ru": "Можно выйти и вернуться через /start; поиск продолжится."
  },
  "partner_found": {
    "fa": "🎭 همچت پیدا شد!",
    "en": "Partner found!",
    "ru": "Собеседник найден!"
  },
  "private_room_opened": {
    "fa": "🎮 اتاق بازی خصوصی باز شد!",
    "en": "Private game room opened!",
    "ru": "Открыта игровая комната!"
  },
  "chat_instructions": {
    "fa": "💬 گفتگو شروع شد! هویت همدیگر رو فاش نکنید. پیام بنویسید یا از دکمه‌های زیر استفاده کنید.",
    "en": "Chat started! Do not reveal each other’s identity. Send a message or use the controls below.",
    "ru": "Чат начался! Не раскрывайте身份 друг друга. Напишите сообщение или используйте кнопки."
  },
  "chat_starters": {
    "fa": "💡 ایده‌های اختیاری برای شروع گفتگو (فقط برای تو ارسال می‌شود):\n• چطور روزت گذشت؟\n• چه موسیقی گوش می‌دهی؟\n• دوست داری درباره چه چیزی صحبت کنیم؟",
    "en": "Optional conversation starters (sent only to you):\n• How was your day?\n• What music do you listen to?\n• What would you like to talk about?",
    "ru": "Необязательные фразы для начала (только вам):\n• Как прошёл день?\n• Какую музыку слушаете?\n• О чём хотите поговорить?"
  },
  "chat_not_active": {
    "fa": "ℹ️ الان در هیچ چت فعالی نیستی.",
    "en": "You are not in an active chat.",
    "ru": "Сейчас вы не в активном чате."
  },
  "chat_next_started": {
    "fa": "⏭ چت قبلی پایان یافت. جستجوی نفر بعدی شروع شد.",
    "en": "The previous chat ended. Search for the next partner has started.",
    "ru": "Предыдущий чат завершён. Поиск следующего собеседника запущен."
  },
  "terms_body": {
    "fa": "📜 قوانین و شرایط هم‌چت\n\nهم‌چت یک سرویس چت ناشناس است. اطلاعات هویتی دیگران را فاش نکنید، محتوای غیرقانونی یا آزاردهنده ارسال نکنید، و از ربات برای سوءاستفاده مالی استفاده نکنید. خریدهای Telegram Stars طبق اطلاعات پرداخت تلگرام انجام می‌شود. برای گزارش مشکل از /support و برای پرداخت از /paysupport استفاده کنید.",
    "en": "HamChat terms of service\n\nHamChat is an anonymous chat service. Do not reveal another person’s identity, send unlawful or abusive content, or use the bot for financial abuse. Telegram Stars purchases are processed using Telegram payment data. Use /support for general issues and /paysupport for purchase issues.",
    "ru": "Условия HamChat\n\nHamChat — сервис анонимного чата. Не раскрывайте личность собеседника, не отправляйте противоправный или оскорбительный контент и не используйте бота для злоупотреблений. Покупки Telegram Stars обрабатываются по данным платёжной системы Telegram. Используйте /support для общих вопросов и /paysupport для покупок."
  },
  "support_body": {
    "fa": "🆘 پشتیبانی هم‌چت\nمشکل رو توضیح بده و در صورت امکان زمان و شناسه عمومی رو بفرست. محتوای خصوصی چت‌ها به پشتیبانی ارسال نمی‌شود. برای ایجاد تیکت دکمه زیر رو بزن.",
    "en": "HamChat support\nDescribe the issue and, if possible, include the time and your public ID. Private chat content is not sent to support by default. Tap below to create a ticket.",
    "ru": "Поддержка HamChat\nОпишите проблему и, если возможно, укажите время и публичный ID. Личное содержимое чатов по умолчанию не передаётся поддержке. Нажмите ниже, чтобы создать тикет."
  },
  "payment_support_body": {
    "fa": "💳 پشتیبانی پرداخت\nاگر پرداخت انجام شده اما سکه اضافه نشده، چند دقیقه صبر کن و /coins رو بررسی کن. سپس تیکت پرداخت بساز؛ شناسه شارژ لازم نیست و نباید اطلاعات بانکی بفرستی.",
    "en": "Payment support\nIf payment succeeded but coins were not added, wait a few minutes and check /coins. Then create a payment ticket. Do not send card or bank details.",
    "ru": "Поддержка платежей\nЕсли оплата прошла, но монеты не зачислены, подождите и проверьте /coins. Затем создайте тикет. Не отправляйте данные банковской карты."
  },
  "support_general": {
    "fa": "📩 تیکت پشتیبانی عمومی",
    "en": "General support ticket",
    "ru": "Тикет общей поддержки"
  },
  "support_payment": {
    "fa": "💳 تیکت پشتیبانی پرداخت",
    "en": "Payment support ticket",
    "ru": "Тикет поддержки платежей"
  },
  "support_create": {
    "fa": "✅ ایجاد تیکت",
    "en": "Create ticket",
    "ru": "Создать тикет"
  },
  "support_ticket_created": {
    "fa": "✅ تیکت #{id} ایجاد شد. وضعیت و پاسخ در همین مسیر پیگیری می‌شود.",
    "en": "Ticket #{id} created. Follow its status and replies here.",
    "ru": "Тикет #{id} создан. Статус и ответы доступны здесь."
  },
  "support_ticket_exists": {
    "fa": "ℹ️ تیکت باز #{id} already وجود دارد؛ درخواست تکراری ایجاد نشد.",
    "en": "Open ticket #{id} already exists; no duplicate was created.",
    "ru": "Открытый тикет #{id} уже существует; дубликат не создан."
  },
  "support_ticket_rate": {
    "fa": "⏳ لطفاً کمی صبر کن و دوباره تلاش کن.",
    "en": "Please wait a little before trying again.",
    "ru": "Подождите немного и попробуйте ещё раз."
  },
  "support_no_private_content": {
    "fa": "ℹ️ برای حفظ حریم خصوصی، محتوای چت‌ها را در تیکت ننویس.",
    "en": "Do not include private chat content in the ticket.",
    "ru": "Не включайте содержимое чатов в тикет."
  },
  "support_compose_prompt": {
    "fa": "متن درخواست خود برای «{kind}» را بنویسید. محتویات خصوصی چت یا اطلاعات بانکی نفرستید.",
    "en": "Write your request for {kind}. Do not include private chat content or banking details.",
    "ru": "Напишите запрос по разделу «{kind}». Не включайте личные сообщения или банковские данные."
  },
  "support_open_ticket": {
    "fa": "تیکت باز #{id} ({status})",
    "en": "Open ticket #{id} ({status})",
    "ru": "Открытый тикет #{id} ({status})"
  },
  "support_status_line": {
    "fa": "تیکت #{id} · نوع: {kind} · وضعیت: {status}",
    "en": "Ticket #{id} · Type: {kind} · Status: {status}",
    "ru": "Тикет #{id} · Раздел: {kind} · Статус: {status}"
  },
  "support_resolution_sent": {
    "fa": "پاسخ مدیریت به تیکت #{id} (وضعیت: {status}):\n{resolution}",
    "en": "Support reply for ticket #{id} (status: {status}):\n{resolution}",
    "ru": "Ответ поддержки по тикету #{id} (статус: {status}):\n{resolution}"
  },
  "payment_success": {
    "fa": "✅ پرداخت موفقیت‌آمیز بود! {coins} سکه اضافه شد.",
    "en": "Payment successful! {coins} coins were added.",
    "ru": "Оплата успешна! {coins} монет зачислено."
  },
  "payment_review": {
    "fa": "⚠️ پرداخت دریافت شد اما نیاز به بررسی پشتیبانی دارد. /paysupport",
    "en": "Payment received but needs support review. Use /paysupport.",
    "ru": "Платёж получен, но требует проверки поддержки. Используйте /paysupport."
  },
  "payment_invalid": {
    "fa": "⚠️ اطلاعات پرداخت معتبر نیست. لطفاً دوباره تلاش کن یا /paysupport رو باز کن.",
    "en": "Payment data is invalid. Try again or open /paysupport.",
    "ru": "Данные платежа недействительны. Попробуйте ещё раз или откройте /paysupport."
  },
  "yes": {
    "fa": "✅ بله",
    "en": "✅ Yes",
    "ru": "✅ Да"
  }
};
