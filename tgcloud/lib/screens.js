// Menu screens. Each function sends one self-contained screen, so both routers
// (typed text and inline buttons) show exactly the same thing.
import { api, db } from 'sdk';
import { users } from '../schema.js';
import { eq } from 'sdk/db';
import { getAdminRole } from './adminCore.js';
import { getMemberPerks, inviteVipProgress } from './commerce.js';
import { getSetting } from './config.js';
import { getTodaySummary, listAnswers } from './dailyQuestion.js';
import { nextTehranMidnight } from './dates.js';
import { countNewLikes } from './discover.js';
import { createStarOrder, customStarsPrice, getMessageCost, grantFreeCoins, listActivePackages } from './economy.js';
import { countLikesReceived, befriend, getFriendInviteOwner, listFriends } from './friends.js';
import { HUB_GAMES, acceptGameInvite, createGameInvite } from './gameHub.js';
import { liveTime, reasonMessage, tr } from './i18n.js';
import { btn, chatReplyKeyboard, copyBtn, homeReplyKeyboard, inline, urlBtn } from './keyboards.js';
import { chooseLinkMode, findLinkOwner, getLinkSuffix, shareUrl, startLink } from './links.js';
import { getActiveChat, searchPreference } from './matching.js';
import { editText, sendText } from './outbox.js';
import { MAX_PROFILE_MEDIA, listProfileMedia, sendProfile } from './profile.js';
import { digits, escapeHtml, truncate } from './text.js';
import { bindReferrer, claimDailyBonus, dailyBonusOpen, ensureFriendInviteCode, setState } from './users.js';

const html = (rows) => ({ parse_mode: 'HTML', ...(rows ? { reply_markup: inline(rows) } : {}) });
const packageLabel = (pkg, lang) => (lang === 'en' ? pkg.labelEn : lang === 'ru' ? pkg.labelRu : pkg.labelFa) || pkg.labelFa;
const cancelRow = (user) => [btn(tr(user.language, 'btn_cancel_plain'), 'cancel')];

export async function askFor(user, state, text, rows = [cancelRow(user)]) {
  user.state = await setState(user.id, state);
  await sendText(user.tgId, text, html(rows));
}

export async function showHomeMenu(user, text = null, extra = {}) {
  const lang = user.language;
  const chat = await getActiveChat(user.id);
  // Never replace the chat buttons while a chat is running.
  const reply_markup = chat
    ? chatReplyKeyboard(lang, { isFriendRoom: chat.kind === 'friend' })
    : homeReplyKeyboard(lang, { isAdmin: Boolean(await getAdminRole(user.tgId)) });
  await sendText(user.tgId, text ?? tr(lang, chat ? 'in_chat_already' : 'main_menu'), { parse_mode: 'HTML', reply_markup, ...extra });
}

export async function showMore(user) {
  const lang = user.language;
  const t = (key) => tr(lang, key);
  await sendText(user.tgId, t('more_menu'), html([
    lang === 'fa' ? [btn(t('btn_question'), 'dq:show')] : [],
    [btn(t('btn_settings'), 'settings'), btn(t('btn_language'), 'prof:lang')],
    [btn(t('btn_help'), 'help_show'), btn(t('btn_rules'), 'rules_show')],
    [btn(t('btn_support'), 'support:new')],
  ]));
}

export async function showHelp(user) {
  const lang = user.language;
  const econ = await getSetting('economy');
  await sendText(user.tgId, tr(lang, 'help_body', {
    message: await getMessageCost(), anon: await getMessageCost('anon'), free: Number(econ?.freeProfileMessages ?? 10),
  }), html([[btn(tr(lang, 'btn_support'), 'support:new'), btn(tr(lang, 'btn_rules'), 'rules_show')]]));
}

// ---- profile & settings ----
// What is running and when it ends, for the profile and the store.
export function perkLines(lang, vipUntil, passUntil) {
  return [
    vipUntil && tr(lang, 'vip_until', { until: liveTime(lang, vipUntil) }),
    passUntil && tr(lang, 'pass_until', { until: liveTime(lang, passUntil) }),
  ].filter(Boolean);
}

export async function showProfile(user) {
  const lang = user.language;
  const [likes, fresh, { vipUntil, passUntil }] = await Promise.all([countLikesReceived(user.id), countNewLikes(user), getMemberPerks(user.id)]);
  await sendProfile(user, user, {
    own: true,
    footer: [tr(lang, 'my_profile_stats', {
      id: user.publicId, coins: user.coinBalance,
      // Zeros are left out: they say nothing and make the bot look empty.
      counts: [['stat_likes', likes], ['stat_chats', user.totalChats], ['stat_invites', user.referralCount]]
        .filter(([, count]) => count > 0).map(([key, count]) => `${tr(lang, key, { count })}\n`).join(''),
      visible: tr(lang, user.discoverStatus === 'on' ? 'on' : 'off'),
    }), ...perkLines(lang, vipUntil, passUntil)].join('\n'),
    reply_markup: inline([
      fresh > 0 ? [btn(tr(lang, 'btn_likes_inbox', { count: fresh }), 'likes:show', { style: 'primary' })] : [],
      [btn(tr(lang, 'field_media'), 'prof:media')],
      [btn(tr(lang, 'field_name'), 'prof:name'), btn(tr(lang, 'field_bio'), 'prof:bio')],
      [btn(tr(lang, 'field_partner', { value: await partnerLabel(user) }), 'prof:partner')],
      [btn(tr(lang, 'btn_themes'), 'theme:menu'), btn(tr(lang, 'btn_name_emoji'), 'emoji:menu')],
      [btn(tr(lang, 'btn_settings'), 'settings')],
    ]),
  });
}

// What the member chose, or the default while nothing is chosen.
async function partnerLabel(user) {
  const { filter } = await searchPreference(user);
  return tr(user.language, `filter_${filter}`);
}

export async function showPartnerChoice(user, messageId = null) {
  const lang = user.language;
  const { filter } = await searchPreference(user);
  const body = tr(lang, user.filterChosen ? 'partner_body' : 'partner_body_default');
  const extra = html([
    ['female', 'male', 'everyone'].map((key) => btn(`${key === filter ? '✅ ' : ''}${tr(lang, `filter_${key}`)}`, `prof:partner:${key}`)),
    [btn(tr(lang, 'btn_step_back'), 'prof:show')],
  ]);
  if (messageId && await editText(user.tgId, messageId, body, extra)) return;
  await sendText(user.tgId, body, extra);
}

export async function showMediaManager(user) {
  const lang = user.language;
  const count = (await listProfileMedia(user.id)).length;
  await askFor(user, { step: 'prof_photo' }, tr(lang, 'media_manage', { count, max: MAX_PROFILE_MEDIA }), mediaRows(user, count));
}

export function mediaRows(user, count = 1) {
  const lang = user.language;
  return [
    [btn(tr(lang, 'btn_use_tg_photo'), 'prof:tgphoto')],
    [...(count ? [btn(tr(lang, 'btn_media_clear'), 'prof:clear')] : []), btn(tr(lang, 'btn_continue'), 'prof:show', { style: 'success' })],
  ];
}

export async function showSettings(user, messageId = null) {
  const lang = user.language;
  const state = (on) => ({ state: tr(lang, on ? 'on' : 'off') });
  const extra = html([
    [btn(tr(lang, 'set_visible', state(user.discoverStatus === 'on')), 'set:visible')],
    [btn(tr(lang, 'set_photo', state(user.showPhoto !== false)), 'set:photo'), btn(tr(lang, 'set_bio', state(user.showBio !== false)), 'set:bio')],
    [btn(tr(lang, 'set_seen', state(user.showLastSeen === true)), 'set:seen')],
    [btn(tr(lang, 'set_anon', state(user.anonNotify !== false)), 'set:anon')],
    [btn(tr(lang, 'set_reminders', state(!user.remindersOff)), 'set:reminders')],
    [btn(tr(lang, 'btn_language'), 'prof:lang')],
  ]);
  if (messageId && await editText(user.tgId, messageId, tr(lang, 'settings_body'), extra)) return;
  await sendText(user.tgId, tr(lang, 'settings_body'), extra);
}

export async function toggleSetting(user, name, messageId) {
  const change = {
    visible: { discoverStatus: user.discoverStatus === 'on' ? 'off' : 'on' },
    photo: { showPhoto: user.showPhoto === false },
    bio: { showBio: user.showBio === false },
    seen: { showLastSeen: user.showLastSeen !== true },
    anon: { anonNotify: user.anonNotify === false },
    reminders: { remindersOff: !user.remindersOff },
  }[name];
  if (!change) return;
  await db.update(users).set(change).where(eq(users.id, user.id)).run();
  Object.assign(user, change);
  await showSettings(user, messageId);
}

// ---- links ----
// Asks once whether the link shows the username or a code. Returns the suffix,
// or null after asking; `next` is the screen to open once chosen.
async function suffixOrAsk(user, next) {
  const suffix = await getLinkSuffix(user);
  if (suffix) return suffix;
  const lang = user.language;
  await sendText(user.tgId, tr(lang, 'link_choice', { username: escapeHtml(user.username.toLowerCase()) }), html([
    [btn(tr(lang, 'btn_link_username'), `link:username:${next}`)],
    [btn(tr(lang, 'btn_link_code'), `link:code:${next}`)],
  ]));
  return null;
}

export async function saveLinkChoice(user, mode, next) {
  const { taken } = await chooseLinkMode(user, mode);
  if (taken) await sendText(user.tgId, tr(user.language, 'link_username_taken'));
  if (next === 'invite') await showInvite(user);
  else await showAnonHub(user);
}

export async function showAnonHub(user) {
  const suffix = await suffixOrAsk(user, 'anon');
  if (!suffix) return;
  const lang = user.language;
  const link = await startLink(`c${suffix}`);
  await sendText(user.tgId, tr(lang, 'anon_hub_body', { link }), { ...html([
    [urlBtn(tr(lang, 'btn_share_link'), shareUrl(link, tr(lang, 'share_anon_text')), 'primary')],
    [copyBtn(tr(lang, 'btn_copy_link'), link)],
    [btn(tr(lang, 'btn_write_someone'), 'anon_hub:send')],
  ]), link_preview_options: { is_disabled: true } });
}

// Coins for each side of an invitation; 0 when invitations are switched off.
async function inviteReward() {
  const [app, econ] = await Promise.all([getSetting('app'), getSetting('economy')]);
  return app?.enableReferralSystem === false ? 0 : Math.max(0, Number(econ?.referralRewardPerParty ?? 50));
}

export async function showInvite(user) {
  const suffix = await suffixOrAsk(user, 'invite');
  if (!suffix) return;
  const lang = user.language;
  const link = await startLink(`r${suffix}`);
  const [coins, progress] = await Promise.all([inviteReward(), inviteVipProgress(user.id)]);
  const body = [tr(lang, 'invite_body', { link }), coins && tr(lang, 'invite_reward', { coins }),
    progress && [tr(lang, 'invite_vip', progress), progress.done > 0 && tr(lang, 'invite_vip_done', progress)].filter(Boolean).join('\n'),
    user.referralCount > 0 && tr(lang, 'invite_count', { count: user.referralCount })];
  const share = [tr(lang, 'share_ref_text'), coins && tr(lang, 'share_ref_reward', { coins })].filter(Boolean).join('\n');
  await sendText(user.tgId, body.filter(Boolean).join('\n\n'), { ...html([
    [urlBtn(tr(lang, 'btn_share_invite'), shareUrl(link, `${share} 👆`), 'primary')],
    [copyBtn(tr(lang, 'btn_copy_link'), link)],
  ]), link_preview_options: { is_disabled: true } });
}

// r = invite, c (and the older a) = anonymous message, f = friendship, g = game.
// While somebody is still registering, the link waits in pendingFriendInvite.
export async function openDeepLink(user, payload, registered) {
  const kind = payload[0];
  const rest = payload.slice(1);
  if (!rest) return false;
  if (kind === 'r') {
    const owner = await findLinkOwner('referral', rest);
    if (owner) await bindReferrer(user.id, owner.id, 'direct');
    return false;
  }
  if (!['c', 'a', 'f', 'g'].includes(kind)) return false;
  if (!registered) {
    if (kind === 'f') {
      const owner = await getFriendInviteOwner(payload);
      if (owner) await bindReferrer(user.id, owner.id, 'friend_link');
    }
    await db.update(users).set({ pendingFriendInvite: payload.slice(0, 64) }).where(eq(users.id, user.id)).run();
    return false;
  }
  const lang = user.language;
  if (kind === 'g') {
    const result = await acceptGameInvite(user, payload);
    if (!result.ok) await sendText(user.tgId, reasonMessage(lang, result.reason));
    return true;
  }
  if (kind === 'f') {
    const owner = await getFriendInviteOwner(payload);
    if (!owner || owner.id === user.id) await showHomeMenu(user, tr(lang, 'link_invalid'));
    else {
      const result = await befriend(user, owner.id);
      await showHomeMenu(user, result.ok ? tr(lang, 'friend_added') : reasonMessage(lang, result.reason));
    }
    return true;
  }
  const owner = await findLinkOwner('anon', rest);
  if (!owner || owner.status !== 'active') await showHomeMenu(user, tr(lang, 'link_invalid'));
  // Opening one's own link is a test of it, so show the hub instead of an error.
  else if (owner.id === user.id) await showAnonHub(user);
  else await askAnonMessage(user, owner);
  return true;
}

export async function askAnonMessage(user, target) {
  await askFor(user, { step: 'anon_send', targetUserId: target.id }, tr(user.language, 'ask_anon_message', { name: escapeHtml(target.displayName) }));
}

// ---- coins ----
export async function showCoins(user) {
  const lang = user.language;
  const [app, invite] = await Promise.all([getSetting('app'), inviteReward()]);
  const free = [
    app?.enableDailyRewards !== false && tr(lang, 'free_bonus'),
    lang === 'fa' && tr(lang, 'free_question'),
    invite && tr(lang, 'free_invite', { coins: invite }),
  ].filter(Boolean);
  const body = tr(lang, 'coins_body', { coins: user.coinBalance }) + (free.length ? `\n\n${tr(lang, 'free_title')}\n${free.join('\n')}` : '');
  await sendText(user.tgId, body, html([
    ...(await dailyBonusOpen(user.id) ? [[btn(tr(lang, 'btn_bonus'), 'bonus')]] : []),
    lang === 'fa' ? [btn(tr(lang, 'btn_question'), 'dq:show'), btn(tr(lang, 'btn_invite'), 'invite')] : [btn(tr(lang, 'btn_invite'), 'invite')],
    [btn(tr(lang, 'btn_buy_coins'), 'buy_menu'), btn(tr(lang, 'btn_shop'), 'shop:menu')],
    [btn(tr(lang, 'btn_ref_wallet'), 'rw:home')],
  ]));
}

export async function showBuyCoins(user) {
  const lang = user.language;
  const rows = (await listActivePackages()).map((p) => [btn(`${packageLabel(p, lang)} · ⭐ ${digits(lang, p.starsPrice)}`, `buy_pkg:${p.id}`)]);
  rows.push([btn(tr(lang, 'btn_custom_amount'), 'buy_custom')]);
  await sendText(user.tgId, tr(lang, 'buy_body'), html(rows));
}

export async function askCustomCoins(user) {
  const store = await getSetting('store');
  await askFor(user, { step: 'custom_coins' }, tr(user.language, 'ask_custom_coins', {
    min: Number(store?.customMinCoins ?? 10), max: Number(store?.customMaxCoins ?? 5000),
  }));
}

// Owners receive coins for free; everybody else gets a Telegram Stars invoice.
export async function sellCoins(user, coins, starsPrice, packageId) {
  const lang = user.language;
  const free = await grantFreeCoins(user.id, coins, { reason: packageId === 'custom' ? 'custom_superadmin' : `pkg:${packageId}` });
  if (free) return await sendText(user.tgId, tr(lang, 'admin_free_coins', { coins }));
  if ((await getSetting('app'))?.paymentsTelegramEnabled === false) return await sendText(user.tgId, tr(lang, 'pay_unavailable'));
  const stars = starsPrice ?? await customStarsPrice(coins);
  const order = await createStarOrder(user.id, coins, stars, { packageId });
  const title = tr(lang, 'coins_invoice', { coins });
  await api.sendInvoice({
    chat_id: user.tgId, title, description: title, payload: order.payload, currency: 'XTR', prices: [{ label: title, amount: stars }],
  });
}

export async function giveDailyBonus(user) {
  const lang = user.language;
  const result = await claimDailyBonus(user.id);
  const next = liveTime(lang, nextTehranMidnight());
  await sendText(user.tgId, result.ok
    ? [tr(lang, 'bonus_ok', { reward: result.reward, streak: result.streak }), result.vip && tr(lang, 'bonus_vip'), tr(lang, 'bonus_next', { next })].filter(Boolean).join('\n')
    : result.reason === 'DISABLED' ? tr(lang, 'bonus_off') : `${tr(lang, 'bonus_taken')}\n${tr(lang, 'bonus_next', { next })}`, html(lang === 'fa' ? [[btn(tr(lang, 'btn_question'), 'dq:show')]] : null));
}

// ---- friends & games ----
const FRIENDS_PAGE = 12;

export async function showFriends(user, offset = 0) {
  const lang = user.language;
  const list = await listFriends(user.id);
  const link = await startLink(await ensureFriendInviteCode(user.id));
  const rows = list.slice(offset, offset + FRIENDS_PAGE).map((f) => [
    btn(`💬 ${truncate(f.displayName, 20)}`, `frdm:${f.id}`), btn('⚡', `live:${f.id}`), btn('🗑', `frdel:${f.id}`),
  ]);
  const pages = [
    offset > 0 && btn(tr(lang, 'btn_prev_page'), `friends:${Math.max(0, offset - FRIENDS_PAGE)}`),
    list.length > offset + FRIENDS_PAGE && btn(tr(lang, 'btn_next_page'), `friends:${offset + FRIENDS_PAGE}`),
  ].filter(Boolean);
  rows.push(pages, [urlBtn(tr(lang, 'btn_friend_link'), shareUrl(link, tr(lang, 'share_friend_text')), 'primary')]);
  await sendText(user.tgId, tr(lang, list.length ? 'friends_body' : 'friends_empty', { count: list.length }), html(rows));
}

export async function showGamesHub(user) {
  await sendText(user.tgId, tr(user.language, 'games_body'), html(HUB_GAMES.map((g) => [btn(g[user.language] ?? g.fa, `gh:pick:${g.key}`)])));
}

export async function createGameLink(user, kind) {
  if (!HUB_GAMES.some((g) => g.key === kind)) return;
  const lang = user.language;
  const invite = await createGameInvite(user.id, kind);
  const link = await startLink(invite.token);
  await sendText(user.tgId, tr(lang, 'game_link_ready', { link, until: liveTime(lang, invite.expiresAt) }), { ...html([
    [urlBtn(tr(lang, 'btn_share_link'), shareUrl(link, tr(lang, 'share_game_text')), 'primary')],
    [copyBtn(tr(lang, 'btn_copy_link'), link)],
  ]), link_preview_options: { is_disabled: true } });
}

// ---- question of the day ----
export async function showDailyQuestion(user, prefix = '') {
  const lang = user.language;
  const { question, count, mine, reward } = await getTodaySummary(user);
  const body = tr(lang, mine ? 'dq_body_done' : 'dq_body', {
    question: escapeHtml(question.text), count: count > 0 ? `${tr(lang, 'dq_count', { count })}\n` : '', reward, answer: escapeHtml(truncate(mine?.body, 300)), next: liveTime(lang, nextTehranMidnight()),
  });
  await sendText(user.tgId, prefix ? `${prefix}\n\n${body}` : body, html([
    [mine ? btn(tr(lang, 'btn_dq_others'), 'dq:list:0') : btn(tr(lang, 'btn_dq_answer'), 'dq:answer', { style: 'primary' })],
  ]));
}

export async function askDailyAnswer(user) {
  const { question, mine } = await getTodaySummary(user);
  if (mine) return await showDailyQuestion(user);
  await askFor(user, { step: 'dq_answer', day: question.day }, tr(user.language, 'dq_ask'));
}

export async function showAnswers(user, offset = 0) {
  const lang = user.language;
  const { question, mine } = await getTodaySummary(user);
  if (!mine) return await showDailyQuestion(user);
  const PAGE = 5;
  const rows = await listAnswers(user, { offset, limit: PAGE + 1 });
  if (!rows.length) return await sendText(user.tgId, tr(lang, 'dq_first'));
  const items = rows.slice(0, PAGE);
  const text = items.map((a) => `👤 <b>${escapeHtml(a.displayName)}</b>\n<blockquote><tg-spoiler>${escapeHtml(a.body)}</tg-spoiler></blockquote>`).join('\n');
  const buttons = items.map((a) => [
    ...(a.listed ? [btn(`👤 ${truncate(a.displayName, 18)}`, `br:view:${a.userId}`)] : []),
    btn(tr(lang, 'btn_report'), `dq:report:${a.id}`),
  ]);
  if (rows.length > PAGE) buttons.push([btn(tr(lang, 'btn_dq_more'), `dq:list:${offset + PAGE}`)]);
  await sendText(user.tgId, `💭 <b>${escapeHtml(question.text)}</b>\n${tr(lang, 'dq_tap')}\n\n${text}`, html(buttons));
}
