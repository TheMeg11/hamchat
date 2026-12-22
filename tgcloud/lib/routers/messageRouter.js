// Message update router — handles commands, deep links, admin steps,
// superadmin file_id lookup, reply-keyboard labels, signup FSM, anon DMs & chat relay.
import { api, db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { users, memberProfiles } from '../../schema.js';
import { ensureBotSetup } from '../setup.js';
import { getSetting, getBotUsername, getModerationDictionary } from '../config.js';
import {
  ensureUser,
  setState,
  stateStartedAt,
  isRegistered,
  nextRegistrationStep,
  bindReferrer,
  awardRegistrationBonus,
  ensureAnonLinkCode,
  ensureFriendInviteCode,
  getActiveBan,
  claimDailyBonus,
  resolveUser,
} from '../users.js';
import { getActiveChat, enqueueSearch, dequeueSearch, isInQueue, partnerIdOf, formatPartnerCard, runMatchCycle } from '../matching.js';
import { relayChatMessage, endChat, extractMedia } from '../chat.js';
import { deliverAnonMessage, getAnonOwnerByCode } from '../anonDm.js';
import { listFriends, countLikesReceived, addMutualFriend, getFriendInviteOwner } from '../friends.js';
import { acceptGameInvite, HUB_GAMES } from '../gameHub.js';
import { startTttGame, startCompatGame, sendPromptGame } from '../socialGames.js';
import { getPartnerEvidenceMessages, checkReporterGates, REPORT_REASONS } from '../reportFlow.js';
import { listActivePackages, settleStarPayment, grantFreeCoins, customStarsPrice } from '../economy.js';
import { convertToCoins, requestWithdrawal } from '../refWallet.js';
import { checkDisplayName } from '../moderation.js';
import { isSuperadminByTgId } from '../feePolicy.js';
import { getAdminRole } from '../adminCore.js';
import { showAdminHome, handleAdminTextStep } from '../adminBot.js';
import { looksLikeFileId, sendFileLookup } from '../mediaInspect.js';
import {
  homeReplyKeyboard,
  chatReplyKeyboard,
  languageKeyboard,
  inline,
  btn,
  copyBtn,
  actionForLabel,
} from '../keyboards.js';
import { tr, genderLabel } from '../i18n.js';
import { sendText, deleteMsgSafe } from '../outbox.js';
import { isValidGregorianDate, isValidJalaliDate, jalaliToGregorian, computeAge } from '../dates.js';
import { normalizeDisplayName, normalizeBio } from '../validators.js';
import { escapeHtml, formatInt, parseIntStrict, toAsciiDigits } from '../text.js';

export async function showHomeMenu(user, text = null) {
  const [queued, role] = await Promise.all([
    isInQueue(user.id),
    getAdminRole(user.tgId),
  ]);
  await sendText(
    user.tgId,
    text ?? tr(user.language, 'main_menu'),
    {
      parse_mode: 'HTML',
      reply_markup: homeReplyKeyboard(user.language, {
        searching: Boolean(queued),
        isAdmin: Boolean(role),
      }),
    },
  );
}

export async function promptRegistrationStep(user, step) {
  if (step === 'lang') {
    await setState(user.id, { step: 'lang' });
    await sendText(user.tgId, tr(user.language, 'welcome'), { reply_markup: languageKeyboard() });
    return;
  }
  if (step === 'rules') {
    await setState(user.id, { step: 'rules' });
    await sendText(user.tgId, tr(user.language, 'rules_full'), {
      reply_markup: inline([[btn(tr(user.language, 'accept'), 'reg_accept')]]),
    });
    return;
  }
  if (step === 'reg_name') {
    await setState(user.id, { step: 'reg_name' });
    await sendText(user.tgId, tr(user.language, 'ask_name') || '📝 نام نمایشی خودت رو بنویس (۲ تا ۴۰ حرف):');
    return;
  }
  if (step === 'reg_photo') {
    await setState(user.id, { step: 'reg_photo' });
    await sendText(user.tgId, tr(user.language, 'ask_photo_reg'), {
      reply_markup: inline([[btn('⏭ رد کردن', 'reg_skip_photo')]]),
    });
    return;
  }
  if (step === 'reg_birth') {
    await setState(user.id, { step: 'reg_birth' });
    await sendText(
      user.tgId,
      user.language === 'en'
        ? '🎂 Send your birthdate (e.g. 2000-05-14 or Jalali 1380-02-24). Minimum age is 13.'
        : user.language === 'ru'
          ? '🎂 Отправьте дату рождения (например, 2000-05-14). Минимальный возраст — 13 лет.'
          : '🎂 تاریخ تولدت رو به صورت شمسی یا میلادی بفرست (مثلاً 1380-02-24 یا 2001-05-14). حداقل سن ۱۳ سال است.',
    );
    return;
  }
  if (step === 'reg_gender') {
    await setState(user.id, { step: 'reg_gender' });
    await sendText(
      user.tgId,
      user.language === 'en' ? '⚧ Select your gender:' : '⚧ جنسیتت رو انتخاب کن:',
      {
        reply_markup: inline([
          [btn(genderLabel('male', user.language), 'reg_gender:male'), btn(genderLabel('female', user.language), 'reg_gender:female')],
        ]),
      },
    );
  }
}

export async function showProfile(user) {
  const [likes, prof] = await Promise.all([
    countLikesReceived(user.id),
    db.select().from(memberProfiles).where(eq(memberProfiles.userId, user.id)).get(),
  ]);
  const vip = prof?.vipUntil && prof.vipUntil.getTime() > Date.now();
  const text =
    `👤 <b>${escapeHtml(user.displayName)}</b> ${vip ? '⭐ VIP' : ''}\n` +
    `🆔 <code>${user.publicId}</code>\n` +
    `🎂 ${user.age} | ${genderLabel(user.gender, user.language)}\n` +
    `❤️ لایک‌ها: <b>${formatInt(likes)}</b>\n` +
    `💰 سکه: <b>${formatInt(user.coinBalance)}</b>\n` +
    `💵 درآمد دعوت: <b>${formatInt(user.refBalance)}</b> تومان\n` +
    `💬 چت‌ها: ${user.totalChats} | پیام‌ها: ${user.totalMessages}` +
    (user.bio ? `\n📝 ${escapeHtml(user.bio)}` : '');

  await sendText(user.tgId, text, {
    parse_mode: 'HTML',
    reply_markup: inline([
      [btn('✏️ تغییر نام', 'prof:name'), btn('📝 بیوگرافی', 'prof:bio')],
      [btn('📷 عکس پروفایل', 'prof:photo'), btn('🌐 زبان', 'prof:lang')],
      [btn('💵 کیف پول دعوت', 'rw:home'), btn('🎨 تزئین نام', 'emoji:menu')],
    ]),
  });
}

export async function showWalletAndStore(user) {
  const pkgs = await listActivePackages();
  const rows = pkgs.map((p) => {
    const label = user.language === 'en' ? p.labelEn : user.language === 'ru' ? p.labelRu : p.labelFa;
    return [btn(`${label} — ⭐ ${p.starsPrice}`, `buy_pkg:${p.id}`)];
  });
  rows.push([btn(user.language === 'en' ? '💎 Digital Store & VIP' : '💎 فروشگاه محصولات و VIP', 'shop:menu')]);
  rows.push([btn(user.language === 'en' ? '✏️ Custom Stars amount' : '✏️ مقدار دلخواه سکه', 'buy_custom')]);
  rows.push([btn(user.language === 'en' ? '💵 Referral earnings' : '💵 درآمد دعوت و برداشت', 'rw:home')]);

  await sendText(
    user.tgId,
    `👛 <b>کیف پول هم‌چت</b>\n\n💰 موجودی فعلی: <b>${formatInt(user.coinBalance)}</b> سکه\n` +
    'خرید سکه با <b>Telegram Stars (XTR)</b> انجام می‌شود.',
    { parse_mode: 'HTML', reply_markup: inline(rows) },
  );
}

export async function showAnonHub(user) {
  await sendText(
    user.tgId,
    user.language === 'en'
      ? '💌 <b>Anonymous Message</b>\n\nSend an anonymous message or receive via your link?'
      : '💌 <b>پیام ناشناس</b>\n\nمی‌خوای پیام ناشناس بفرستی یا دریافت کنی؟',
    {
      parse_mode: 'HTML',
      reply_markup: inline([
        [btn('📤 ارسال', 'anon_hub:send'), btn('📥 دریافت', 'anon_hub:recv')],
      ]),
    },
  );
}

export async function showAnonReceiveLinks(user) {
  const code = await ensureAnonLinkCode(user);
  const botUsername = await getBotUsername();
  const tgLink = botUsername ? `https://t.me/${botUsername}?start=a${code}` : `a${code}`;
  await sendText(
    user.tgId,
    tr(user.language, 'anon_link_info', { tg_link: tgLink }),
    { reply_markup: inline([[copyBtn(tr(user.language, 'btn_copy_link_telegram'), tgLink)]]) },
  );
}

export async function showFreeCoins(user) {
  const botUsername = await getBotUsername();
  const econ = await getSetting('economy');
  const coins = Number(econ?.referralRewardPerParty ?? 50);
  const tgLink = botUsername ? `https://t.me/${botUsername}?start=r${user.referralCode}` : `r${user.referralCode}`;
  await sendText(
    user.tgId,
    tr(user.language, 'referral_info', { tg_link: tgLink, coins }) +
    `\n\n👥 دعوت‌شده‌ها: <b>${user.referralCount}</b>`,
    {
      parse_mode: 'HTML',
      reply_markup: inline([
        [btn('🎁 پاداش روزانه', 'bonus')],
        [copyBtn('📋 کپی لینک دعوت', tgLink)],
      ]),
    },
  );
}

export async function showGamesHub(user) {
  const rows = HUB_GAMES.map((g) => [btn(g[user.language] ?? g.fa, `gh:pick:${g.key}`)]);
  await sendText(
    user.tgId,
    '🎮 <b>بازی با دوستان</b>\n\nیک بازی انتخاب کن تا لینک اتاق خصوصی (رایگان، یک‌بارمصرف، ۲۴ ساعته) بسازی:',
    { parse_mode: 'HTML', reply_markup: inline(rows) },
  );
}

async function handleAction(user, action) {
  if (action === 'admin_panel') {
    await showAdminHome(user);
    return;
  }
  if (action === 'search') {
    const active = await getActiveChat(user.id);
    if (active) {
      await sendText(user.tgId, '💬 الان داخل یک چت فعال هستی!', { reply_markup: chatReplyKeyboard(user.language, { isFriendRoom: active.kind === 'friend' }) });
      return;
    }
    await sendText(user.tgId, '🎯 با کی می‌خوای وصل شی؟', {
      reply_markup: inline([
        [btn('🎲 فرقی نمی‌کنه (رایگان)', 'search_any')],
        [btn('👧 دختر', 'search_f:female'), btn('👦 پسر', 'search_f:male')],
      ]),
    });
    return;
  }
  if (action === 'stop_search') {
    await dequeueSearch(user.id);
    await showHomeMenu(user, '🛑 جستجو متوقف شد.');
    return;
  }
  if (action === 'anon_hub') {
    await showAnonHub(user);
    return;
  }
  if (action === 'games_hub') {
    await showGamesHub(user);
    return;
  }
  if (action === 'friends') {
    const list = await listFriends(user.id);
    const invCode = await ensureFriendInviteCode(user.id);
    const botUsername = await getBotUsername();
    const fLink = botUsername ? `https://t.me/${botUsername}?start=${invCode}` : invCode;
    const rows = list.slice(0, 10).map((f) => [
      btn(`💬 ${f.displayName}`, `frdm:${f.id}`),
      btn('❌', `frdel:${f.id}`),
    ]);
    rows.push([copyBtn('🔗 کپی لینک دعوت دوستی', fLink)]);
    await sendText(
      user.tgId,
      list.length
        ? `👥 <b>لیست دوستان (${list.length})</b>\nبرای ارسال پیام رایگان روی نام دوستت بزن:`
        : '👥 هنوز دوستی اضافه نکردی! از دکمه «افزودن دوست» داخل چت یا لینک دوستی استفاده کن.',
      { parse_mode: 'HTML', reply_markup: inline(rows) },
    );
    return;
  }
  if (action === 'profile') {
    await showProfile(user);
    return;
  }
  if (action === 'coins') {
    await showWalletAndStore(user);
    return;
  }
  if (action === 'free_coins') {
    await showFreeCoins(user);
    return;
  }
  if (action === 'home_more') {
    await sendText(user.tgId, '☰ گزینه‌های بیشتر:', {
      reply_markup: inline([
        [btn('🔗 لینک ناشناس من', 'anon_hub:recv'), btn('🌐 تغییر زبان', 'prof:lang')],
        [btn('📖 راهنما و قوانین', 'help_show'), btn('🆘 پشتیبانی', 'support:new')],
      ]),
    });
    return;
  }
  if (action === 'chat_next') {
    const chat = await getActiveChat(user.id);
    if (chat) await endChat(chat.id, user.id, 'next');
    await enqueueSearch(user, 'everyone');
    await showHomeMenu(user, tr(user.language, 'searching'));
    await runMatchCycle({ maxPairs: 2 }).catch(() => {});
    return;
  }
  if (action === 'chat_end') {
    const chat = await getActiveChat(user.id);
    if (chat) await endChat(chat.id, user.id, 'user_ended');
    else await showHomeMenu(user);
    return;
  }
  if (action === 'chat_fun') {
    const chat = await getActiveChat(user.id);
    if (!chat) return;
    await sendText(user.tgId, '🎮 یک بازی انتخاب کن:', {
      reply_markup: inline([
        [btn('❌⭕ دوز', `cgame:ttt:${chat.id}`), btn('💞 تست تفاهم', `cgame:compat:${chat.id}`)],
        [btn('💡 یخ‌شکن', `cgame:icebreaker:${chat.id}`), btn('🎯 جرأت/حقیقت', `cgame:truthdare:${chat.id}`)],
        [btn('🤝 همکاری', `cgame:coop:${chat.id}`)],
      ]),
    });
    return;
  }
  if (action === 'chat_card') {
    const chat = await getActiveChat(user.id);
    if (!chat) return;
    const partner = await db.select().from(users).where(eq(users.id, partnerIdOf(chat, user.id))).get();
    if (partner) {
      await sendText(user.tgId, formatPartnerCard(user.language, partner, { isFriendRoom: chat.kind === 'friend' }), {
        parse_mode: 'HTML',
      });
    }
    return;
  }
  if (action === 'chat_report_menu') {
    const chat = await getActiveChat(user.id);
    if (!chat) return;
    const rows = REPORT_REASONS.map((r) => [btn(`🚩 ${r[user.language] ?? r.fa}`, `rp:r:${chat.id}:${r.key}`)]);
    rows.push([btn('🚫 بلاک فوری همچت', `chat_block:${chat.id}`)]);
    await sendText(user.tgId, '🚩 دلیل گزارش یا مسدودسازی را انتخاب کن:', { reply_markup: inline(rows) });
    return;
  }
  if (action === 'chat_more') {
    const chat = await getActiveChat(user.id);
    if (!chat) return;
    await sendText(user.tgId, '☰ گزینه‌های بیشتر چت:', {
      reply_markup: inline([
        [btn('🎁 ارسال هدیه', `gift:menu:${chat.id}`), btn('👥 افزودن دوست', `chat_addfriend:${chat.id}`)],
        [btn('💡 سوال یخ‌شکن', `cgame:icebreaker:${chat.id}`), btn('💞 تست تفاهم', `cgame:compat:${chat.id}`)],
        [btn('👛 کیف پول', 'wallet')],
      ]),
    });
  }
}

export async function routeMessage(msg) {
  if (!msg?.from || msg.from.is_bot) return;
  if (msg.chat?.type !== 'private') return;

  await ensureBotSetup();

  // 1) Handle completed Telegram Stars payment FIRST (idempotent)
  if (msg.successful_payment) {
    const res = await settleStarPayment(msg);
    if (res.ok && !res.duplicate) {
      await sendText(msg.from.id, `✅ پرداخت با موفقیت انجام شد! ${formatInt(res.order.coins)} سکه اضافه شد.`);
    } else if (!res.ok) {
      console.error('Stars settlement rejected:', res.reason);
      await sendText(msg.from.id, '⚠️ پرداخت دریافت شد اما نیاز به بررسی پشتیبانی دارد.');
    }
    return;
  }

  const { user } = await ensureUser(msg.from);
  if (!user) return;

  // Check active ban
  const ban = await getActiveBan(user.id);
  if (ban) {
    await sendText(user.tgId, `🚫 حساب شما مسدود است.\nدلیل: ${ban.reason}${ban.expiresAt ? `\nتا: ${ban.expiresAt.toISOString().slice(0, 16)} UTC` : ''}`);
    return;
  }

  const rawText = typeof msg.text === 'string' ? msg.text.trim() : '';
  const isCommand = rawText.startsWith('/');
  const cmd = isCommand ? rawText.split(/\s+/)[0].split('@')[0].toLowerCase() : '';
  const cmdArg = isCommand ? rawText.slice(rawText.split(/\s+/)[0].length).trim() : '';

  // 2) Commands that always win (/help, /cancel, /admin, /file)
  if (cmd === '/cancel') {
    await setState(user.id, null);
    await showHomeMenu(user, '✅ مرحله فعلی لغو شد.');
    return;
  }
  if (cmd === '/help') {
    await sendText(user.tgId, tr(user.language, 'help_body'));
    return;
  }
  if (cmd === '/admin') {
    const shown = await showAdminHome(user);
    if (!shown) await sendText(user.tgId, '⛔ شما دسترسی مدیریت ندارید.');
    return;
  }
  if (cmd === '/file') {
    if (!(await isSuperadminByTgId(user.tgId))) return;
    if (!cmdArg) {
      await sendText(user.tgId, 'استفاده: /file <file_id>');
      return;
    }
    await sendFileLookup(user.tgId, user.language, cmdArg);
    return;
  }

  // 3) v2.20: Armed admin input steps run BEFORE reply-keyboard & chat relay!
  if (user.state?.step?.startsWith('adm_') && !isCommand) {
    const handled = await handleAdminTextStep(user, msg);
    if (handled) return;
  }

  // 4) /start (handles deep links: r<code>, a<code>, f<code>, g<hex>)
  if (cmd === '/start') {
    if (cmdArg.startsWith('r') && cmdArg.length > 2) {
      await bindReferrer(user.id, cmdArg.slice(1), 'direct');
    } else if (cmdArg.startsWith('f') && cmdArg.length > 2) {
      const owner = await getFriendInviteOwner(cmdArg);
      if (owner && owner.id !== user.id) {
        if (!user.referredById) await bindReferrer(user.id, owner.referralCode, 'friend_link');
        if (isRegistered(user)) {
          await addMutualFriend(user.id, owner.id);
          await sendText(user.tgId, tr(user.language, 'friend_added_via_link'));
        } else {
          await db.update(users).set({ pendingFriendInvite: cmdArg }).where(eq(users.id, user.id)).run();
        }
      }
    } else if (cmdArg.startsWith('a') && cmdArg.length > 2) {
      const owner = await getAnonOwnerByCode(cmdArg.slice(1));
      if (owner && owner.id !== user.id && isRegistered(user)) {
        await setState(user.id, { step: 'anon_send', targetUserId: owner.id });
        await sendText(user.tgId, '💌 پیامت رو بنویس یا رسانه بفرست تا کاملاً ناشناس ارسال بشه (یا /cancel):');
        return;
      }
    } else if (cmdArg.startsWith('g') && cmdArg.length >= 10) {
      if (isRegistered(user)) {
        const res = await acceptGameInvite(user, cmdArg);
        if (!res.ok) {
          await sendText(user.tgId, `⚠️ دعوت بازی معتبر نیست (${res.reason}).`);
        }
        return;
      }
      await setState(user.id, { step: user.state?.step ?? 'lang', pendingGameInvite: cmdArg });
    }

    if (!isRegistered(user)) {
      const step = nextRegistrationStep(user);
      await promptRegistrationStep(user, user.state?.step === 'lang' ? 'lang' : (step ?? 'lang'));
      return;
    }
    await showHomeMenu(user);
    return;
  }

  // 5) v2.21: Superadmin bare file_id auto-lookup (only when no step is armed)
  if (!user.state?.step && !isCommand && rawText && looksLikeFileId(rawText) && await isSuperadminByTgId(user.tgId)) {
    await sendFileLookup(user.tgId, user.language, rawText);
    return;
  }

  // 6) Maintenance mode check (owners bypass)
  const appCfg = await getSetting('app');
  if (appCfg?.maintenanceMode && !(await getAdminRole(user.tgId))) {
    await sendText(user.tgId, appCfg.maintenanceMessage || 'سیستم در حال به‌روزرسانی است.');
    return;
  }

  // 7) Registration FSM enforcement
  if (!isRegistered(user)) {
    const st = user.state?.step ?? nextRegistrationStep(user);
    if (st === 'reg_name' && rawText && !isCommand) {
      const name = normalizeDisplayName(rawText);
      const dict = await getModerationDictionary();
      if (name.length < 2 || !checkDisplayName(name, dict.words, dict.allow).ok) {
        await sendText(user.tgId, '⚠️ نام نامعتبر یا نامناسب است. یک نام ساده (۲ تا ۴۰ حرف) بنویس:');
        return;
      }
      await db.update(users).set({ displayName: name }).where(eq(users.id, user.id)).run();
      await promptRegistrationStep(user, 'reg_photo');
      return;
    }
    if (st === 'reg_photo') {
      if (cmd === '/skip') {
        await promptRegistrationStep(user, 'reg_birth');
        return;
      }
      if (msg.photo?.length) {
        const fid = msg.photo[msg.photo.length - 1].file_id;
        await db.update(users).set({ photoFileId: fid }).where(eq(users.id, user.id)).run();
        await sendText(user.tgId, '✅ عکس پروفایل ذخیره شد!');
        await promptRegistrationStep(user, 'reg_birth');
        return;
      }
      await sendText(user.tgId, '📷 لطفاً یک عکس ارسال کن یا «⏭ رد کردن» را بزن:', {
        reply_markup: inline([[btn('⏭ رد کردن', 'reg_skip_photo')]]),
      });
      return;
    }
    if (st === 'reg_birth' && rawText && !isCommand) {
      const normalized = toAsciiDigits(rawText).replace(/[\/\.]/g, '-');
      const parts = normalized.split('-').map(Number);
      if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) {
        await sendText(user.tgId, '⚠️ فرمت تاریخ نامعتبر است. مثال: 1380-02-24 یا 2001-05-14');
        return;
      }
      let gy, gm, gd, cal;
      if (parts[0] >= 1300 && parts[0] <= 1420) {
        if (!isValidJalaliDate(parts[0], parts[1], parts[2])) {
          await sendText(user.tgId, '⚠️ تاریخ شمسی نامعتبر است.');
          return;
        }
        ({ gy, gm, gd } = jalaliToGregorian(parts[0], parts[1], parts[2]));
        cal = 'jalali';
      } else {
        if (!isValidGregorianDate(parts[0], parts[1], parts[2])) {
          await sendText(user.tgId, '⚠️ تاریخ میلادی نامعتبر است.');
          return;
        }
        [gy, gm, gd] = parts;
        cal = 'gregorian';
      }
      const age = computeAge(gy, gm, gd);
      if (age < 13 || age > 90) {
        await sendText(user.tgId, '⛔ حداقل سن مجاز برای استفاده از هم‌چت ۱۳ سال است.');
        return;
      }
      await db.update(users).set({
        age,
        birthYear: gy,
        birthMonth: gm,
        birthDay: gd,
        birthCalendar: cal,
      }).where(eq(users.id, user.id)).run();
      await promptRegistrationStep(user, 'reg_gender');
      return;
    }
    await promptRegistrationStep(user, st === 'lang' ? 'lang' : (nextRegistrationStep(user) ?? 'rules'));
    return;
  }

  // 8) Standard slash commands
  if (isCommand) {
    const map = {
      '/search': 'search',
      '/stop': 'stop_search',
      '/next': 'chat_next',
      '/msg': 'anon_hub',
      '/link': 'anon_link',
      '/friends': 'friends',
      '/games': 'games_hub',
      '/profile': 'profile',
      '/coins': 'coins',
      '/bonus': 'bonus',
      '/gift': 'gift',
    };
    const act = map[cmd];
    if (act === 'anon_link') { await showAnonReceiveLinks(user); return; }
    if (act === 'bonus') {
      const res = await claimDailyBonus(user.id);
      await sendText(user.tgId, res.ok
        ? `🎁 پاداش روزانه دریافت شد: +${res.reward} سکه (استریک: ${res.streak} روز)`
        : '⏳ پاداش روزانه‌ات رو امروز گرفتی! فردا دوباره بیا.');
      return;
    }
    if (act === 'gift') {
      const chat = await getActiveChat(user.id);
      if (chat) await handleAction(user, 'chat_more');
      else await sendText(user.tgId, '🎁 برای ارسال هدیه باید داخل یک چت فعال باشی.');
      return;
    }
    if (act) {
      await setState(user.id, null);
      await handleAction(user, act);
      return;
    }
  }

  // 9) v2.11: Reply-keyboard label intercept (forwarded messages are NEVER intercepted)
  const isForwarded = Boolean(msg.forward_origin || msg.forward_from || msg.forward_from_chat);
  if (!isForwarded && rawText) {
    const labelAction = actionForLabel(rawText);
    if (labelAction) {
      await setState(user.id, null);
      await handleAction(user, labelAction);
      return;
    }
  }

  // 10) User FSM steps (respecting v2.8 chat_started_at staleness guard)
  const activeChat = await getActiveChat(user.id);
  const st = user.state;
  const isFreshForChat = !activeChat || stateStartedAt(st) >= Math.floor(activeChat.startedAt.getTime() / 1000);

  if (st?.step && isFreshForChat) {
    if (st.step === 'anon_lookup') {
      const target = await resolveUser(rawText);
      if (!target || target.status !== 'active') {
        await sendText(user.tgId, '❌ عضو ربات نیست. دوباره آیدی یا @username رو بفرست (یا /cancel):');
        return;
      }
      if (target.id === user.id) {
        await sendText(user.tgId, '😄 به خودت نمی‌تونی پیام ناشناس بدی! یه نفر دیگه رو انتخاب کن:');
        return;
      }
      await setState(user.id, { step: 'anon_send', targetUserId: target.id });
      await sendText(user.tgId, `✅ همچت پیدا شد (${escapeHtml(target.displayName)}).\nحالا پیام یا رسانه رو بفرست:`, { parse_mode: 'HTML' });
      return;
    }
    if (st.step === 'anon_send' || st.step === 'anon_reply' || st.step === 'friend_dm') {
      const target = await db.select().from(users).where(eq(users.id, Number(st.targetUserId))).get();
      const isFriendDm = st.step === 'friend_dm';
      const res = await deliverAnonMessage(user, target, msg, {
        charge: !isFriendDm,
        isReply: st.step === 'anon_reply',
        replyThreadId: st.threadId ?? null,
      });
      await setState(user.id, null);
      await sendText(user.tgId, res.ok
        ? '✅ ارسال شد!'
        : `⚠️ ارسال انجام نشد (${res.reason}).`);
      return;
    }
    if (st.step === 'prof_name' && rawText) {
      const name = normalizeDisplayName(rawText);
      const dict = await getModerationDictionary();
      if (name.length < 2 || !checkDisplayName(name, dict.words, dict.allow).ok) {
        await sendText(user.tgId, '⚠️ نام نامعتبر یا نامناسب است.');
        return;
      }
      await db.update(users).set({ displayName: name }).where(eq(users.id, user.id)).run();
      await setState(user.id, null);
      await sendText(user.tgId, `✅ نامت تغییر کرد به: ${escapeHtml(name)}`, { parse_mode: 'HTML' });
      return;
    }
    if (st.step === 'prof_bio' && rawText) {
      const bio = normalizeBio(rawText);
      await db.update(users).set({ bio }).where(eq(users.id, user.id)).run();
      await setState(user.id, null);
      await sendText(user.tgId, '✅ بیوگرافی ذخیره شد.');
      return;
    }
    if (st.step === 'prof_photo') {
      if (!msg.photo?.length) {
        await sendText(user.tgId, '📷 یک عکس بفرست (یا /cancel):');
        return;
      }
      await db.update(users).set({ photoFileId: msg.photo[msg.photo.length - 1].file_id }).where(eq(users.id, user.id)).run();
      await setState(user.id, null);
      await sendText(user.tgId, '✅ عکس پروفایل به‌روزرسانی شد.');
      return;
    }
    if (st.step === 'custom_coins') {
      const store = await getSetting('store');
      const minC = Number(store?.customMinCoins ?? 10);
      const maxC = Number(store?.customMaxCoins ?? 5000);
      const coins = parseIntStrict(rawText);
      await setState(user.id, null);
      if (coins === null || coins < minC || coins > maxC) {
        await sendText(user.tgId, `⚠️ تعداد سکه باید بین ${minC} تا ${maxC} باشد.`);
        return;
      }
      const free = await grantFreeCoins(user.id, coins, { reason: 'custom_superadmin' });
      if (free) {
        await sendText(user.tgId, `✅ (سوپرادمین) ${formatInt(coins)} سکه رایگان اضافه شد. موجودی: ${formatInt(free.balance)}`);
        return;
      }
      const stars = await customStarsPrice(coins);
      const { createStarOrder } = await import('../economy.js');
      const order = await createStarOrder(user.id, coins, stars, { packageId: 'custom' });
      await api.sendInvoice({
        chat_id: user.tgId,
        title: `🪙 ${formatInt(coins)} سکه هم‌چت`,
        description: `خرید ${formatInt(coins)} سکه با Telegram Stars`,
        payload: order.payload,
        currency: 'XTR',
        prices: [{ label: `${coins} Coins`, amount: stars }],
      });
      return;
    }
    if (st.step === 'rw_convert') {
      const amount = parseIntStrict(rawText);
      await setState(user.id, null);
      const res = await convertToCoins(user.id, amount ?? 0);
      await sendText(user.tgId, res.ok
        ? `✅ ${formatInt(res.tomanSpent)} تومان به ${formatInt(res.coins)} سکه تبدیل شد!`
        : `⚠️ تبدیل انجام نشد (${res.reason}).`);
      return;
    }
    if (st.step === 'rw_withdraw') {
      if (activeChat) {
        await sendText(user.tgId, '⚠️ برای ثبت برداشت ابتدا از چت فعال خارج شو.');
        return;
      }
      await setState(user.id, null);
      const res = await requestWithdrawal(user.id, rawText);
      await sendText(user.tgId, res.ok
        ? `✅ درخواست برداشت #${res.request.id} به مبلغ ${formatInt(res.request.amountToman)} تومان ثبت شد.`
        : `⚠️ برداشت ثبت نشد (${res.reason}).`);
      return;
    }
  } else if (st?.step && activeChat && !isFreshForChat) {
    // Clear stale pre-chat state cleanly and relay message to partner
    await setState(user.id, null);
  }

  // 11) Active chat relay
  if (activeChat) {
    await relayChatMessage(user, msg);
    return;
  }

  // Default fallback
  await showHomeMenu(user);
}
