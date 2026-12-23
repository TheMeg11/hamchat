// «چت رندوم»: one tap looks for somebody online and, at the same time, shows
// profiles that can be liked or messaged without being online.
import { db } from 'sdk';
import { and, eq } from 'sdk/db';
import { queueEntries, users } from '../schema.js';
import { getAdminRole } from './adminCore.js';
import { getSetting } from './config.js';
import { getMessageCost } from './economy.js';
import {
  clearLiveInvites, countNewLikes, freeProfileMessagesLeft, getVisibleProfile, hasLiveInvite, haveTalked, likeProfile,
  markViewed, mayNotifyLike, nextLiker, nextProfile, saveLiveInvite, takeNextProfile, takeOnlineAlerts,
} from './discover.js';
import { areFriends, toggleProfileLike } from './friends.js';
import { reasonMessage, tr } from './i18n.js';
import { btn, chatReplyKeyboard, homeReplyKeyboard, inline, matchCardKeyboard, searchReplyKeyboard } from './keyboards.js';
import {
  createChatAtomic, dequeueSearch, enqueueSearch, formatPartnerCard, getActiveChat, getQueueEntry, isBlockedPair, matchNow,
  searchPreference,
} from './matching.js';
import { restriction } from './abuse.js';
import { deleteMsgSafe, editKeyboard, sendText } from './outbox.js';
import { sendProfile } from './profile.js';
import { REPORT_REASONS } from './reportFlow.js';
import { escapeHtml } from './text.js';
import { setState } from './users.js';

const FILTERS = ['everyone', 'female', 'male'];

export async function tellInChat(user, chat) {
  await sendText(user.tgId, tr(user.language, 'in_chat_already'), {
    reply_markup: chatReplyKeyboard(user.language, { isFriendRoom: chat.kind === 'friend' }),
  });
}

// One choice for both: who is searched for and whose profiles are shown.
// A chat that is already running stays as it is; only the next search changes.
export async function saveFilter(user, filter) {
  if (!FILTERS.includes(filter) || (user.filterChosen && user.browseFilter === filter)) return;
  Object.assign(user, { browseFilter: filter, filterChosen: true });
  await db.update(users).set({ browseFilter: filter, filterChosen: true }).where(eq(users.id, user.id)).run();
}

// The filter named on the button, or null when the panel switched filters off.
const shownFilter = async (user) => ((await getSetting('app'))?.enableGenderFilter === false ? null : (await searchPreference(user)).filter);

// The one line shown while searching. The stop button is on the keyboard, not
// in the message, and nothing in the message changes until it is removed.
async function sendSearchStatus(user) {
  const entry = await getQueueEntry(user.id);
  if (entry?.status !== 'waiting') return;
  const sent = await sendText(user.tgId, tr(user.language, 'search_status'), { reply_markup: searchReplyKeyboard(user.language) });
  const [kept] = await db.update(queueEntries).set({ statusMsgId: sent?.message?.message_id ?? null })
    .where(and(eq(queueEntries.id, entry.id), eq(queueEntries.searchToken, entry.searchToken), eq(queueEntries.status, 'waiting'))).returning();
  // The search ended while the line was being sent.
  if (kept) await deleteMsgSafe(user.tgId, entry.statusMsgId);
  else await deleteMsgSafe(user.tgId, sent?.message?.message_id);
}

const homeKeyboard = async (user) => homeReplyKeyboard(user.language, { isAdmin: Boolean(await getAdminRole(user.tgId)) });

// Used by the minute task as well: a member whose match fell through is
// searching again and sees the line again.
export const matchHooks = {
  async onRequeue(userId) {
    const user = await db.select().from(users).where(eq(users.id, Number(userId))).get();
    if (user) await sendSearchStatus(user).catch((error) => console.warn('search status failed:', error?.message));
  },
  async onExpired(user, entry) {
    await deleteMsgSafe(user.tgId, entry.statusMsgId);
    const lang = user.language;
    const browse = Boolean(await nextProfile(user));
    await sendText(user.tgId, tr(lang, 'search_timeout'), { reply_markup: await homeKeyboard(user) }).catch(() => {});
    await sendText(user.tgId, tr(lang, browse ? 'search_timeout_browse' : 'search_timeout_next'), { reply_markup: inline([
      [btn(tr(lang, 'btn_notify_me'), 'alert:on')],
      [...(browse ? [btn(tr(lang, 'btn_browse'), 'br:start')] : []), btn(tr(lang, 'btn_search_again'), 'search')],
    ]) }).catch(() => {});
  },
};

export async function startRandomChat(user, { filter = null, browse = true } = {}) {
  const active = await getActiveChat(user.id);
  if (active) return await tellInChat(user, active);
  if (await restriction(user)) return void await sendText(user.tgId, reasonMessage(user.language, 'PAUSED'));
  await introduceBrowsing(user);
  if (filter) await saveFilter(user, filter);
  const result = await enqueueSearch(user);
  if (!result.ok) {
    await sendText(user.tgId, reasonMessage(user.language, result.reason));
    if (browse) await showNextProfile(user);
    return;
  }
  // Pressing the button again while searching must not add a second line.
  if (!result.alreadyQueued || !result.entry.statusMsgId) await sendSearchStatus(user);
  await matchNow(user.id, matchHooks).catch((error) => console.warn('match cycle failed:', error?.message));
  if (await getActiveChat(user.id)) return;
  if (!result.alreadyQueued) {
    for (const waiting of await takeOnlineAlerts(user)) {
      await sendText(waiting.tgId, tr(waiting.language, 'notify_fired'), {
        reply_markup: inline([[btn(tr(waiting.language, 'btn_search'), 'search', { style: 'success' })]]),
      }).catch(() => {});
    }
  }
  if (browse) await showNextProfile(user);
}

export async function stopRandomChat(user) {
  const entry = await getQueueEntry(user.id);
  const stopped = await dequeueSearch(user.id);
  if (stopped && entry?.statusMsgId) await deleteMsgSafe(user.tgId, entry.statusMsgId);
  return stopped;
}

// The stop button and /stop. Pressed too late or twice, it only says so.
export async function cancelSearch(user) {
  const active = await getActiveChat(user.id);
  const stopped = await stopRandomChat(user);
  if (!stopped && active) return await tellInChat(user, active);
  await sendText(user.tgId, tr(user.language, stopped ? 'search_stopped' : 'search_not_running'), { reply_markup: await homeKeyboard(user) });
}

// ---- browsing ----
// Members from before this feature are listed only after being told about it.
async function introduceBrowsing(user) {
  if (user.discoverStatus) return;
  user.discoverStatus = 'on';
  await db.update(users).set({ discoverStatus: 'on' }).where(eq(users.id, user.id)).run();
  await sendText(user.tgId, tr(user.language, 'browse_notice'), {
    reply_markup: inline([[btn(tr(user.language, 'set_visible', { state: tr(user.language, 'on') }), 'set:visible')]]),
  });
}

// `mode` is b (browsing), l (people who liked me) or v (a single profile).
function profileKeyboard(user, target, mode, filter) {
  const lang = user.language;
  const id = target.id;
  const rows = [
    [
      btn(tr(lang, 'btn_like'), `br:like:${id}:${mode}`),
      btn(tr(lang, 'btn_message'), `br:msg:${id}`),
      ...(mode === 'v' ? [] : [btn(tr(lang, 'btn_next_profile'), `br:next:${id}:${mode}`)]),
    ],
  ];
  const last = [btn(tr(lang, 'btn_report'), `br:rep:${id}:${mode}`)];
  if (mode === 'b' && filter) last.unshift(btn(tr(lang, 'btn_browse_filter', { filter: tr(lang, `filter_${filter}`) }), `br:filter:${id}`));
  return inline([...rows, last]);
}

export async function showProfileOf(user, target, mode = 'v') {
  await sendProfile(user, target, { reply_markup: profileKeyboard(user, target, mode, await shownFilter(user)) });
}

// Without another profile the bot stays silent. Returns whether one was shown.
export async function showNextProfile(user, mode = 'b') {
  const target = mode === 'l' ? await nextLiker(user) : await takeNextProfile(user);
  if (target) await showProfileOf(user, target, mode);
  return Boolean(target);
}

export async function startBrowsing(user) {
  await introduceBrowsing(user);
  await showNextProfile(user);
}

// everyone -> girls -> boys -> everyone
export async function cycleBrowseFilter(user, id, messageId) {
  const filter = FILTERS[(FILTERS.indexOf((await searchPreference(user)).filter) + 1) % FILTERS.length];
  await saveFilter(user, filter);
  // A running search follows the new choice.
  if ((await getQueueEntry(user.id))?.status === 'waiting') {
    await startRandomChat(user, { browse: false });
    if (await getActiveChat(user.id)) return;
  }
  // Nobody to show: only the button on the open card changes.
  if (!(await showNextProfile(user)) && id && messageId) {
    await editKeyboard(user.tgId, messageId, profileKeyboard(user, { id: Number(id) }, 'b', filter));
  }
}

export async function notifyLike(target) {
  if (target.botBlocked || !(await mayNotifyLike(target.id))) return;
  const count = await countNewLikes(target);
  await sendText(target.tgId, tr(target.language, 'like_received'), count > 0
    ? { reply_markup: inline([[btn(tr(target.language, 'btn_see_who'), 'likes:show')]]) } : {}).catch(() => {});
}

// Without a free place in a friends list, the like is mutual but nothing more.
function mutualText(me, other, friends) {
  return tr(me.language, friends ? 'mutual_like' : 'mutual_like_full', { name: escapeHtml(other.displayName) });
}

// The ❤️ button inside a running or finished chat.
export async function likeFromChat(user, targetId, chatId) {
  const { liked, mutual, friends } = await toggleProfileLike(user.id, targetId, chatId);
  const target = mutual ? await db.select().from(users).where(eq(users.id, Number(targetId))).get() : null;
  if (!target) return await sendText(user.tgId, tr(user.language, liked ? 'like_on' : 'like_off'));
  for (const [me, other] of [[user, target], [target, user]]) {
    await sendText(me.tgId, mutualText(me, other, friends), { parse_mode: 'HTML', effect: 'heart' }).catch(() => {});
  }
}

export async function likeFromCard(user, targetId, mode) {
  const target = await getVisibleProfile(user, targetId);
  if (!target) await sendText(user.tgId, tr(user.language, 'profile_gone'));
  else {
    const { created, mutual, friends } = await likeProfile(user, target);
    if (mutual && created) {
      for (const [me, other] of [[user, target], [target, user]]) {
        await sendText(me.tgId, mutualText(me, other, friends), {
          parse_mode: 'HTML', effect: 'heart',
          reply_markup: inline([
            [btn(tr(me.language, 'btn_live_chat'), `live:${other.id}`, { style: 'success' }), btn(tr(me.language, 'btn_message'), `frdm:${other.id}`)],
            ...(me === user && (mode === 'l' ? await nextLiker(user) : await nextProfile(user))
              ? [[btn(tr(me.language, 'btn_keep_browsing'), mode === 'l' ? 'likes:show' : 'br:start')]] : []),
          ]),
        }).catch(() => {});
      }
      return;
    }
    if (created) await notifyLike(target);
  }
  if (mode !== 'v') await showNextProfile(user, mode);
  else if (target) await sendText(user.tgId, tr(user.language, 'liked_toast'));
}

export async function skipFromCard(user, targetId, mode) {
  if (await getVisibleProfile(user, targetId)) await markViewed(user.id, targetId, 'skip');
  await showNextProfile(user, mode);
}

export async function askProfileMessage(user, targetId) {
  const target = await getVisibleProfile(user, targetId);
  if (!target) return await sendText(user.tgId, tr(user.language, 'profile_gone'));
  const [left, cost] = await Promise.all([freeProfileMessagesLeft(user.id), getMessageCost('profile')]);
  await setState(user.id, { step: 'prof_msg', targetUserId: target.id });
  await sendText(user.tgId, tr(user.language, 'ask_profile_message', {
    name: escapeHtml(target.displayName),
    quota: left > 0 ? tr(user.language, 'quota_free', { left }) : tr(user.language, 'quota_paid', { cost }),
  }), { parse_mode: 'HTML', reply_markup: inline([[btn(tr(user.language, 'btn_cancel_plain'), 'cancel')]]) });
}

export async function askProfileReport(user, targetId, mode) {
  const lang = user.language;
  const rows = REPORT_REASONS.filter((r) => r.key !== 'contact').map((r) => [btn(r[lang] ?? r.fa, `br:r:${Number(targetId)}:${r.key}:${mode}`)]);
  rows.push([btn(tr(lang, 'btn_block'), `br:block:${Number(targetId)}:${mode}`), btn(tr(lang, 'btn_cancel_plain'), 'rp:cancel')]);
  await sendText(user.tgId, tr(lang, 'report_why'), { reply_markup: inline(rows) });
}

// ---- live chat between two members who know each other ----
async function openLiveChat(a, b) {
  await Promise.all([stopRandomChat(a), stopRandomChat(b)]);
  const created = await createChatAtomic(a.id, b.id, { kind: 'friend', meta: { live: true } });
  if (!created.ok) return created;
  await clearLiveInvites(a.id, b.id);
  for (const [me, other] of [[a, b], [b, a]]) {
    // A half-written step must not swallow the first chat message.
    if (me.state?.step && !String(me.state.step).startsWith('adm_')) await setState(me.id, null);
    const title = tr(me.language, 'live_opened', { name: escapeHtml(other.displayName) });
    await sendText(me.tgId, await formatPartnerCard(me.language, other, { title }), {
      parse_mode: 'HTML', reply_markup: matchCardKeyboard(me.language, created.chat.id, { isFriendRoom: true }),
    });
    await sendText(me.tgId, tr(me.language, 'live_free'), { reply_markup: chatReplyKeyboard(me.language, { isFriendRoom: true }) });
  }
  return created;
}

async function livePartner(user, targetId) {
  const target = await db.select().from(users).where(eq(users.id, Number(targetId))).get();
  if (!target || target.id === user.id || target.status !== 'active' || target.botBlocked) return { reason: 'RECIPIENT_UNAVAILABLE' };
  if (await isBlockedPair(user.id, target.id)) return { reason: 'BLOCKED' };
  if (await getActiveChat(user.id) || await getActiveChat(target.id)) return { reason: 'ALREADY_IN_CHAT' };
  return { target };
}

export async function inviteLiveChat(user, targetId) {
  const { target, reason } = await livePartner(user, targetId);
  if (!target) return await sendText(user.tgId, reasonMessage(user.language, reason));
  // Only friends, or members who exchanged messages, may ring each other.
  if (!(await areFriends(user.id, target.id)) && !(await haveTalked(user.id, target.id))) return await sendText(user.tgId, reasonMessage(user.language, 'RECIPIENT_UNAVAILABLE'));
  if (await hasLiveInvite(target.id, user.id)) return await acceptLiveChat(user, target.id);
  if (!(await hasLiveInvite(user.id, target.id))) {
    await saveLiveInvite(user.id, target.id);
    await sendText(target.tgId, tr(target.language, 'chat_invite_received', { name: user.displayName }), {
      reply_markup: inline([[btn(tr(target.language, 'btn_accept_chat'), `live_ok:${user.id}`)]]),
    });
  }
  await sendText(user.tgId, tr(user.language, 'chat_invite_sent', { name: target.displayName }));
}

export async function acceptLiveChat(user, inviterId) {
  if (!(await hasLiveInvite(Number(inviterId), user.id))) return await sendText(user.tgId, reasonMessage(user.language, 'INVITE_EXPIRED'));
  const { target, reason } = await livePartner(user, inviterId);
  const result = target ? await openLiveChat(target, user) : { ok: false, reason };
  if (!result.ok) await sendText(user.tgId, reasonMessage(user.language, result.reason));
}

