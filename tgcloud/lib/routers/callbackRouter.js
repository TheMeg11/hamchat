// Inline button router. Each button is answered at once, then handled by the
// entry matching its name (the part before the first colon).
import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { memberProfiles, storePackages, users } from '../../schema.js';
import { handleAdminCallback } from '../adminBot.js';
import { getReceivedMessage, openAnonMessage } from '../anonDm.js';
import { BIRTHDAY_MAX_AGE, BIRTHDAY_MIN_AGE, applyBirthdayCallback, restartBirthday, showBirthdayStep } from '../birthday.js';
import { endChat } from '../chat.js';
import { goToNext, handleChatAction, ownChat } from '../chatScreens.js';
import {
  EMOJI_SETS, createEmojiSetOrder, getOwnedEmojiSets,
} from '../commerce.js';
import { getAdminRole } from '../adminCore.js';
import { closedForRestore, getSetting } from '../config.js';
import { reportAnswer } from '../dailyQuestion.js';
import { blockMember, getVisibleProfile, reportProfile, requestOnlineAlert } from '../discover.js';
import { answerFriendRequest, areFriends, removeMutualFriend, requestFriend } from '../friends.js';
import { liveTime, reasonMessage, tr } from '../i18n.js';
import { btn, inline, languageKeyboard } from '../keyboards.js';
import { getQueueEntry, partnerIdOf } from '../matching.js';
import { ackCallback, deleteMsgSafe, editText, sendText } from '../outbox.js';
import { clearProfileMedia } from '../profile.js';
import {
  acceptLiveChat, cancelSearch, askProfileMessage, askProfileReport, cycleBrowseFilter, inviteLiveChat, likeFromCard, likeFromChat, showNextProfile,
  saveFilter, showProfileOf, skipFromCard, startBrowsing, startRandomChat,
} from '../randomChat.js';
import { requestReconnect, respondReconnect } from '../reconnect.js';
import {
  completeRegistration, continueRegistration, promptRegistrationStep, registrationClosed, saveGender, saveRegistrationName,
  showReview, showReviewEdit, toggleReviewVisibility, useTelegramPhoto,
} from '../registration.js';
import { REPORT_REASONS, checkReporterGates, getPartnerEvidenceMessages, reasonLabel, submitAnonReport, submitChatReport } from '../reportFlow.js';
import {
  askAnonMessage, askCustomCoins, askDailyAnswer, askFor, createGameLink, giveDailyBonus, openDeepLink, saveLinkChoice, sellCoins,
  showAnonHub, showAnswers, showBuyCoins, showCoins, showDailyQuestion, showFriends, showGamesHub, showHelp, showHomeMenu, showInvite,
  showMediaManager, showPartnerChoice, showProfile, showSettings, toggleSetting,
} from '../screens.js';
import { answerCompatQuestion, answerWyr, playTttMove, sendPromptGame, startCompatGame, startTttGame, startWyrGame } from '../socialGames.js';
import { gift, shop, theme } from '../storeScreens.js';
import { beginSupportTicket, listSupportTickets, showSupportMenu } from '../support.js';
import { escapeHtml, nowDate, truncate } from '../text.js';
import { ensureUser, getActiveBan, isRegistered, languageOf, nextRegistrationStep, setState } from '../users.js';

const say = (user, key, vars, extra) => sendText(user.tgId, tr(user.language, key, vars), { parse_mode: 'HTML', ...extra });
const buttons = (rows) => ({ reply_markup: inline(rows) });
const sayReason = (user, reason) => sendText(user.tgId, reasonMessage(user.language, reason),
  reason === 'INSUFFICIENT_COINS' ? buttons([[btn(tr(user.language, 'btn_get_coins'), 'wallet')]]) : {});
const mode = (value) => (value === 'l' || value === 'v' ? value : 'b');
const lookup = async (id) => await db.select().from(users).where(eq(users.id, Number(id))).get();

// ---- sign-up ----
const registration = {
  async bd(user, parts, data, messageId) {
    const result = await applyBirthdayCallback(user, data);
    if (!result.ok) {
      const key = {
        FUTURE_DATE: 'birthday_future', AGE_TOO_YOUNG: 'birthday_age_too_young', AGE_TOO_OLD: 'birthday_age_too_old', EXPIRED_CALLBACK: 'birthday_expired',
      }[result.reason] ?? 'birthday_invalid';
      await say(user, key, { minAge: BIRTHDAY_MIN_AGE, maxAge: BIRTHDAY_MAX_AGE }, buttons([[btn(tr(user.language, 'birthday_restart'), 'reg_birth_start')]]));
    } else if (result.cancelled) await promptRegistrationStep(user, 'reg_birth', { messageId });
    else if (result.completed) {
      Object.assign(user, result.birthday, { state: user.state });
      await continueRegistration(user, 'reg_birth', { messageId });
    } else await showBirthdayStep(user, result.draft, { messageId });
  },
  reg_birth_start: async (user) => await showBirthdayStep(user, await restartBirthday(user)),
  async reg_accept(user, parts, data, messageId) {
    if (user.acceptedRulesAt) return await promptRegistrationStep(user, nextRegistrationStep(user) ?? 'reg_review', { messageId });
    user.acceptedRulesAt = nowDate();
    await db.update(users).set({ acceptedRulesAt: user.acceptedRulesAt }).where(eq(users.id, user.id)).run();
    await continueRegistration(user, 'rules', { messageId });
  },
  async reg_name_ok(user, parts, data, messageId) {
    if (user.state?.step === 'reg_name') await saveRegistrationName(user, user.displayName, { messageId });
    else await resume(user);
  },
  async reg_gender(user, [gender], data, messageId) {
    // A button from an older message must not answer a different question.
    if (user.state?.step !== 'reg_gender' || !['male', 'female'].includes(gender) || !user.birthDate) await resume(user);
    else await saveGender(user, gender, { messageId });
  },
  async reg_tg_photo(user) {
    if (user.state?.step !== 'reg_media') await resume(user);
    else if (await useTelegramPhoto(user)) await continueRegistration(user, 'reg_media');
  },
  async reg_media_done(user) {
    if (user.state?.step === 'reg_media') await continueRegistration(user, 'reg_media');
    else await resume(user);
  },
  async reg_media_clear(user, parts, data, messageId) {
    if (user.state?.step !== 'reg_media') return await resume(user);
    await clearProfileMedia(user.id);
    await promptRegistrationStep(user, 'reg_media', { messageId });
  },
  reg_review: async (user) => (nextRegistrationStep(user) === 'reg_review' ? showReview(user) : resume(user)),
  async reg_edit(user, [field]) {
    if (user.state?.step !== 'reg_review') return await resume(user);
    if (!['reg_name', 'reg_birth', 'reg_gender', 'reg_media'].includes(field)) return await showReviewEdit(user);
    user.state = { step: field, review: true };
    await promptRegistrationStep(user, field);
  },
  async reg_visible(user) {
    if (user.state?.step !== 'reg_review') return await resume(user);
    await toggleReviewVisibility(user);
    await showReview(user);
  },
  async reg_confirm(user) {
    if (user.state?.step !== 'reg_review') return await resume(user);
    const welcome = await completeRegistration(user);
    if (!welcome) return;
    const link = user.pendingFriendInvite;
    if (link) await db.update(users).set({ pendingFriendInvite: null }).where(eq(users.id, user.id)).run();
    await showHomeMenu(user, welcome, { effect: 'party' });
    // The link that brought them here finally opens.
    if (link) await openDeepLink(user, link, true);
  },
};

async function resume(user) {
  await promptRegistrationStep(user, user.state?.step === 'lang' ? 'lang' : nextRegistrationStep(user) ?? 'reg_review');
}

async function chooseLanguage(user, [lang], data, messageId) {
  if (!['fa', 'en', 'ru'].includes(lang)) return;
  await db.update(users).set({ language: lang }).where(eq(users.id, user.id)).run();
  user.language = lang;
  if (isRegistered(user)) return await showHomeMenu(user, tr(lang, 'language_saved'));
  if (!(await registrationClosed(user))) await promptRegistrationStep(user, nextRegistrationStep({ ...user, state: null }) ?? 'reg_review', { messageId });
}

// ---- available to everybody, also before sign-up and while banned ----
const support = async (user, [action, id]) => {
  const lang = user.language;
  if (action === 'create') {
    const result = await beginSupportTicket(user, id === 'payment' ? 'payment' : 'general');
    if (!result.ok) await sayReason(user, 'RATE');
    else if (result.duplicate) await say(user, 'support_ticket_exists', { id: String(result.ticket?.id ?? '—') });
  } else if (action === 'status') {
    const ticket = (await listSupportTickets({ userId: user.id, limit: 100 })).find((item) => item.id === Number(id));
    if (!ticket) return await showSupportMenu(user);
    const status = tr(lang, `st_${ticket.status}`);
    const reply = ticket.resolution ? `\n\n${tr(lang, 'support_resolution_sent', { id: String(ticket.id), resolution: escapeHtml(ticket.resolution) })}` : '';
    await sendText(user.tgId, tr(lang, 'support_status_line', { id: String(ticket.id), status }) + reply, { parse_mode: 'HTML' });
  } else await showSupportMenu(user, id === 'payment' ? 'payment' : 'general');
};

// ---- chat reports: reason -> the message in question -> confirmation ----
async function chatReport(user, [action, chatId, reason, messageId]) {
  const lang = user.language;
  if (action === 'cancel') return await say(user, 'cancelled');
  const chat = await ownChat(user, chatId);
  if (!chat || !REPORT_REASONS.some((r) => r.key === reason)) return;
  if (action === 'r' && reason !== 'bad_name') {
    const gate = await checkReporterGates(user.id, chat);
    if (!gate.ok && gate.reason !== 'NO_PARTNER_MESSAGES') return await sayReason(user, gate.reason);
    const messages = await getPartnerEvidenceMessages(chat.id, partnerIdOf(chat, user.id), 6);
    if (!messages.length) return await say(user, 'report_no_message', {}, buttons([[btn(tr(lang, 'btn_block'), `chat_block:${chat.id}`)]]));
    const rows = messages.map((m) => [btn(`💬 ${truncate(m.textContent || `[${m.msgType}]`, 36)}`, `rp:e:${chat.id}:${reason}:${m.id}`)]);
    return await say(user, 'report_pick_message', {}, buttons([...rows, [btn(tr(lang, 'btn_cancel_plain'), 'rp:cancel')]]));
  }
  if (action === 'r' || action === 'e') {
    return await say(user, 'report_confirm', { reason: reasonLabel(reason, lang) }, buttons([[
      btn(tr(lang, 'btn_report'), `rp:c:${chat.id}:${reason}:${Number(messageId) || 0}`, { style: 'danger' }), btn(tr(lang, 'btn_cancel_plain'), 'rp:cancel'),
    ]]));
  }
  if (action !== 'c') return;
  const result = await submitChatReport(user, chat.id, reason, Number(messageId) > 0 ? [Number(messageId)] : []);
  if (!result.ok) return await sayReason(user, result.reason);
  await say(user, 'report_saved', {}, buttons([[btn(tr(lang, 'btn_block'), `chat_block:${chat.id}`)]]));
}

// ---- store ----
async function nameEmoji(user, [action, key = '']) {
  const lang = user.language;
  if (action === 'buy') {
    if (!Object.hasOwn(EMOJI_SETS, key)) return;
    const result = await createEmojiSetOrder(user, key);
    if (!result.ok) return await sayReason(user, result.reason);
    const title = `${EMOJI_SETS[key].emoji} ${EMOJI_SETS[key][lang]}`;
    return await api.sendInvoice({
      chat_id: user.tgId, title, description: `${tr(lang, 'btn_name_emoji')}: ${title}`, payload: result.order.payload, currency: 'XTR',
      prices: [{ label: title, amount: result.order.amount }],
    });
  }
  const owned = await getOwnedEmojiSets(user.id);
  if (action === 'set') {
    if (key && !owned.has(key)) return;
    await db.insert(memberProfiles).values({ userId: user.id, nameEmoji: key })
      .onConflictDoUpdate({ target: memberProfiles.userId, set: { nameEmoji: key, updatedAt: nowDate() } }).run();
    return await say(user, 'saved');
  }
  const rows = Object.entries(EMOJI_SETS).map(([id, set]) => [
    btn(`${set.emoji} ${set[lang]} ${owned.has(id) ? '✅' : '⭐'}`, `emoji:${owned.has(id) ? 'set' : 'buy'}:${id}`),
  ]);
  await say(user, 'emoji_title', {}, buttons([...rows, [btn(tr(lang, 'btn_emoji_off'), 'emoji:set:')]]));
}

async function referralWallet(user, [action]) {
  if (action === 'convert' || action === 'withdraw') return await askFor(user, { step: `rw_${action}` }, tr(user.language, `ask_rw_${action}`));
  const min = Number((await getSetting('economy'))?.referralMinWithdrawToman ?? 100000);
  await say(user, 'rw_body', { balance: Number(user.refBalance ?? 0), total: Number(user.refEarnedTotal ?? 0), min }, buttons([
    [btn(tr(user.language, 'btn_rw_convert'), 'rw:convert'), btn(tr(user.language, 'btn_rw_withdraw'), 'rw:withdraw')],
  ]));
}

// ---- browsing ----
const browse = {
  start: startBrowsing,
  filter: (user, [id], data, messageId) => cycleBrowseFilter(user, id, messageId),
  async view(user, [id]) {
    const target = await getVisibleProfile(user, id);
    if (target) await showProfileOf(user, target);
    else await say(user, 'profile_gone');
  },
  msg: (user, [id]) => askProfileMessage(user, id),
  like: (user, [id, m]) => likeFromCard(user, id, mode(m)),
  next: (user, [id, m]) => skipFromCard(user, id, mode(m)),
  rep: (user, [id, m]) => askProfileReport(user, id, mode(m)),
  async block(user, [id, m]) {
    if (!(await getVisibleProfile(user, id))) return await say(user, 'profile_gone');
    await blockMember(user.id, id);
    await say(user, 'blocked_done');
    if (m !== 'v') await showNextProfile(user, mode(m));
  },
  async r(user, [id, reason, m]) {
    const target = await getVisibleProfile(user, id);
    if (!target) return await say(user, 'profile_gone');
    if (!REPORT_REASONS.some((r) => r.key === reason)) return;
    const result = await reportProfile(user, target, reason);
    if (!result.ok) return await sayReason(user, result.reason);
    await say(user, 'report_done');
    if (m !== 'v') await showNextProfile(user, mode(m));
  },
};

const question = {
  show: (user) => showDailyQuestion(user),
  answer: askDailyAnswer,
  list: (user, [offset]) => showAnswers(user, Math.max(0, Number(offset) || 0)),
  report: async (user, [id]) => { await reportAnswer(user, id); await say(user, 'report_saved'); },
};

const profile = {
  media: showMediaManager,
  name: (user) => askFor(user, { step: 'prof_name' }, tr(user.language, 'ask_new_name')),
  bio: (user) => askFor(user, { step: 'prof_bio' }, tr(user.language, 'ask_bio')),
  lang: (user) => say(user, 'choose_language', {}, { reply_markup: languageKeyboard() }),
  // Who I am matched with, from the next search on. A running search follows at
  // once; a running chat is left alone.
  async partner(user, value, messageId) {
    if (['everyone', 'male', 'female'].includes(value)) {
      await saveFilter(user, value);
      if ((await getQueueEntry(user.id))?.status === 'waiting') await startRandomChat(user, { browse: false });
    }
    await showPartnerChoice(user, value ? messageId : null);
  },
  async tgphoto(user) { if (await useTelegramPhoto(user)) await showMediaManager(user); },
  async clear(user) { await clearProfileMedia(user.id); await say(user, 'media_cleared'); await showMediaManager(user); },
  async show(user) { await setState(user.id, null); user.state = null; await showProfile(user); },
};
profile.photo = profile.media; // buttons sent by earlier versions

// Anonymous, profile and friend messages share these buttons.
async function withMessage(user, id, handler) {
  const message = await getReceivedMessage(user, id);
  if (!message) return await say(user, 'profile_gone');
  return await handler(message);
}

async function inGame(user, [kind, chatId]) {
  const chat = await ownChat(user, chatId);
  if (!chat || chat.status !== 'active') return;
  if (kind === 'ttt') await startTttGame(chat, user.id, partnerIdOf(chat, user.id));
  else if (kind === 'compat') await startCompatGame(chat, user.id, partnerIdOf(chat, user.id));
  else if (kind === 'wyr') await startWyrGame(chat, user.id, partnerIdOf(chat, user.id));
  else await sendPromptGame(chat, kind);
}

const members = {
  // random chat and the running chat
  search: (user) => startRandomChat(user),
  search_f: (user, [filter]) => startRandomChat(user, { filter }),
  stop_search: (user) => cancelSearch(user), // buttons of earlier versions
  chat_next: goToNext,
  chat_end: (user) => handleChatAction(user, 'chat_end'),
  chat_report_menu: (user) => handleChatAction(user, 'chat_report_menu'),
  async chat_block(user, [id]) {
    const chat = await ownChat(user, id);
    if (!chat) return;
    await blockMember(user.id, partnerIdOf(chat, user.id));
    if (chat.status === 'active') await endChat(chat.id, user.id, 'blocked');
    await say(user, 'blocked_done');
  },
  async chat_addfriend(user, [id]) {
    const chat = await ownChat(user, id);
    if (!chat) return;
    const result = await requestFriend(user, partnerIdOf(chat, user.id), chat.id);
    if (!result.ok) await sayReason(user, result.reason);
    else if (!result.told) await say(user, { friends: 'friend_already', sent: 'friend_asked', waiting: 'friend_waiting' }[result.status]);
  },
  // The answer to somebody's friend request.
  async fr(user, [answer, id], data, messageId) {
    const result = await answerFriendRequest(user, id, answer === 'ok');
    if (!result.ok) return await sayReason(user, result.reason);
    if (messageId) await deleteMsgSafe(user.tgId, messageId);
    if (!result.accepted) await say(user, 'friend_declined');
  },
  async like(user, [id]) {
    const chat = await ownChat(user, id);
    if (chat) await likeFromChat(user, partnerIdOf(chat, user.id), chat.id);
  },
  rp: chatReport,
  async m(user, [action, chatId]) {
    if (action !== 'recon') return await showCoins(user);
    const result = await requestReconnect(user, chatId);
    if (result.ok) await say(user, 'reconnect_sent', { until: liveTime(user.language, result.request.expiresAt) });
    else await sayReason(user, result.reason);
  },
  async recon(user, [answer, id]) {
    const result = await respondReconnect(user, Number(id), answer === 'accept');
    if (!result.ok) await sayReason(user, result.reason);
  },
  cgame: inGame,
  async ttt(user, [game, version, cell]) {
    const result = await playTttMove(user, Number(game), Number(version), Number(cell));
    if (!result.ok) await say(user, { NOT_YOUR_TURN: 'not_your_turn', GAME_OVER: 'game_over' }[result.reason] ?? 'bad_move');
  },
  async wyr(user, [game, side], data, messageId) {
    const result = await answerWyr(user, Number(game), side);
    if (!result.ok) return await say(user, result.reason === 'ALREADY_ANSWERED' ? 'answers_saved' : 'game_over');
    const text = tr(user.language, result.finished ? 'wyr_chosen' : 'wyr_waiting', { choice: result.choice });
    if (!messageId || !(await editText(user.tgId, messageId, text))) await sendText(user.tgId, text);
  },
  async cmp(user, [game, index, option], data, messageId) {
    const result = await answerCompatQuestion(user, Number(game), Number(index), Number(option));
    if (result.next) {
      const extra = { parse_mode: 'HTML', reply_markup: result.next.reply_markup };
      if (!messageId || !(await editText(user.tgId, messageId, result.next.text, extra))) await sendText(user.tgId, result.next.text, extra);
    } else if (result.waiting) await say(user, 'answers_saved');
    else if (!result.ok) await say(user, 'game_over');
  },

  // profiles
  br: (user, [action, ...rest], data, messageId) => browse[action]?.(user, rest, data, messageId),
  likes: (user) => showNextProfile(user, 'l'),
  alert: async (user) => { await requestOnlineAlert(user.id); await say(user, 'notify_set'); },
  live: (user, [id]) => inviteLiveChat(user, id),
  live_ok: (user, [id]) => acceptLiveChat(user, id),

  // anonymous messages and links
  async anon_hub(user, [action]) {
    if (action === 'send') await askFor(user, { step: 'anon_lookup' }, tr(user.language, 'ask_anon_target'));
    else await showAnonHub(user);
  },
  async anon_send(user, [id]) {
    const target = await lookup(id);
    if (target?.status === 'active' && target.id !== user.id) await askAnonMessage(user, target);
    else await say(user, 'link_invalid');
  },
  anon_open: (user, [id], data, messageId) => withMessage(user, id, (message) => openAnonMessage(user, message, messageId)),
  anon_reply: (user, [id]) => withMessage(user, id, ({ id: messageId, threadId, kind, senderId }) => askFor(
    user, { step: 'anon_reply', targetUserId: senderId, replyTo: { id: messageId, threadId, kind } }, tr(user.language, 'ask_reply'),
  )),
  anon_report: (user, [id]) => withMessage(user, id, (message) => say(user, 'report_why', {}, buttons([
    ...REPORT_REASONS.filter((r) => r.key !== 'bad_name').map((r) => [btn(r[user.language] ?? r.fa, `anon_rep_ok:${message.id}:${r.key}`)]),
    [btn(tr(user.language, 'btn_cancel_plain'), 'rp:cancel')],
  ]))),
  async anon_rep_ok(user, [id, reason = 'harassment']) {
    if (!REPORT_REASONS.some((r) => r.key === reason)) return;
    const result = await submitAnonReport(user, Number(id), reason);
    if (result.ok) await say(user, 'report_saved', {}, buttons([[btn(tr(user.language, 'btn_block'), `anon_block:${Number(id)}`)]]));
    else await sayReason(user, result.reason);
  },
  anon_block: (user, [id]) => withMessage(user, id, async (message) => {
    await blockMember(user.id, message.senderId);
    await say(user, 'blocked_done');
  }),
  link: (user, [linkMode, next]) => (['username', 'code'].includes(linkMode) ? saveLinkChoice(user, linkMode, next) : null),
  invite: showInvite,

  // friends and games
  async frdm(user, [id]) {
    const friend = await areFriends(user.id, id) ? await lookup(id) : null;
    if (!friend) return await sayReason(user, 'RECIPIENT_UNAVAILABLE');
    await askFor(user, { step: 'friend_dm', targetUserId: friend.id }, tr(user.language, 'ask_friend_message', { name: escapeHtml(friend.displayName) }));
  },
  async frdel(user, [id]) {
    const friend = await areFriends(user.id, id) ? await lookup(id) : null;
    if (!friend) return await showFriends(user);
    await say(user, 'friend_remove_ask', { name: escapeHtml(friend.displayName) }, buttons([[
      btn(tr(user.language, 'btn_remove'), `frdel_ok:${friend.id}`), btn(tr(user.language, 'btn_cancel_plain'), 'cancel'),
    ]]));
  },
  frdel_ok: async (user, [id]) => { await removeMutualFriend(user.id, id); await say(user, 'friend_removed'); },
  friends: (user, [offset]) => showFriends(user, Math.max(0, Number(offset) || 0)),
  gh: (user, [action, kind]) => (action === 'pick' ? createGameLink(user, kind) : showGamesHub(user)),
  dq: (user, [action, ...rest]) => question[action]?.(user, rest),

  // coins and store
  wallet: showCoins,
  store: showCoins,
  bonus: giveDailyBonus,
  buy_menu: showBuyCoins,
  buy_custom: askCustomCoins,
  async buy_pkg(user, parts, data) {
    const pkg = await db.select().from(storePackages).where(eq(storePackages.id, data.slice('buy_pkg:'.length))).get();
    if (pkg?.active) await sellCoins(user, pkg.coins, pkg.starsPrice, pkg.id);
  },
  shop,
  gift,
  theme,
  emoji: nameEmoji,
  rw: referralWallet,

  // profile and settings
  prof: (user, [action, value], data, messageId) => profile[action]?.(user, value, messageId),
  settings: (user) => showSettings(user),
  set: (user, [name], data, messageId) => toggleSetting(user, name, messageId),
  async remind(user) {
    await db.update(users).set({ remindersOff: true }).where(eq(users.id, user.id)).run();
    await say(user, 'reminders_off_done');
  },
  home: (user) => showHomeMenu(user),
};

const open = {
  lang: chooseLanguage,
  support,
  help_show: showHelp,
  rules_show: (user) => say(user, 'rules_full'),
  async cancel(user) {
    if (user.state?.step && isRegistered(user)) await setState(user.id, null);
    if (isRegistered(user)) await say(user, 'cancelled');
    else if (user.state?.step === 'support_compose') { await setState(user.id, null); user.state = null; await say(user, 'cancelled'); }
    else await resume(user);
  },
};
open.reg_cancel = open.cancel; // buttons sent by earlier versions

const own = (table, name) => (Object.hasOwn(table, name) ? table[name] : null);

export async function routeCallback(cq) {
  if (!cq?.from || cq.from.is_bot) return;
  if (await closedForRestore()) return await ackCallback(cq.id, tr(languageOf(cq.from), 'maintenance'), true);
  const data = String(cq.data ?? '');
  const { user } = await ensureUser(cq.from);
  if (!user || user.status === 'deleted') return await ackCallback(cq.id);

  const [name, ...parts] = data.split(':');
  // Banned members can still write to support.
  if (await getActiveBan(user.id) && name !== 'support' && data !== 'cancel') {
    return await ackCallback(cq.id, tr(user.language, 'banned_short'), true);
  }
  // Support stays open during maintenance, and administrators keep working.
  const app = await getSetting('app');
  if (app?.maintenanceMode && !['adm', 'support', 'cancel'].includes(name) && !(await getAdminRole(user.tgId))) {
    return await ackCallback(cq.id, truncate(app.maintenanceMessage || tr(user.language, 'maintenance'), 190), true);
  }
  // A like may have no other answer when it was the last profile.
  await ackCallback(cq.id, data.startsWith('br:like:') ? '❤️' : '');
  if (name === 'adm') return await handleAdminCallback(user, data);

  const messageId = cq.message?.message_id ?? null;
  const registered = isRegistered(user);
  const handler = own(open, name);
  if (handler) return await handler(user, parts, data, messageId);

  const signup = own(registration, name);
  if (signup || name.startsWith('reg_')) {
    if (registered) return await showHomeMenu(user);
    if (await registrationClosed(user)) return;
    return signup ? await signup(user, parts, data, messageId) : await resume(user);
  }
  if (!registered) {
    if (await registrationClosed(user)) return;
    await say(user, 'need_registration');
    return await resume(user);
  }
  await own(members, name)?.(user, parts, data, messageId);
}
