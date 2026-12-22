// Callback query router — inline buttons for registration, matching, chat,
// reports (3-step evidence flow), anon DMs, games, store, gifts, emoji sets & admin panel.
import { api, db } from 'sdk';
import { eq, and } from 'sdk/db';
import { users, chats, blocks, anonMessages, storePackages, memberProfiles } from '../../schema.js';
import { ensureUser, setState, awardRegistrationBonus, claimDailyBonus, getActiveBan, nextRegistrationStep, isRegistered } from '../users.js';
import { enqueueSearch, dequeueSearch, getActiveChat, partnerIdOf, runMatchCycle } from '../matching.js';
import { endChat } from '../chat.js';
import { toggleProfileLike, addMutualFriend, removeMutualFriend } from '../friends.js';
import { requestReconnect, respondReconnect } from '../reconnect.js';
import { getPartnerEvidenceMessages, checkReporterGates, submitChatReport, submitAnonReport, REPORT_REASONS, reasonLabel } from '../reportFlow.js';
import { startTttGame, playTttMove, startCompatGame, answerCompatQuestion, sendPromptGame } from '../socialGames.js';
import { createGameInvite } from '../gameHub.js';
import { createStarOrder, grantFreeCoins } from '../economy.js';
import { VISUAL_GIFTS, GIFT_ORDER, EMOJI_SETS, SHOP_PRODUCTS, createQuote, confirmQuote, getOwnedEmojiSets, createEmojiSetOrder, getGiftSummary } from '../commerce.js';
import { handleAdminCallback } from '../adminBot.js';
import { getBotUsername, getSetting } from '../config.js';
import { showHomeMenu, promptRegistrationStep, showAnonReceiveLinks, showWalletAndStore, showSearchStatus } from './messageRouter.js';
import { beginSupportTicket, listSupportTickets, showSupportMenu } from '../support.js';
import { ackCallback, sendText, editText } from '../outbox.js';
import { inline, btn, copyBtn, languageKeyboard } from '../keyboards.js';
import { tr } from '../i18n.js';
import { escapeHtml, formatInt, nowDate } from '../text.js';
import {
  applyBirthdayCallback,
  showBirthdayStep,
  restartBirthday,
  birthdayCallbackData,
} from '../birthday.js';

async function sendBirthdayError(user, reason) {
  const key = reason === 'FUTURE_DATE' ? 'birthday_future'
    : reason === 'AGE_TOO_YOUNG' ? 'birthday_age_too_young'
      : reason === 'AGE_TOO_OLD' ? 'birthday_age_too_old'
        : reason === 'EXPIRED_CALLBACK' ? 'birthday_expired' : 'birthday_invalid';
  const vars = reason === 'AGE_TOO_YOUNG' ? { minAge: 13 } : reason === 'AGE_TOO_OLD' ? { maxAge: 90 } : {};
  await sendText(user.tgId, tr(user.language, key, vars));
}

export async function routeCallback(cq) {
  if (!cq?.from || cq.from.is_bot) return;
  const data = String(cq.data ?? '');
  const { user } = await ensureUser(cq.from);
  if (!user) {
    await ackCallback(cq.id);
    return;
  }

  const ban = await getActiveBan(user.id);
  if (ban) {
    await ackCallback(cq.id, 'حساب شما مسدود است.', true);
    return;
  }

  // Always answer callback promptly so buttons stop spinning
  await ackCallback(cq.id);

  // Admin callbacks
  if (data.startsWith('adm:')) {
    await handleAdminCallback(user, data);
    return;
  }

  // Inline birthday picker. Every callback is checked against the server-side
  // draft nonce and stage; old/repeated callbacks cannot persist a date twice.
  if (data.startsWith('bd:')) {
    const result = await applyBirthdayCallback(user, data);
    if (!result.ok) {
      await sendBirthdayError(user, result.reason);
      return;
    }
    if (result.cancelled) {
      await sendText(user.tgId, tr(user.language, 'birthday_cancelled'), {
        reply_markup: inline([[btn(tr(user.language, 'birthday_restart'), 'reg_birth_start')]]),
      });
      return;
    }
    if (result.completed) {
      await promptRegistrationStep(user, 'reg_gender');
      return;
    }
    await showBirthdayStep(user, result.draft);
    return;
  }
  if (data === 'reg_birth_start') {
    const draft = await restartBirthday(user);
    await showBirthdayStep(user, draft);
    return;
  }
  if (data === 'reg_cancel') {
    await setState(user.id, null);
    await sendText(user.tgId, tr(user.language, 'reg_cancelled'));
    return;
  }

  // Language selection
  if (data.startsWith('lang:')) {
    const lang = data.slice(5);
    if (['fa', 'en', 'ru'].includes(lang)) {
      await db.update(users).set({ language: lang }).where(eq(users.id, user.id)).run();
      user.language = lang;
      if (!user.acceptedRulesAt) {
        await promptRegistrationStep(user, 'rules');
      } else {
        await showHomeMenu(user, '✅ زبان ذخیره شد!');
      }
    }
    return;
  }

  // Registration steps
  if (data === 'reg_accept') {
    if (isRegistered(user) && !user.state?.step) {
      await showHomeMenu(user, tr(user.language, 'registration_complete'));
      return;
    }
    if (!user.acceptedRulesAt) {
      await db.update(users).set({ acceptedRulesAt: nowDate(), state: { step: 'reg_name' } }).where(eq(users.id, user.id)).run();
      user.acceptedRulesAt = nowDate();
      user.state = { step: 'reg_name' };
      await promptRegistrationStep(user, 'reg_name');
      return;
    }
    await promptRegistrationStep(user, nextRegistrationStep(user) ?? 'reg_name');
    return;
  }
  // Obsolete photo callback is harmless and never makes a photo mandatory.
  if (data === 'reg_skip_photo') {
    if (isRegistered(user) && !user.state?.step) {
      await showHomeMenu(user, tr(user.language, 'registration_complete'));
    } else {
      await promptRegistrationStep(user, nextRegistrationStep(user) ?? 'reg_birth');
    }
    return;
  }
  if (data.startsWith('reg_gender:')) {
    const gender = data.slice('reg_gender:'.length);
    if (gender !== 'male' && gender !== 'female') return;
    if (user.state?.step !== 'reg_gender') {
      if (isRegistered(user) && !user.state?.step) await showHomeMenu(user, tr(user.language, 'registration_complete'));
      else await promptRegistrationStep(user, nextRegistrationStep(user) ?? 'reg_name');
      return;
    }
    if (!user.birthDate || !user.acceptedRulesAt || user.age < 13) {
      await sendText(user.tgId, tr(user.language, 'birthday_expired'));
      return;
    }
    const completedAt = user.registrationCompletedAt ?? nowDate();
    await db.update(users).set({ gender, state: null, registrationCompletedAt: completedAt }).where(eq(users.id, user.id)).run();
    user.gender = gender;
    user.state = null;
    user.registrationCompletedAt = completedAt;
    const bonus = await awardRegistrationBonus(user.id);
    if (user.pendingFriendInvite) {
      const { getFriendInviteOwner } = await import('../friends.js');
      const invOwner = await getFriendInviteOwner(user.pendingFriendInvite);
      if (invOwner && invOwner.id !== user.id) await addMutualFriend(user.id, invOwner.id);
      await db.update(users).set({ pendingFriendInvite: null }).where(eq(users.id, user.id)).run();
    }
    await showHomeMenu(user, tr(user.language, 'registration_complete') + (bonus.awarded && bonus.coins > 0 ? `\n${tr(user.language, 'pay_stars', { stars: bonus.coins, coins: bonus.coins })}` : ''));
    return;
  }

  // Search & matching
  if (data === 'search' || data === 'search_any' || data.startsWith('search_f:')) {
    const filter = data.startsWith('search_f:') ? data.slice('search_f:'.length) : 'everyone';
    const res = await enqueueSearch(user, filter);
    if (!res.ok) {
      await sendText(user.tgId, tr(user.language, 'search_unavailable', { reason: res.reason }));
      return;
    }
    await showSearchStatus(user);
    // Attempt an immediate match pass without waiting for the 1-min cron.
    await runMatchCycle({ maxPairs: 2 }).catch(() => {});
    return;
  }
  if (data === 'stop_search') {
    await dequeueSearch(user.id);
    await showHomeMenu(user, tr(user.language, 'search_cancelled'));
    return;
  }
  if (data === 'search_status') {
    await showSearchStatus(user);
    return;
  }

  // Chat controls
  if (data === 'chat_next') {
    const chat = await getActiveChat(user.id);
    if (chat) await endChat(chat.id, user.id, 'next');
    await enqueueSearch(user, 'everyone');
    await showHomeMenu(user, tr(user.language, 'searching'));
    await runMatchCycle({ maxPairs: 2 }).catch(() => {});
    return;
  }
  if (data === 'chat_end') {
    const chat = await getActiveChat(user.id);
    if (chat) await endChat(chat.id, user.id, 'user_ended');
    return;
  }
  if (data === 'chat_report_menu') {
    const chat = await getActiveChat(user.id);
    if (!chat) return;
    const rows = REPORT_REASONS.map((r) => [btn(`🚩 ${r[user.language] ?? r.fa}`, `rp:r:${chat.id}:${r.key}`)]);
    rows.push([btn('🚫 بلاک فوری همچت', `chat_block:${chat.id}`)]);
    await sendText(user.tgId, '🚩 دلیل گزارش را انتخاب کن:', { reply_markup: inline(rows) });
    return;
  }
  if (data.startsWith('chat_block:')) {
    const chatId = Number(data.slice('chat_block:'.length));
    const chat = await db.select().from(chats).where(eq(chats.id, chatId)).get();
    if (!chat || (chat.userAId !== user.id && chat.userBId !== user.id)) return;
    const otherId = partnerIdOf(chat, user.id);
    await db.insert(blocks).values({ blockerId: user.id, blockedId: otherId }).onConflictDoNothing().run();
    if (chat.status === 'active') await endChat(chat.id, user.id, 'blocked');
    await sendText(user.tgId, '🚫 همچت بلاک شد و دیگر با او وصل نمی‌شوی.');
    return;
  }
  if (data.startsWith('chat_addfriend:')) {
    const chatId = Number(data.slice('chat_addfriend:'.length));
    const chat = await db.select().from(chats).where(eq(chats.id, chatId)).get();
    if (!chat || (chat.userAId !== user.id && chat.userBId !== user.id)) return;
    const otherId = partnerIdOf(chat, user.id);
    const res = await addMutualFriend(user.id, otherId, chat.id);
    await sendText(user.tgId, res.ok ? '✅ به لیست دوستانت اضافه شد!' : `⚠️ ${res.reason}`);
    return;
  }
  if (data.startsWith('like:')) {
    const chatId = Number(data.slice('like:'.length));
    const chat = await db.select().from(chats).where(eq(chats.id, chatId)).get();
    if (!chat || (chat.userAId !== user.id && chat.userBId !== user.id)) return;
    const otherId = partnerIdOf(chat, user.id);
    const res = await toggleProfileLike(user.id, otherId, chat.id);
    await sendText(user.tgId, res.liked ? '❤️ لایک ثبت شد (ناشناس).' : '🤍 لایک برداشته شد.');
    return;
  }

  // Reconnect
  if (data.startsWith('m:recon:')) {
    const chatId = Number(data.slice('m:recon:'.length));
    const res = await requestReconnect(user, chatId);
    await sendText(user.tgId, res.ok
      ? '✅ درخواست اتصال مجدد ارسال شد!'
      : `⚠️ ارسال نشد (${res.reason}).`);
    return;
  }
  if (data.startsWith('recon:accept:') || data.startsWith('recon:decline:')) {
    const accept = data.startsWith('recon:accept:');
    const reqId = Number(data.split(':')[2]);
    const res = await respondReconnect(user, reqId, accept);
    if (!res.ok) await sendText(user.tgId, `⚠️ ${res.reason}`);
    return;
  }

  // Evidence-backed report flow (rp:r:<chatId>:<reason> -> rp:e:<chatId>:<reason>:<msgId> -> rp:c:<chatId>:<reason>:<msgId>)
  if (data.startsWith('rp:r:')) {
    const [, , chatIdStr, reason] = data.split(':');
    const chatId = Number(chatIdStr);
    const chat = await db.select().from(chats).where(eq(chats.id, chatId)).get();
    if (!chat || (chat.userAId !== user.id && chat.userBId !== user.id)) return;
    const gate = await checkReporterGates(user.id, reason === 'bad_name' ? null : chat);
    if (!gate.ok) {
      await sendText(user.tgId, `⚠️ الان نمی‌توانی گزارش ثبت کنی (${gate.reason}). مسدودسازی همچنان فعال است.`);
      return;
    }
    if (reason === 'bad_name') {
      await sendText(user.tgId, '🚩 گزارش نام نامناسب ثبت شود؟ (گزارش فیک باعث محدودیت می‌شود)', {
        reply_markup: inline([
          [btn('✅ تأیید گزارش', `rp:c:${chatId}:bad_name:0`)],
          [btn('❌ لغو', 'rp:cancel')],
        ]),
      });
      return;
    }
    const partnerId = partnerIdOf(chat, user.id);
    const msgs = await getPartnerEvidenceMessages(chatId, partnerId, 6);
    if (!msgs.length) {
      await sendText(user.tgId, '⚠️ پیامی از همچت برای ارائه به عنوان شاهد یافت نشد.');
      return;
    }
    const rows = msgs.map((m) => [
      btn(`💬 ${(m.textContent || '[' + m.msgType + ']').slice(0, 36)}`, `rp:e:${chatId}:${reason}:${m.id}`),
    ]);
    rows.push([btn('❌ لغو', 'rp:cancel')]);
    await sendText(user.tgId, '🔍 پیام شاهد همچت را انتخاب کن:', { reply_markup: inline(rows) });
    return;
  }
  if (data.startsWith('rp:e:')) {
    const [, , chatIdStr, reason, msgIdStr] = data.split(':');
    await sendText(
      user.tgId,
      `⚠️ تأیید گزارش با دلیل «${reasonLabel(reason, user.language)}»\nتوجه: ثبت گزارش فیک باعث محدودیت گزارش‌دهی می‌شود.`,
      {
        reply_markup: inline([
          [btn('✅ تأیید و ارسال گزارش', `rp:c:${chatIdStr}:${reason}:${msgIdStr}`)],
          [btn('❌ لغو', 'rp:cancel')],
        ]),
      },
    );
    return;
  }
  if (data.startsWith('rp:c:')) {
    const [, , chatIdStr, reason, msgIdStr] = data.split(':');
    const msgId = Number(msgIdStr);
    const res = await submitChatReport(user, Number(chatIdStr), reason, msgId > 0 ? [msgId] : []);
    await sendText(user.tgId, res.ok
      ? `✅ گزارش #${res.report.id} ثبت شد و توسط ناظرین بررسی می‌شود.`
      : `⚠️ گزارش ثبت نشد (${res.reason}).`);
    return;
  }
  if (data === 'rp:cancel') {
    await sendText(user.tgId, '✅ گزارش لغو شد.');
    return;
  }

  // Anonymous DM hub & actions
  if (data === 'anon_hub:send') {
    await setState(user.id, { step: 'anon_lookup' });
    await sendText(user.tgId, '🔎 آیدی عددی یا @username گیرنده را بفرست (یا /cancel):');
    return;
  }
  if (data === 'anon_hub:recv') {
    await showAnonReceiveLinks(user);
    return;
  }
  if (data.startsWith('anon_send:')) {
    const targetId = Number(data.slice('anon_send:'.length));
    await setState(user.id, { step: 'anon_send', targetUserId: targetId });
    await sendText(user.tgId, '💌 پیامت رو بنویس (یا /cancel):');
    return;
  }
  if (data.startsWith('anon_reply:')) {
    const amId = Number(data.slice('anon_reply:'.length));
    const am = await db.select().from(anonMessages).where(eq(anonMessages.id, amId)).get();
    if (!am || am.ownerId !== user.id) return;
    await setState(user.id, { step: 'anon_reply', targetUserId: am.senderId, threadId: am.threadId });
    await sendText(user.tgId, '↩️ پاسخت رو بنویس (یا /cancel):');
    return;
  }
  if (data.startsWith('anon_report:')) {
    const amId = Number(data.slice('anon_report:'.length));
    await sendText(user.tgId, '🚩 گزارش پیام ناشناس؟', {
      reply_markup: inline([
        [btn('✅ تأیید گزارش', `anon_rep_ok:${amId}`), btn('❌ لغو', 'rp:cancel')],
      ]),
    });
    return;
  }
  if (data.startsWith('anon_rep_ok:')) {
    const amId = Number(data.slice('anon_rep_ok:'.length));
    const res = await submitAnonReport(user, amId, 'harassment');
    await sendText(user.tgId, res.ok ? '✅ گزارش ثبت شد.' : `⚠️ ${res.reason}`);
    return;
  }
  if (data.startsWith('anon_block:')) {
    const amId = Number(data.slice('anon_block:'.length));
    const am = await db.select().from(anonMessages).where(eq(anonMessages.id, amId)).get();
    if (!am || am.ownerId !== user.id) return;
    await db.insert(blocks).values({ blockerId: user.id, blockedId: am.senderId }).onConflictDoNothing().run();
    await sendText(user.tgId, '🚫 فرستنده این پیام بلاک شد.');
    return;
  }

  // Friends actions
  if (data.startsWith('frdm:')) {
    const fid = Number(data.slice('frdm:'.length));
    await setState(user.id, { step: 'friend_dm', targetUserId: fid });
    await sendText(user.tgId, '💬 پیام رایگان به دوستت رو بنویس (یا /cancel):');
    return;
  }
  if (data.startsWith('frdel:')) {
    const fid = Number(data.slice('frdel:'.length));
    await removeMutualFriend(user.id, fid);
    await sendText(user.tgId, '✅ از لیست دوستان حذف شد.');
    return;
  }

  // Games hub & in-chat games
  if (data.startsWith('gh:pick:')) {
    const kind = data.slice('gh:pick:'.length);
    const inv = await createGameInvite(user.id, kind);
    const botUsername = await getBotUsername();
    const link = botUsername ? `https://t.me/${botUsername}?start=${inv.token}` : inv.token;
    await sendText(
      user.tgId,
      `🎮 لینک دعوت یک‌بارمصرف بازی ساخته شد (معتبر تا ۲۴ ساعت):\n\n${link}`,
      { reply_markup: inline([[copyBtn('📋 کپی لینک بازی', link)]]) },
    );
    return;
  }
  if (data.startsWith('cgame:')) {
    const [, kind, chatIdStr] = data.split(':');
    const chat = await db.select().from(chats).where(eq(chats.id, Number(chatIdStr))).get();
    if (!chat || chat.status !== 'active' || (chat.userAId !== user.id && chat.userBId !== user.id)) return;
    const otherId = partnerIdOf(chat, user.id);
    if (kind === 'ttt') await startTttGame(chat, user.id, otherId);
    else if (kind === 'compat') await startCompatGame(chat, user.id, otherId);
    else await sendPromptGame(chat, kind, user.language);
    return;
  }
  if (data.startsWith('ttt:')) {
    const [, gid, ver, cell] = data.split(':');
    const res = await playTttMove(user, Number(gid), Number(ver), Number(cell));
    if (!res.ok) await sendText(user.tgId, `⚠️ ${res.reason === 'NOT_YOUR_TURN' ? 'الان نوبت تو نیست!' : 'حرکت معتبر نیست.'}`);
    return;
  }
  if (data.startsWith('cmp:')) {
    const [, gid, qIdx, optIdx] = data.split(':');
    const res = await answerCompatQuestion(user, Number(gid), Number(qIdx), Number(optIdx));
    if (res.next && cq.message?.message_id) {
      await editText(user.tgId, cq.message.message_id, res.next.text, {
        parse_mode: 'HTML',
        reply_markup: res.next.reply_markup,
      });
    } else if (res.waiting) {
      await sendText(user.tgId, '⏳ پاسخ‌هات ثبت شد! منتظر جواب همچتت هستیم...');
    }
    return;
  }

  // Wallet, Stars packages & shop
  if (data === 'wallet' || data === 'store' || data === 'm:coins') {
    await showWalletAndStore(user);
    return;
  }
  if (data === 'bonus') {
    const res = await claimDailyBonus(user.id);
    await sendText(user.tgId, res.ok
      ? `🎁 پاداش روزانه: +${res.reward} سکه (استریک: ${res.streak})`
      : '⏳ امروز قبلاً پاداش گرفتی!');
    return;
  }
  if (data === 'buy_custom') {
    await setState(user.id, { step: 'custom_coins' });
    await sendText(user.tgId, '✏️ تعداد سکه دلخواه را وارد کن (یا /cancel):');
    return;
  }
  if (data.startsWith('buy_pkg:')) {
    const pkgId = data.slice('buy_pkg:'.length);
    const pkg = await db.select().from(storePackages).where(eq(storePackages.id, pkgId)).get();
    if (!pkg || !pkg.active) return;

    // v2.22: Superadmin free coin grant BEFORE any invoice exists
    const free = await grantFreeCoins(user.id, pkg.coins, { reason: `pkg:${pkg.id}` });
    if (free) {
      await sendText(user.tgId, `✅ (سوپرادمین) ${formatInt(pkg.coins)} سکه رایگان اضافه شد! موجودی: ${formatInt(free.balance)}`);
      return;
    }

    const appCfg = await getSetting('app');
    if (appCfg?.paymentsTelegramEnabled === false) {
      await sendText(user.tgId, tr(user.language, 'pay_unavailable'));
      return;
    }
    const order = await createStarOrder(user.id, pkg.coins, pkg.starsPrice, { packageId: pkg.id });
    await api.sendInvoice({
      chat_id: user.tgId,
      title: pkg.labelFa,
      description: `خرید ${pkg.coins} سکه هم‌چت`,
      payload: order.payload,
      currency: 'XTR',
      prices: [{ label: `${pkg.coins} Coins`, amount: pkg.starsPrice }],
    });
    return;
  }

  // Digital store & gifts
  if (data === 'shop:menu') {
    const mono = await getSetting('monetization');
    const rows = Object.entries(SHOP_PRODUCTS).map(([sku, meta]) => (
      [btn(`${meta[user.language] ?? meta.fa} — ${mono?.[sku] ?? meta.defaultPrice} سکه`, `shop:quote:${sku}`)]
    ));
    rows.push([btn('🎨 تزئین نام (Stars)', 'emoji:menu')]);
    await sendText(user.tgId, '💎 <b>فروشگاه محصولات هم‌چت</b>', { parse_mode: 'HTML', reply_markup: inline(rows) });
    return;
  }
  if (data.startsWith('shop:quote:')) {
    const sku = data.slice('shop:quote:'.length);
    const q = await createQuote(user.id, sku);
    if (!q.ok) { await sendText(user.tgId, `⚠️ ${q.reason}`); return; }
    await sendText(user.tgId, `آیا خرید این محصول به قیمت <b>${q.quote.finalPrice}</b> سکه تأیید شود؟`, {
      parse_mode: 'HTML',
      reply_markup: inline([
        [btn('✅ تأیید خرید', `shop:confirm:${q.quote.id}`), btn('❌ لغو', 'shop:menu')],
      ]),
    });
    return;
  }
  if (data.startsWith('shop:confirm:')) {
    const qid = data.slice('shop:confirm:'.length);
    const res = await confirmQuote(user, qid);
    await sendText(user.tgId, res.ok
      ? `✅ خرید انجام شد! موجودی جدید: ${formatInt(res.balance)} سکه`
      : `⚠️ خرید ناموفق (${res.reason}).`);
    return;
  }
  if (data.startsWith('gift:menu:')) {
    const chatId = Number(data.slice('gift:menu:'.length));
    const mono = await getSetting('monetization');
    const rows = GIFT_ORDER.map((sku) => {
      const g = VISUAL_GIFTS[sku];
      return [btn(`${g.emoji} ${g[user.language] ?? g.fa} — ${mono?.[sku] ?? 5} سکه`, `gift:send:${chatId}:${sku}`)];
    });
    const summary = await getGiftSummary(user.id);
    await sendText(
      user.tgId,
      `🎁 <b>ارسال هدیه به همچت</b>\nهدیه‌های دریافتی تو: ${summary.totalVisual}`,
      { parse_mode: 'HTML', reply_markup: inline(rows) },
    );
    return;
  }
  if (data.startsWith('gift:send:')) {
    const [, , chatIdStr, sku] = data.split(':');
    const chat = await db.select().from(chats).where(eq(chats.id, Number(chatIdStr))).get();
    if (!chat || (chat.userAId !== user.id && chat.userBId !== user.id)) return;
    const recipientId = partnerIdOf(chat, user.id);
    const q = await createQuote(user.id, sku, { recipientId, chatId: chat.id });
    if (!q.ok) { await sendText(user.tgId, `⚠️ ${q.reason}`); return; }
    await sendText(user.tgId, `ارسال ${VISUAL_GIFTS[sku]?.emoji ?? '🎁'} به قیمت <b>${q.quote.finalPrice}</b> سکه؟`, {
      parse_mode: 'HTML',
      reply_markup: inline([[btn('✅ تأیید و ارسال', `shop:confirm:${q.quote.id}`), btn('❌ لغو', 'rp:cancel')]]),
    });
    return;
  }

  // Name-emoji sets (Stars)
  if (data === 'emoji:menu') {
    const owned = await getOwnedEmojiSets(user.id);
    const rows = Object.entries(EMOJI_SETS).map(([key, meta]) => [
      btn(
        `${meta.emoji} ${meta[user.language] ?? meta.fa} ${owned.has(key) ? '✅' : '(⭐ Stars)'}`,
        owned.has(key) ? `emoji:set:${key}` : `emoji:buy:${key}`,
      ),
    ]);
    rows.push([btn('✖️ حذف تزئین نام', 'emoji:set:')]);
    await sendText(user.tgId, '🎨 <b>تزئین ایموجی نام</b>', { parse_mode: 'HTML', reply_markup: inline(rows) });
    return;
  }
  if (data.startsWith('emoji:set:')) {
    const key = data.slice('emoji:set:'.length);
    if (key && !(await getOwnedEmojiSets(user.id)).has(key)) return;
    await db.update(memberProfiles).set({ nameEmoji: key, updatedAt: nowDate() }).where(eq(memberProfiles.userId, user.id)).run();
    await sendText(user.tgId, key ? `✅ تزئین «${EMOJI_SETS[key].emoji}» فعال شد!` : '✅ تزئین نام حذف شد.');
    return;
  }
  if (data.startsWith('emoji:buy:')) {
    const key = data.slice('emoji:buy:'.length);
    const res = await createEmojiSetOrder(user, key);
    if (!res.ok) { await sendText(user.tgId, `⚠️ ${res.reason}`); return; }
    await api.sendInvoice({
      chat_id: user.tgId,
      title: `🎨 تزئین نام: ${EMOJI_SETS[key].fa}`,
      description: 'مالکیت دائمی تزئین ایموجی نام',
      payload: res.order.payload,
      currency: 'XTR',
      prices: [{ label: key, amount: res.order.amount }],
    });
    return;
  }

  // Referral wallet
  if (data === 'rw:home') {
    const econ = await getSetting('economy');
    const minW = Number(econ?.referralMinWithdrawToman ?? 100000);
    await sendText(
      user.tgId,
      `💵 <b>کیف پول درآمد دعوت</b>\n\n` +
      `موجودی قابل برداشت: <b>${formatInt(user.refBalance)}</b> تومان\n` +
      `کل درآمد: <b>${formatInt(user.refEarnedTotal)}</b> تومان\n` +
      `حداقل برداشت: ${formatInt(minW)} تومان`,
      {
        parse_mode: 'HTML',
        reply_markup: inline([
          [btn('🪙 تبدیل به سکه', 'rw:convert'), btn('🏦 درخواست برداشت', 'rw:withdraw')],
        ]),
      },
    );
    return;
  }
  if (data === 'rw:convert') {
    await setState(user.id, { step: 'rw_convert' });
    await sendText(user.tgId, '🪙 مبلغ (تومان) برای تبدیل به سکه را بفرست:');
    return;
  }
  if (data === 'rw:withdraw') {
    await setState(user.id, { step: 'rw_withdraw' });
    await sendText(user.tgId, '🏦 شماره کارت ۱۶ رقمی یا شبا (IR...) را بفرست:');
    return;
  }

  // Profile edits
  if (data === 'prof:name') { await setState(user.id, { step: 'prof_name' }); await sendText(user.tgId, '✏️ نام نمایشی جدید:'); return; }
  if (data === 'prof:bio') { await setState(user.id, { step: 'prof_bio' }); await sendText(user.tgId, '📝 بیوگرافی جدید (حداکثر ۱۲۰ حرف):'); return; }
  if (data === 'prof:photo') { await setState(user.id, { step: 'prof_photo' }); await sendText(user.tgId, '📷 عکس پروفایل جدید را بفرست:'); return; }
  if (data === 'prof:lang') { await sendText(user.tgId, '🌐 زبان را انتخاب کن:', { reply_markup: languageKeyboard() }); return; }
  if (data === 'help_show') { await sendText(user.tgId, tr(user.language, 'help_body')); return; }
  if (data === 'support:new' || data === 'support:menu:general' || data === 'support:menu:payment') {
    await showSupportMenu(user, data.endsWith('payment') ? 'payment' : 'general');
    return;
  }
  if (data === 'support:create' || data === 'support:create:payment') {
    const kind = data.endsWith('payment') ? 'payment' : 'general';
    const result = await beginSupportTicket(user, kind);
    if (!result.ok) {
      await sendText(user.tgId, tr(user.language, 'support_ticket_rate'));
      return;
    }
    if (result.duplicate) await sendText(user.tgId, tr(user.language, 'support_ticket_exists', { id: result.ticket?.id ?? '—' }));
    return;
  }
  if (data.startsWith('support:status:')) {
    const ticketId = Number(data.slice('support:status:'.length));
    const tickets = await listSupportTickets({ userId: user.id, limit: 100 });
    const ticket = tickets.find((item) => item.id === ticketId);
    if (!ticket) { await sendText(user.tgId, tr(user.language, 'payment_invalid')); return; }
    const messages = ticket.resolution ? `\n${tr(user.language, 'support_resolution_sent', { id: ticket.id, status: ticket.status, resolution: ticket.resolution })}` : '';
    await sendText(user.tgId, `${tr(user.language, 'support_status_line', { id: ticket.id, kind: ticket.kind, status: ticket.status })}${messages}`);
    return;
  }
}
