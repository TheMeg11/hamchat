// Actions available while two members are chatting: games, report, gift menu.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { chats, users } from '../schema.js';
import { endChat } from './chat.js';
import { tr } from './i18n.js';
import { btn, inline } from './keyboards.js';
import { formatPartnerCard, getActiveChat, getQueueEntry, partnerIdOf } from './matching.js';
import { sendText } from './outbox.js';
import { startRandomChat } from './randomChat.js';
import { REPORT_REASONS } from './reportFlow.js';
import { showHomeMenu } from './screens.js';

// The chat, only when this member takes part in it.
export async function ownChat(user, chatId) {
  const chat = await db.select().from(chats).where(eq(chats.id, Number(chatId))).get();
  return chat && (chat.userAId === user.id || chat.userBId === user.id) ? chat : null;
}

export async function goToNext(user) {
  const [chat, search] = await Promise.all([getActiveChat(user.id), getQueueEntry(user.id)]);
  if (chat) await endChat(chat.id, user.id, 'next');
  // "Next" keeps looking for whoever the last search was about.
  await startRandomChat(user, { filter: search?.genderFilter, browse: false });
}

export async function handleChatAction(user, action) {
  const lang = user.language;
  const t = (key) => tr(lang, key);
  const chat = await getActiveChat(user.id);
  if (action === 'chat_next') return await goToNext(user);
  if (!chat) return await showHomeMenu(user);
  if (action === 'chat_end') return await endChat(chat.id, user.id, 'user_ended');
  if (action === 'chat_card') {
    const partner = await db.select().from(users).where(eq(users.id, partnerIdOf(chat, user.id))).get();
    if (!partner) return null;
    return await sendText(user.tgId, await formatPartnerCard(lang, partner, { title: t('btn_chat_partner') }), { parse_mode: 'HTML' });
  }
  const game = (kind) => btn(t(`game_${kind}`), `cgame:${kind}:${chat.id}`);
  if (action === 'chat_fun') {
    return await sendText(user.tgId, t('pick_game'), { reply_markup: inline([
      [game('ttt'), game('compat')], [game('icebreaker'), game('truthdare')], [game('coop')],
    ]) });
  }
  if (action === 'chat_report_menu') {
    const rows = REPORT_REASONS.map((r) => [btn(r[lang] ?? r.fa, `rp:r:${chat.id}:${r.key}`)]);
    rows.unshift([btn(t('btn_block'), `chat_block:${chat.id}`)]);
    return await sendText(user.tgId, t('report_pick'), { reply_markup: inline(rows) });
  }
  return await sendText(user.tgId, t('chat_more_title'), { reply_markup: inline([
    [btn(t('btn_gift'), `gift:menu:${chat.id}`), btn(t('btn_add_friend'), `chat_addfriend:${chat.id}`)],
    [game('icebreaker'), btn(t('btn_coins'), 'wallet')],
  ]) });
}
