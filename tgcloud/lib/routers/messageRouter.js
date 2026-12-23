// Message update router: payments, commands, deep links, admin steps, sign-up,
// menu buttons, half-finished input steps and the live chat relay, in that order.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../../schema.js';
import { showAdminHome, handleAdminTextStep } from '../adminBot.js';
import { getAdminRole } from '../adminCore.js';
import { recordAdStart } from '../ads.js';
import { deliverAnonMessage } from '../anonDm.js';
import { relayChatMessage } from '../chat.js';
import { handleChatAction } from '../chatScreens.js';
import { EMOJI_SETS } from '../commerce.js';
import { closedForRestore, getSetting, getModerationDictionary } from '../config.js';
import { ANSWER_MAX, saveAnswer } from '../dailyQuestion.js';
import { markViewed, nextProfile } from '../discover.js';
import { settleStarPayment } from '../economy.js';
import { isSuperadminByTgId } from '../feePolicy.js';
import { reasonMessage, tr } from '../i18n.js';
import { actionForLabel, btn, inline } from '../keyboards.js';
import { getActiveChat } from '../matching.js';
import { looksLikeFileId, sendFileLookup } from '../mediaInspect.js';
import { moderateText } from '../moderation.js';
import { sendText } from '../outbox.js';
import { bannedText } from '../reportFlow.js';
import { cancelSearch, startBrowsing, startRandomChat } from '../randomChat.js';
import { convertToCoins, requestWithdrawal } from '../refWallet.js';
import {
  handleRegistrationMessage, promptRegistrationStep, receiveProfileMedia, registrationClosed, validDisplayName,
} from '../registration.js';
import {
  askAnonMessage, giveDailyBonus, mediaRows, openDeepLink, sellCoins, showAnonHub, showAnswers, showCoins,
  showDailyQuestion, showFriends, showGamesHub, showHelp, showHomeMenu, showInvite, showMore, showProfile, showSettings,
} from '../screens.js';
import { collectBackupFile } from '../restore.js';
import { ensureBotSetup } from '../setup.js';
import { enterPromo } from '../storeScreens.js';
import { createSupportTicket, showSupportMenu } from '../support.js';
import { ensureUser, getActiveBan, isRegistered, languageOf, nextRegistrationStep, resolveUser, setState, stateStartedAt } from '../users.js';
import { normalizeBio } from '../validators.js';
import { parseIntStrict } from '../text.js';

// Every menu entry, by the name used for reply buttons and commands.
const ACTIONS = {
  search: (user) => startRandomChat(user),
  browse: startBrowsing,
  anon_hub: showAnonHub,
  profile: showProfile,
  games_hub: showGamesHub,
  friends: (user) => showFriends(user),
  coins: showCoins,
  home_more: showMore,
  settings: showSettings,
  invite: showInvite,
  bonus: giveDailyBonus,
  question: showDailyQuestion,
  admin_panel: showAdminHome,
  stop_search: cancelSearch,
  // /stop leaves whatever is running: the chat, otherwise the search.
  stop: async (user) => (await getActiveChat(user.id) ? handleChatAction(user, 'chat_end') : ACTIONS.stop_search(user)),
  gift: async (user) => (await getActiveChat(user.id)
    ? handleChatAction(user, 'chat_more') : sendText(user.tgId, tr(user.language, 'gift_only_chat'))),
};

// Listed commands first; the rest are older names that keep working when typed.
const COMMANDS = {
  '/chat': 'search', '/browse': 'browse', '/link': 'anon_hub', '/profile': 'profile', '/coins': 'coins',
  '/search': 'search', '/stop': 'stop', '/next': 'chat_next', '/msg': 'anon_hub', '/friends': 'friends', '/games': 'games_hub',
  '/bonus': 'bonus', '/gift': 'gift', '/invite': 'invite', '/settings': 'settings', '/question': 'question', '/more': 'home_more',
};

async function handleAction(user, action) {
  // Opening another screen abandons a half-written step.
  if (user.state?.step) {
    await setState(user.id, null);
    user.state = null;
  }
  if (ACTIONS[action]) await ACTIONS[action](user);
  else await handleChatAction(user, action);
}

const step = {
  async anon_lookup(user, msg, text) {
    const target = await resolveUser(text, { internalIds: false });
    const key = !target || target.status !== 'active' || !isRegistered(target) ? 'anon_target_missing' : target.id === user.id ? 'anon_target_self' : null;
    if (key) return await sendText(user.tgId, tr(user.language, key), cancelKeyboard(user));
    return await askAnonMessage(user, target);
  },
  anon_send: (user, msg) => deliver(user, msg, { kind: 'anon' }),
  anon_reply: (user, msg) => deliver(user, msg, { replyTo: user.state.replyTo }),
  friend_dm: (user, msg) => deliver(user, msg, { kind: 'friend' }),
  prof_msg: (user, msg) => deliver(user, msg, { kind: 'profile' }),
  async prof_name(user, msg, text) {
    const name = await validDisplayName(text);
    if (!name) return await sendText(user.tgId, tr(user.language, 'name_invalid'), cancelKeyboard(user));
    await saveProfileField(user, { displayName: name });
  },
  async prof_bio(user, msg, text) {
    const dict = await getModerationDictionary();
    const bio = normalizeBio(text);
    // The bio is public, so contact details are refused whatever the chat rules are.
    const rules = { ...await getSetting('moderation'), blockUrls: true, blockPhoneNumbers: true, blockTelegramHandles: true, blockInstagramIds: true };
    if (!bio || !moderateText(bio, rules, dict.words, dict.allow).ok) {
      return await sendText(user.tgId, tr(user.language, 'bio_blocked'), cancelKeyboard(user));
    }
    await saveProfileField(user, { bio, bioStatus: 'pending' });
  },
  // Stays open, so several files or an album can be sent one after another.
  prof_photo: (user, msg) => receiveProfileMedia(user, msg, mediaRows(user)),
  async dq_answer(user, msg, text) {
    const lang = user.language;
    const result = await saveAnswer(user, user.state.day, text);
    if (!result.ok && result.reason !== 'QUESTION_CHANGED' && result.reason !== 'ALREADY_ANSWERED') {
      const body = result.reason === 'LENGTH' ? tr(lang, 'dq_too_long', { max: ANSWER_MAX }) : reasonMessage(lang, result.reason);
      return await sendText(user.tgId, body, cancelKeyboard(user));
    }
    await setState(user.id, null);
    if (result.reason === 'QUESTION_CHANGED') return await showDailyQuestion(user, tr(lang, 'dq_changed'));
    if (result.ok) await sendText(user.tgId, tr(lang, 'dq_saved', { reward: result.reward }));
    return await showAnswers(user);
  },
  async custom_coins(user, msg, text) {
    const store = await getSetting('store');
    const min = Number(store?.customMinCoins ?? 10);
    const max = Number(store?.customMaxCoins ?? 5000);
    const coins = parseIntStrict(text);
    if (coins === null || coins < min || coins > max) {
      return await sendText(user.tgId, tr(user.language, 'ask_custom_coins', { min, max }), cancelKeyboard(user));
    }
    await setState(user.id, null);
    return await sellCoins(user, coins, null, 'custom');
  },
  async promo_code(user, msg, text) {
    if (await enterPromo(user, text)) await setState(user.id, null);
  },
  async rw_convert(user, msg, text) {
    await setState(user.id, null);
    const result = await convertToCoins(user.id, parseIntStrict(text) ?? 0);
    return await sendText(user.tgId, result.ok
      ? tr(user.language, 'rw_converted', { toman: result.tomanSpent, coins: result.coins })
      : reasonMessage(user.language, result.reason));
  },
  async rw_withdraw(user, msg, text, activeChat) {
    if (activeChat) return await sendText(user.tgId, tr(user.language, 'rw_in_chat'));
    await setState(user.id, null);
    const result = await requestWithdrawal(user.id, text);
    return await sendText(user.tgId, result.ok
      ? tr(user.language, 'rw_requested', { id: result.request.id, toman: result.request.amountToman })
      : reasonMessage(user.language, result.reason));
  },
};
const MEDIA_STEPS = new Set(['anon_send', 'anon_reply', 'friend_dm', 'prof_msg', 'prof_photo']);

function cancelKeyboard(user) {
  return { reply_markup: inline([[btn(tr(user.language, 'btn_cancel_plain'), 'cancel')]]) };
}

async function saveProfileField(user, values) {
  await db.update(users).set({ ...values, state: null }).where(eq(users.id, user.id)).run();
  Object.assign(user, values, { state: null });
  await sendText(user.tgId, tr(user.language, 'saved'));
  await showProfile(user);
}

async function deliver(user, msg, options) {
  const lang = user.language;
  const target = await db.select().from(users).where(eq(users.id, Number(user.state.targetUserId))).get();
  const result = await deliverAnonMessage(user, target, msg, options);
  // Wrong content can be corrected right away; other failures end the step.
  const retry = ['SLOW', 'REPEAT', 'MEDIA_DISABLED', 'MEDIA_TOO_BIG', 'profanity', 'url', 'phone', 'email', 'handle', 'instagram'].includes(result.reason);
  if (!retry) {
    await setState(user.id, null);
    user.state = null;
  }
  if (!result.ok) {
    return await sendText(user.tgId, reasonMessage(lang, result.reason), retry ? cancelKeyboard(user)
      : result.reason === 'INSUFFICIENT_COINS' ? { reply_markup: inline([[btn(tr(lang, 'btn_get_coins'), 'wallet')]]) } : {});
  }
  if (result.kind === 'profile') {
    await markViewed(user.id, target.id, 'message');
    return await sendText(user.tgId, tr(lang, 'message_sent'), await nextProfile(user)
      ? { reply_markup: inline([[btn(tr(lang, 'btn_keep_browsing'), 'br:start')]]) } : {});
  }
  if (options.replyTo) return await sendText(user.tgId, tr(lang, result.kind === 'anon' ? 'anon_reply_sent' : 'reply_sent'));
  if (result.kind === 'friend') return await sendText(user.tgId, tr(lang, 'friend_sent'));
  return await sendText(user.tgId, tr(lang, 'anon_sent'), { reply_markup: inline([[btn(tr(lang, 'btn_my_link'), 'anon_hub')]]) });
}

async function submitSupport(user, text) {
  const lang = user.language;
  if (Math.floor(Date.now() / 1000) - Number(user.state.startedAt ?? 0) > 1800) {
    await setState(user.id, null);
    return await sendText(user.tgId, tr(lang, 'step_expired'));
  }
  const result = await createSupportTicket(user, user.state.supportKind === 'payment' ? 'payment' : 'general', { body: text });
  if (!result.ok && result.reason === 'INVALID_CONTENT') {
    return await sendText(user.tgId, tr(lang, 'support_no_private_content'), cancelKeyboard(user));
  }
  await setState(user.id, null);
  if (!result.ok) return await sendText(user.tgId, reasonMessage(lang, result.reason));
  return await sendText(user.tgId, tr(lang, result.duplicate ? 'support_ticket_exists' : 'support_ticket_created', { id: String(result.ticket?.id ?? '—') }));
}

export async function routeMessage(msg) {
  if (!msg?.from || msg.from.is_bot || msg.chat?.type !== 'private') return;
  if (await closedForRestore()) return await sendText(msg.from.id, tr(languageOf(msg.from), 'maintenance'));
  await ensureBotSetup();

  // The owner sends the files of a backup back for a restore.
  if (msg.document) {
    const files = await collectBackupFile(msg.from.id, msg.document);
    if (files) return await sendText(msg.from.id, `✅ فایل پشتیبان دریافت شد (${files} فایل).\nبعد از فرستادن همهٔ فایل‌ها، در پنل «پشتیبان‌گیری» و بعد «بازگردانی» را باز کنید.`);
  }

  // Completed Telegram Stars payments come first and are idempotent.
  if (msg.successful_payment) {
    const res = await settleStarPayment(msg);
    const { user } = await ensureUser(msg.from);
    const lang = user?.language ?? 'fa';
    if (res.ok && !res.duplicate) {
      const set = EMOJI_SETS[String(res.order.packageId ?? '').replace(/^emoji:/, '')];
      await sendText(msg.from.id, set ? tr(lang, 'emoji_bought', { name: `${set.emoji} ${set[lang]}` })
        : tr(lang, 'payment_success', { coins: Number(res.order.coins) }), { effect: 'party' });
    } else if (!res.ok) {
      console.error('Stars settlement rejected:', res.reason);
      await sendText(msg.from.id, tr(lang, res.reason === 'INVALID_PAYMENT' ? 'payment_invalid' : 'payment_review'));
    }
    return;
  }

  const { user } = await ensureUser(msg.from);
  // Being removed right now; the account is gone within a moment.
  if (!user || user.status === 'deleted') return;
  const lang = user.language;
  const text = typeof msg.text === 'string' ? msg.text.trim() : '';
  const [first] = text.split(/\s+/);
  const isCommand = text.startsWith('/');
  const cmd = isCommand ? first.split('@')[0].toLowerCase() : '';
  const arg = isCommand ? text.slice(first.length).trim() : '';

  // Counted before anything can stop the visit (ban, maintenance, closed sign-up).
  const fromAd = cmd === '/start' && arg ? await recordAdStart(user, arg) : false;

  const ban = await getActiveBan(user.id);
  if (ban) {
    // A banned member can still reach support.
    if (cmd === '/support' || cmd === '/paysupport') await showSupportMenu(user, cmd === '/support' ? 'general' : 'payment');
    else if (user.state?.step === 'support_compose' && text && !isCommand) await submitSupport(user, text);
    else {
      await sendText(user.tgId, bannedText(user, ban), {
        parse_mode: 'HTML',
        reply_markup: inline([[btn(tr(lang, 'btn_support'), 'support:new')]]),
      });
    }
    return;
  }
  const registered = isRegistered(user);

  // Commands that work at any moment, even before sign-up is finished.
  if (cmd === '/cancel') {
    if (registered) {
      await setState(user.id, null);
      await showHomeMenu(user, tr(lang, 'cancelled'));
    } else {
      await promptRegistrationStep(user, user.state?.step === 'lang' ? 'lang' : nextRegistrationStep(user) ?? 'reg_review');
    }
    return;
  }
  if (cmd === '/help') return await showHelp(user);
  if (cmd === '/rules') return await sendText(user.tgId, tr(lang, 'rules_full'), { parse_mode: 'HTML' });
  if (cmd === '/terms') return await sendText(user.tgId, tr(lang, 'terms_body'), { parse_mode: 'HTML' });
  if (cmd === '/support') return await showSupportMenu(user, 'general');
  if (cmd === '/paysupport') return await showSupportMenu(user, 'payment');
  if (cmd === '/admin') {
    if (!(await showAdminHome(user))) await sendText(user.tgId, tr(lang, 'admin_denied'));
    return;
  }
  if (cmd === '/file') {
    if (await isSuperadminByTgId(user.tgId)) {
      if (arg) await sendFileLookup(user.tgId, lang, arg);
      else await sendText(user.tgId, 'استفاده: /file <file_id>');
    }
    return;
  }

  // Armed admin steps run before menu buttons and the chat relay.
  if (user.state?.step?.startsWith('adm_') && !isCommand && await handleAdminTextStep(user, msg)) return;

  const writingToSupport = user.state?.step === 'support_compose' && text && !isCommand && !actionForLabel(text);
  const app = await getSetting('app');
  if (app?.maintenanceMode && !writingToSupport && !(await getAdminRole(user.tgId))) {
    await sendText(user.tgId, app.maintenanceMessage || tr(lang, 'maintenance'));
    return;
  }

  if (cmd === '/start') {
    if (arg && !fromAd && await openDeepLink(user, arg, registered)) return;
    if (!registered) {
      if (await registrationClosed(user)) return;
      const next = user.state?.step === 'lang' || !user.acceptedRulesAt ? 'lang' : nextRegistrationStep(user);
      await promptRegistrationStep(user, next ?? 'reg_review');
      return;
    }
    if (user.state?.step) await setState(user.id, null);
    await showHomeMenu(user);
    return;
  }

  if (writingToSupport) return await submitSupport(user, text);

  if (!registered) {
    if (await registrationClosed(user)) return;
    if (isCommand) await promptRegistrationStep(user, user.state?.step === 'lang' ? 'lang' : nextRegistrationStep(user) ?? 'reg_review');
    else await handleRegistrationMessage(user, msg, text);
    return;
  }

  // Owners can paste a bare file_id to inspect it (only when nothing is pending).
  if (!user.state?.step && !isCommand && text && looksLikeFileId(text) && await isSuperadminByTgId(user.tgId)) {
    await sendFileLookup(user.tgId, lang, text);
    return;
  }

  if (COMMANDS[cmd]) return await handleAction(user, COMMANDS[cmd]);
  if (isCommand) return await showHomeMenu(user);

  // Menu buttons, in any language. Forwarded texts are never taken for a tap.
  const isForwarded = Boolean(msg.forward_origin || msg.forward_from || msg.forward_from_chat);
  const action = !isForwarded && text ? actionForLabel(text) : null;
  if (action) return await handleAction(user, action);

  const activeChat = await getActiveChat(user.id);
  const handler = step[user.state?.step];
  if (handler) {
    // A step opened before the chat began must not swallow chat messages.
    const fresh = !activeChat || stateStartedAt(user.state) >= Math.floor(activeChat.startedAt.getTime() / 1000);
    if (fresh) {
      if (!text && !MEDIA_STEPS.has(user.state.step)) {
        await sendText(user.tgId, reasonMessage(lang, 'TEXT_ONLY'), cancelKeyboard(user));
        return;
      }
      await handler(user, msg, text, activeChat);
      return;
    }
    await setState(user.id, null);
  }

  if (activeChat) {
    await relayChatMessage(user, msg);
    return;
  }
  await showHomeMenu(user);
}
