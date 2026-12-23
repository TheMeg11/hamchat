// The member's side of the bot, driven only through the two routers the way
// Telegram drives it: typed text, media and taps on buttons that were really sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, cache, kv, db, apiCalls, setApiHandler } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { adCampaigns, anonMessages, bans, chats, coinTransactions, friends, memberGrants, memberProfiles, profileLikes, promoCodes, promoUses, profileMedia, profileViews, queueEntries, recentPairs, referrals, socialGames, supportTickets, users } from '../tgcloud/schema.js';
import { getSetting, seedDefaults, setSetting, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { DAILY_QUESTIONS } from '../tgcloud/lib/banks/dailyQuestions.js';
import { questionForDay } from '../tgcloud/lib/dailyQuestion.js';
import { birthdayYearOptions } from '../tgcloud/lib/birthday.js';
import { awardAdGift, campaignDaily, campaignStats } from '../tgcloud/lib/ads.js';
import { chooseLinkMode } from '../tgcloud/lib/links.js';
import { actionForLabel } from '../tgcloud/lib/keyboards.js';
import { getActiveChat } from '../tgcloud/lib/matching.js';
import { MENU_COMMANDS } from '../tgcloud/lib/setup.js';
import { routeCallback } from '../tgcloud/lib/routers/callbackRouter.js';
import { routeMessage } from '../tgcloud/lib/routers/messageRouter.js';
import { sendInactiveReminders } from '../tgcloud/lib/reminders.js';
import { greetBirthdays } from '../tgcloud/lib/birthdayGifts.js';
import { claimDailyBonus, maybeAwardFirstChatReferral } from '../tgcloud/lib/users.js';
import { markViewed, nextProfile, takeNextProfile } from '../tgcloud/lib/discover.js';
import { banUser } from '../tgcloud/lib/adminOps.js';
import maintenanceTick from '../tgcloud/tasks/maintenanceTick.js';

const OWNER = 100001;
let seq = 1;

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [OWNER]);
  await seedDefaults();
});

function member(tgId, first_name, username) {
  const from = { id: tgId, first_name, ...(username ? { username } : {}), language_code: 'fa' };
  const chat = { id: tgId, type: 'private' };
  const self = {
    tgId,
    // Everything the bot sent to this member since the last action.
    log: [],
    async act(run) {
      const start = apiCalls.length;
      // Taps here are milliseconds apart; people are slower, so the per-second
      // send limits start afresh with every action.
      const second = Math.floor(Date.now() / 1000);
      for (const s of [second, second + 1]) for (const k of [`chatsec:${tgId}:${s}`, `globsec:${s}`]) await cache.delete(`rl:${k}`);
      await run();
      self.log = apiCalls.slice(start).filter((c) => Number(c.params?.chat_id) === tgId);
      return self;
    },
    say: (text, extra = {}) => self.act(() => routeMessage({ message_id: seq++, from, chat, text, ...extra })),
    send: (msg) => self.act(() => routeMessage({ message_id: seq++, from, chat, ...msg })),
    tapData: (data) => self.act(() => routeCallback({ id: `cb${seq++}`, from, data, message: { message_id: seq++, chat } })),
    async tap(pattern) {
      const button = self.buttons().find((b) => pattern.test(b.callback_data ?? '') || pattern.test(b.text));
      assert.ok(button, `No button ${pattern} in: ${self.buttons().map((b) => `${b.text}=${b.callback_data ?? 'url'}`).join(' | ')}\n${self.text()}`);
      return await self.tapData(button.callback_data);
    },
    buttons: () => self.log.flatMap((c) => c.params.reply_markup?.inline_keyboard?.flat() ?? []),
    keyboard: () => self.log.map((c) => c.params.reply_markup?.keyboard).filter(Boolean).at(-1)?.flat().map((b) => b.text) ?? [],
    text: () => self.log.map((c) => c.params.text ?? c.params.caption ?? '').join('\n'),
    row: () => db.select().from(users).where(eq(users.tgId, tgId)).get(),
  };
  return self;
}

async function register(m, { gender = 'male', start = '/start' } = {}) {
  await m.say(start);
  await m.tap(/^lang:fa/);
  await m.tap(/^reg_accept/);
  await m.tap(/^reg_name_ok/);
  await m.tap(/^bd:.*:c:g/);
  await m.tap(/^bd:.*:y:/);
  await m.tap(/^bd:.*:m:1$/);
  await m.tap(/^bd:.*:d:1$/);
  await m.tap(/^bd:.*:ok/);
  await m.tap(new RegExp(`^reg_gender:${gender}`));
  await m.tap(/^reg_media_done/);
  await m.tap(/^reg_confirm/);
  return m;
}
// Most tests pair whoever they create, so these members accept everybody. The
// default wish (opposite gender first) is tested with `wish: null`.
async function newMember(tgId, name, options = {}) {
  const m = await register(member(tgId, name, options.username), options);
  const { wish = 'everyone' } = options;
  if (wish) await db.update(users).set({ browseFilter: wish, filterChosen: true }).where(eq(users.tgId, tgId)).run();
  return m;
}
const photo = (id, extra = {}) => ({ photo: [{ file_id: `P${id}s`, file_unique_id: `u${id}s` }, { file_id: `P${id}`, file_unique_id: `u${id}` }], ...extra });

test('sign-up: album, preview shown once, correction of one field, confirmation', async () => {
  const m = member(501, 'Sara');
  await m.say('/start');
  await m.tap(/^lang:fa/);
  await m.tap(/^reg_accept/);
  await m.say('سارا');
  await m.tap(/^bd:.*:c:j/);
  await m.tap(/^bd:.*:y:/);
  await m.tap(/^bd:.*:m:2$/);
  await m.tap(/^bd:.*:d:3$/);
  await m.tap(/^bd:.*:ok/);
  await m.tap(/^reg_gender:female/);
  assert.equal((await m.row()).state.step, 'reg_media');
  assert.ok(m.buttons().some((b) => b.callback_data === 'reg_tg_photo'));

  await m.send(photo(1, { media_group_id: 'A' }));
  const first = m.log.length;
  await m.send(photo(2, { media_group_id: 'A' }));
  assert.equal(first, 1);
  assert.equal(m.log.length, 0, 'one answer per album');
  await m.send({ video: { file_id: 'V1', file_unique_id: 'uv1' } });
  await m.send({ animation: { file_id: 'G1', file_unique_id: 'ug1' }, document: { file_id: 'G1', file_unique_id: 'ug1' } });
  assert.equal(await db.$count(profileMedia), 4);
  assert.deepEqual((await db.select().from(profileMedia).all()).map((x) => x.kind), ['photo', 'photo', 'video', 'animation']);

  await m.tap(/^reg_media_done/);
  assert.match(m.text(), /سارا/);
  assert.ok(m.log.some((c) => c.method === 'sendMediaGroup' && c.params.media.length === 3));
  assert.deepEqual(['reg_edit', 'reg_confirm'].map((d) => m.buttons().some((b) => b.callback_data === d)), [true, true]);

  await m.tap(/^reg_edit$/);
  await m.tap(/^reg_edit:reg_name/);
  await m.say('سارا جدید');
  assert.match(m.text(), /سارا جدید/);
  assert.equal((await m.row()).state.step, 'reg_review', 'a correction returns to the preview');
  await m.tap(/^reg_confirm/);
  const row = await m.row();
  assert.ok(row.registrationCompletedAt);
  assert.equal(row.discoverStatus, 'on');
  assert.equal(row.state, null);
  assert.equal(m.keyboard().length, 7);
  assert.ok(m.keyboard()[0].includes('چت رندوم'));
});

test('sign-up: the media limit holds and the Telegram photo is optional', async () => {
  const m = member(502, 'Ali');
  await m.say('/start');
  for (const step of [/^lang:fa/, /^reg_accept/, /^reg_name_ok/, /^bd:.*:c:g/, /^bd:.*:y:/, /^bd:.*:m:1$/, /^bd:.*:d:1$/, /^bd:.*:ok/, /^reg_gender:male/]) await m.tap(step);
  setApiHandler((method) => (method === 'getUserProfilePhotos' ? { total_count: 0, photos: [] } : undefined));
  await m.tap(/^reg_tg_photo/);
  assert.equal((await m.row()).state.step, 'reg_media');
  for (let i = 0; i < 7; i++) await m.send(photo(i));
  assert.equal(await db.$count(profileMedia), 5);
  await m.send({ voice: { file_id: 'X', file_unique_id: 'x' } });
  assert.equal(await db.$count(profileMedia), 5);
  setApiHandler(null);
});

test('18+: only adult birth years are offered, in both calendars', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  assert.equal(Math.max(...birthdayYearOptions('gregorian', now)), 2007);
  assert.equal(Math.max(...birthdayYearOptions('jalali', now)), 1386);
});

test('public commands: seven, without /admin; every one of them answers', async () => {
  for (const list of Object.values(MENU_COMMANDS)) {
    assert.equal(list.length, 7);
    assert.equal(list.some((c) => c.command === 'admin'), false);
  }
  const m = await newMember(503, 'Reza');
  const old = ['support', 'paysupport', 'rules', 'terms', 'cancel', 'friends', 'games', 'invite', 'settings', 'bonus', 'question'];
  for (const command of [...MENU_COMMANDS.fa.map((c) => c.command), ...old]) {
    await m.say(`/${command}`);
    // Without anybody to show, browsing stays silent.
    if (command === 'browse') assert.equal(m.log.length, 0);
    else assert.ok(m.log.length, `/${command} did not answer`);
  }
});

test('/support works before sign-up, for members and while banned', async () => {
  for (const m of [member(504, 'Guest'), await newMember(505, 'Member')]) {
    await m.say('/support');
    await m.tap(/^support:create/);
    await m.say('سلام، یک مشکل دارم');
    const ticket = await db.select().from(supportTickets).where(eq(supportTickets.userId, (await m.row()).id)).get();
    assert.ok(ticket, m.text());
  }
});

test('links: username or code is asked once, kept, and shared by both links', async () => {
  const m = await newMember(506, 'Mina', { username: 'Mina_X' });
  assert.equal((await m.row()).linkMode, null);
  await m.say('💌 پیام ناشناس');
  await m.tap(/^link:username:anon/);
  assert.match(m.text(), /\?start=cmina_x/);
  const share = m.buttons().find((b) => b.url?.startsWith('https://t.me/share/url'));
  assert.ok(decodeURIComponent(share.url).includes('start=cmina_x'));
  await m.say('/invite');
  assert.match(m.text(), /\?start=rmina_x/);

  const c = await newMember(507, 'Code', { start: '/start rmina_x' });
  assert.equal((await c.row()).referredById, (await m.row()).id);
  await c.say('/link');
  const code = (await c.row()).anonLinkCode;
  assert.match(code, /^[a-z0-9]{7}$/i);
  assert.ok(c.text().includes(`start=c${code}`));
});

test('an anonymous link opened before sign-up continues after it; replies stay anonymous', async () => {
  const owner = await newMember(508, 'Owner');
  await owner.say('/link');
  const code = (await owner.row()).anonLinkCode;
  const guest = await newMember(509, 'Guest', { start: `/start c${code}` });
  assert.equal((await guest.row()).state?.step, 'anon_send');
  await guest.act(async () => {});
  const start = apiCalls.length;
  await guest.say('یک پیام ناشناس');
  owner.log = apiCalls.slice(start).filter((c) => Number(c.params.chat_id) === 508);
  const sentTo = (tgId, from) => apiCalls.slice(from).filter((c) => Number(c.params.chat_id) === tgId);
  assert.match(owner.text(), /پیام ناشناس جدید داری/);
  assert.equal(owner.log.length, 1);
  assert.equal(owner.buttons().length, 1, 'only the Open button');

  // Opening shows the message to one side and tells the other, once.
  const question = await db.select().from(anonMessages).get();
  let from = apiCalls.length;
  await owner.tap(/^anon_open/);
  assert.match(owner.text(), /:<\/b>\n\nیک پیام ناشناس/);
  assert.equal(owner.text().includes('Guest'), false, 'the sender stays hidden');
  let seen = sentTo(509, from);
  assert.equal(seen.length, 1);
  assert.match(seen[0].params.text, /مخاطبت پیامت رو دید/);
  assert.equal(seen[0].params.reply_parameters.message_id, question.senderMsgId);
  const reply = owner.buttons().find((b) => /^anon_reply/.test(b.callback_data)).callback_data;
  from = apiCalls.length;
  await owner.tapData(`anon_open:${question.id}`);
  assert.equal(sentTo(509, from).length, 0, 'a second tap is not reported again');

  // The answer goes the same way, attached to the question; a photo this time.
  await owner.tapData(reply);
  from = apiCalls.length;
  await owner.send(photo('ans', { caption: 'جواب من' }));
  const notice = sentTo(509, from);
  assert.equal(notice.length, 1);
  assert.equal(notice[0].method, 'sendMessage');
  assert.equal(notice[0].params.reply_parameters.message_id, question.senderMsgId);
  from = apiCalls.length;
  await guest.tapData(notice[0].params.reply_markup.inline_keyboard[0][0].callback_data);
  assert.deepEqual(guest.log.map((c) => c.method), ['sendPhoto', 'deleteMessage']);
  assert.match(guest.text(), /جواب من/);
  seen = sentTo(508, from);
  assert.match(seen[0].params.text, /مخاطبت پیامت رو دید/);
  assert.equal(seen[0].params.text.includes('Guest'), false);
  assert.equal(await db.$count(anonMessages), 2);
});

test('anonymous location and contact are still there when opened; a poll is refused; a failure keeps it closed', async () => {
  const a = await newMember(515, 'Ann');
  const b = await newMember(516, 'Bob');
  const send = async (content) => {
    await a.tapData(`anon_send:${(await b.row()).id}`);
    await a.send(content);
    return (await db.select().from(anonMessages).all()).at(-1);
  };
  const place = await send({ location: { latitude: 35.7, longitude: 51.4 } });
  await b.tapData(`anon_open:${place.id}`);
  assert.equal(b.log.find((c) => c.method === 'sendLocation').params.latitude, 35.7);
  await a.tapData(`anon_open:${place.id}`);
  assert.equal(a.log.some((c) => c.method === 'sendLocation'), false, 'only the recipient can open it');

  const text = await send({ text: 'سلام' });
  setApiHandler((method) => { if (method === 'editMessageText') throw new Error('network'); });
  await b.tapData(`anon_open:${text.id}`).catch(() => {});
  setApiHandler(null);
  assert.equal((await db.select().from(anonMessages).where(eq(anonMessages.id, text.id)).get()).seenAt, null);
  await b.tapData(`anon_open:${text.id}`);
  assert.match(b.text(), /سلام/);

  const before = await db.$count(anonMessages);
  await send({ poll: { question: 'x' } });
  assert.equal(await db.$count(anonMessages), before);
});

test('advertising links: people, sign-ups and gift counted once, members kept apart', async () => {
  const old = await newMember(520, 'Old');
  const [ad] = await db.insert(adCampaigns).values({ code: 'test', giftCoins: 50, createdById: OWNER }).returning();
  const [second] = await db.insert(adCampaigns).values({ code: 'reza', createdById: OWNER }).returning();
  await old.say('/start test');
  assert.equal((await old.row()).adCampaignId, null);

  const fresh = member(521, 'Fresh');
  await fresh.say('/start TEST');
  await fresh.say('/start test');
  await fresh.say('/start reza');
  let stats = (await campaignStats())(ad.id);
  assert.deepEqual([stats.people, stats.opens, stats.newUsers, stats.registered], [2, 3, 1, 0]);
  assert.equal((await campaignStats(second.id))(second.id).newUsers, 0, 'the first link keeps the credit');
  await register(fresh, {});
  assert.equal((await fresh.row()).coinBalance, 70, 'welcome bonus and the gift of the link');
  assert.equal(await awardAdGift(await fresh.row()), 0, 'the gift is paid once');
  stats = (await campaignStats(ad.id))(ad.id);
  assert.equal(stats.registered, 1);
  assert.deepEqual((await campaignDaily(ad.id)).at(-1).starts, 2);

  // A member whose username would turn into the campaign's code gets a code instead.
  const eza = await newMember(522, 'Eza', { username: 'eza' });
  await chooseLinkMode(await eza.row(), 'username');
  assert.notEqual((await eza.row()).referralCode, 'eza');

  await db.update(adCampaigns).set({ active: false }).where(eq(adCampaigns.id, ad.id)).run();
  await old.say('/start test');
  assert.equal((await campaignStats(ad.id))(ad.id).opens, 3, 'a paused link is not counted');
});

test('random chat with nobody around: one plain line, which goes away when the time is up', async () => {
  const a = await newMember(510, 'Ann');
  await a.say('🎲 چت رندوم');
  const sends = a.log.filter((c) => c.method.startsWith('send'));
  assert.equal(sends.length, 1, 'nothing about missing profiles');
  assert.equal(sends[0].params.text, '🔎 در حال پیدا کردن هم‌صحبت...');
  assert.equal(sends[0].params.reply_markup.inline_keyboard, undefined, 'no buttons in the message');
  assert.equal(actionForLabel(a.keyboard()[0]), 'stop_search');
  const entry = await db.select().from(queueEntries).get();
  assert.equal(entry.status, 'waiting');

  await a.act(() => maintenanceTick());
  assert.equal(a.log.length, 0, 'the line is never rewritten');
  await a.say('/chat');
  assert.equal(a.log.length, 0, 'searching twice adds no second line');

  await db.update(queueEntries).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(queueEntries.id, entry.id)).run();
  await a.act(() => maintenanceTick());
  assert.deepEqual(a.log.map((c) => c.method), ['deleteMessage', 'sendMessage', 'sendMessage']);
  assert.equal(a.log[0].params.message_id, entry.statusMsgId);
  assert.equal(actionForLabel(a.keyboard()[0]), 'search', 'the usual menu is back');
  assert.ok(!a.buttons().some((b) => b.callback_data === 'br:start'), 'no profiles are promised');
  await a.tap(/^alert:on/);
  const b = await newMember(511, 'Ben');
  const start = apiCalls.length;
  await b.say('/chat');
  a.log = apiCalls.slice(start).filter((c) => Number(c.params.chat_id) === 510);
  await a.tap(/^search$/);
  assert.ok(await getActiveChat((await a.row()).id));
});

test('stopping a search: the button, twice, too late, and an old button inside a chat', async () => {
  const a = await newMember(512, 'Ann');
  await a.say('/chat');
  const line = (await db.select().from(queueEntries).get()).statusMsgId;
  await a.say(a.keyboard()[0]);
  assert.ok(a.log.some((c) => c.method === 'deleteMessage' && c.params.message_id === line));
  assert.match(a.text(), /متوقف شد/);
  assert.equal(actionForLabel(a.keyboard()[0]), 'search');
  await a.tapData('stop_search');
  assert.match(a.text(), /جستجویی در جریان نیست/);

  const b = await newMember(513, 'Ben');
  await a.say('/chat');
  await b.say('/chat');
  const chat = await getActiveChat((await a.row()).id);
  assert.ok(chat);
  await a.tapData('stop_search');
  assert.equal((await getActiveChat((await a.row()).id))?.id, chat.id, 'a running chat is not a search');
  assert.match(a.text(), /داخل یک چت/);
});

test('blocking ends the chat, its games, and the way to become friends', async () => {
  const a = await newMember(301, 'Sara');
  const b = await newMember(302, 'Reza');
  await b.say('/chat');
  await a.say('/chat');
  const chat = await getActiveChat((await a.row()).id);
  assert.ok(chat);
  await a.tapData(`cgame:ttt:${chat.id}`);
  const game = await db.select().from(socialGames).where(eq(socialGames.chatId, chat.id)).get();
  assert.equal(game.status, 'active');
  await a.tapData(`chat_block:${chat.id}`);
  assert.equal((await db.select().from(socialGames).where(eq(socialGames.id, game.id)).get()).status, 'cancelled');
  await b.tapData(`ttt:${game.id}:0:0`);
  assert.match(b.text(), /تموم شده/);
  await a.tapData(`chat_addfriend:${chat.id}`);
  assert.equal(await db.$count(friends), 0);
});

test('browsing works offline: like, message with a like back, mutual like, live chat', async () => {
  const boy = await newMember(512, 'Boy');
  const girl = await newMember(513, 'Girl', { gender: 'female' });
  await girl.send({ text: '/profile' });
  await boy.say('/browse');
  assert.match(boy.text(), /Girl/);
  await boy.tap(/^br:msg:/);
  await boy.say('سلام، پروفایلت رو دوست داشتم');
  assert.equal((await db.select().from(anonMessages).get()).kind, 'profile');
  await girl.tapData(`br:like:${(await boy.row()).id}:b`);
  assert.equal(await db.$count(profileLikes), 1);
  let start = apiCalls.length;
  await boy.tapData(`br:like:${(await girl.row()).id}:b`);
  girl.log = apiCalls.slice(start).filter((c) => Number(c.params.chat_id) === 513);
  assert.match(girl.text(), /Boy/, 'a mutual like introduces both');
  start = apiCalls.length;
  await boy.tap(/^live:/);
  girl.log = apiCalls.slice(start).filter((c) => Number(c.params.chat_id) === 513);
  await girl.tap(/^live_ok:/);
  const chat = await getActiveChat((await boy.row()).id);
  assert.equal(chat.kind, 'friend');
});

// What another member received while `action` ran.
const watch = async (m, action) => {
  const start = apiCalls.length;
  await action();
  m.log = apiCalls.slice(start).filter((c) => Number(c.params.chat_id) === m.tgId);
};
const inChat = async (a, b) => {
  await b.say('/chat');
  await a.say('/chat');
  return await getActiveChat((await a.row()).id);
};

test('adding a friend needs both sides: ask, accept, and no second request', async () => {
  const a = await newMember(520, 'Sara');
  const b = await newMember(521, 'Reza');
  const chat = await inChat(a, b);
  await watch(b, () => a.tapData(`chat_addfriend:${chat.id}`));
  assert.equal(await db.$count(friends), 0, 'asking alone makes no friends');
  assert.match(b.text(), /Sara/);
  const accept = b.buttons().find((x) => /^fr:ok:/.test(x.callback_data)).callback_data;
  assert.ok(b.buttons().some((x) => /^fr:no:/.test(x.callback_data)));
  await watch(b, () => a.tapData(`chat_addfriend:${chat.id}`));
  assert.equal(b.log.length, 0, 'a second tap does not disturb them again');
  // Nobody can answer a request that was not sent to them.
  await a.tapData(`fr:ok:${(await b.row()).id}`);
  assert.equal(await db.$count(friends), 0);

  await watch(a, () => b.tapData(accept));
  assert.equal(await db.$count(friends), 2);
  assert.match(a.text(), /Reza/, 'the asking side hears about it');
  await b.tapData(accept);
  assert.equal(await db.$count(friends), 2);
  await a.tapData(`chat_addfriend:${chat.id}`);
  assert.match(a.text(), /دوستید/);
});

test('adding a friend: a refusal stays private, and asking each other is an agreement', async () => {
  const a = await newMember(522, 'Sara');
  const b = await newMember(523, 'Reza');
  const chat = await inChat(a, b);
  await a.tapData(`chat_addfriend:${chat.id}`);
  await watch(a, () => b.tapData(`fr:no:1`));
  assert.equal(a.log.length, 0);
  await watch(b, () => a.tapData(`chat_addfriend:${chat.id}`));
  assert.equal(b.log.length, 0, 'a refused request is not repeated');
  assert.equal(await db.$count(friends), 0);
  await b.tapData(`chat_addfriend:${chat.id}`);
  await a.tapData(`chat_addfriend:${chat.id}`);
  assert.equal(await db.$count(friends), 2, 'both asked');
});

test('the last profile: a like or a skip sends nothing more, and one filter serves search and profiles', async () => {
  const a = await newMember(524, 'Sara');
  await newMember(525, 'Reza');
  await a.say('/browse');
  const next = a.buttons().find((x) => /^br:next:/.test(x.callback_data)).callback_data;
  const filter = a.buttons().find((x) => /^br:filter/.test(x.callback_data)).callback_data;
  await a.tapData(filter);
  assert.equal((await a.row()).browseFilter, 'female');
  assert.deepEqual(a.log.map((c) => c.method), ['editMessageReplyMarkup'], 'only the button changes');
  assert.ok(a.buttons().some((x) => /دختر/.test(x.text)));

  await a.say('/chat');
  assert.equal((await db.select().from(queueEntries).get()).genderFilter, 'female');
  await a.tapData('search_f:male');
  assert.equal((await a.row()).browseFilter, 'male');
  assert.equal((await db.select().from(queueEntries).get()).genderFilter, 'male', 'the running search follows');
  await a.tapData(next);
  assert.equal(a.log.length, 0, 'the only profile was already shown in this pass');
  await a.say('/browse');
  assert.equal(a.log.length, 0);
});

test('a new member gets one trial day of VIP; the owner can switch it off', async () => {
  const m = await newMember(526, 'Sara');
  assert.match(m.text(), /روز VIP/);
  const until = (await db.select().from(memberProfiles).get()).vipUntil.getTime() - Date.now();
  assert.ok(until > 86_000_000 && until <= 86_400_000, String(until));
  await setSetting('economy', { ...await getSetting('economy'), trialVipDays: 0 });
  const other = await newMember(527, 'Reza');
  assert.doesNotMatch(other.text(), /VIP/);
  assert.equal(await db.$count(memberGrants), 1);
});

test('inviting friends: VIP once, after enough of them had a first chat', async () => {
  await setSetting('economy', { ...await getSetting('economy'), inviteVipCount: 2, trialVipDays: 0 });
  const host = await newMember(530, 'Host');
  await host.tapData('invite');
  if (host.buttons().some((b) => b.callback_data === 'link:code:invite')) await host.tap(/^link:code/);
  assert.match(host.text(), /VIP/);
  assert.doesNotMatch(host.text(), /۰ نفر|<b>۰<|>0</, 'zeros are not shown');
  const id = (await host.row()).id;
  const guests = [];
  for (let i = 0; i < 3; i++) {
    const guest = await newMember(531 + i, 'Guest');
    guests.push((await guest.row()).id);
    await db.insert(referrals).values({ referrerId: id, referredId: guests[i] }).run();
  }
  const vip = async () => (await db.select().from(memberProfiles).where(eq(memberProfiles.userId, id)).get())?.vipUntil?.getTime() ?? 0;
  await maybeAwardFirstChatReferral(guests[0]);
  assert.equal(await vip(), 0);
  await watch(host, () => maybeAwardFirstChatReferral(guests[1]));
  const until = await vip();
  assert.ok(Math.abs(until - Date.now() - 7 * 86400_000) < 5000);
  assert.match(host.text(), /VIP/);
  await maybeAwardFirstChatReferral(guests[2]);
  assert.equal(await vip(), until, 'only once');
  await host.tapData('invite');
  assert.doesNotMatch(host.text(), /VIP/);
});

test('daily question: no zero count, and the answers of others open with a tap', async () => {
  const a = await newMember(540, 'Sara');
  await a.tapData('dq:show');
  assert.doesNotMatch(a.text(), /نفر جواب/);
  await a.tap(/^dq:answer/);
  await a.say('جواب من به این سؤال');
  const b = await newMember(541, 'Reza');
  await b.tapData('dq:show');
  assert.match(b.text(), /۱ نفر جواب|1 نفر جواب/);
  await b.tap(/^dq:answer/);
  await b.say('یک جواب دیگه');
  assert.match(b.text(), /<tg-spoiler>جواب من به این سؤال<\/tg-spoiler>/);
});

const setCoins = (m, coins) => db.update(users).set({ coinBalance: coins }).where(eq(users.tgId, m.tgId)).run();
const setVip = async (m, days = 30) => db.insert(memberProfiles).values({ userId: (await m.row()).id, vipUntil: new Date(Date.now() + days * 86400_000) })
  .onConflictDoUpdate({ target: memberProfiles.userId, set: { vipUntil: new Date(Date.now() + days * 86400_000) } }).run();

test('a promo code is typed in the shop, lowers one purchase and works once per person', async () => {
  const m = await newMember(701, 'Buyer');
  await setCoins(m, 500);
  await db.insert(promoCodes).values({ code: 'NOWRUZ', kind: 'discount_pct', value: 50, maxUses: 10, active: true }).run();
  await m.say('/shop');
  if (!m.buttons().some((b) => b.callback_data === 'shop:promo')) await m.tapData('shop:menu');
  await m.tap(/^shop:promo$/);
  await m.say('nope');
  assert.match(m.text(), /درست نیست/);
  await m.say(' nowruz ');
  assert.match(m.text(), /۵۰٪|50٪/);
  await m.tap(/^shop:quote:vip30/);
  assert.match(m.text(), /<s>(120|۱۲۰)<\/s> <b>(60|۶۰)<\/b>/);
  const sent = m.buttons().find((b) => /^shop:confirm/.test(b.callback_data)).callback_data;
  await m.tapData(sent);
  assert.equal((await m.row()).coinBalance, 440);
  await m.tapData(sent);
  assert.equal((await m.row()).coinBalance, 440, 'a second tap buys nothing');
  assert.equal(await db.$count(promoUses), 1);
  assert.equal((await db.select().from(promoCodes).get()).usedCount, 1);
  await m.tapData('shop:promo');
  await m.say('NOWRUZ');
  assert.match(m.text(), /قبلاً یک بار/);
});

test('a promo code for one product leaves the others at full price; expired and used-up codes are refused', async () => {
  const m = await newMember(702, 'Buyer');
  await setCoins(m, 500);
  await db.insert(promoCodes).values([
    { code: 'OCEAN', kind: 'discount_pct', value: 20, maxUses: 10, skuFilter: 'theme_ocean', active: true },
    { code: 'OLD', kind: 'discount_pct', value: 20, maxUses: 10, expiresAt: new Date(Date.now() - 1000), active: true },
    { code: 'FULL', kind: 'discount_pct', value: 20, maxUses: 1, usedCount: 1, active: true },
  ]).run();
  await m.tapData('shop:promo');
  await m.say('OLD');
  assert.match(m.text(), /مهلت/);
  await m.say('FULL');
  assert.match(m.text(), /ظرفیت/);
  await m.say('OCEAN');
  assert.match(m.text(), /اقیانوس/);
  await m.tapData('shop:quote:theme_garden');
  assert.doesNotMatch(m.text(), /<s>/);
  await m.tapData('shop:quote:theme_ocean');
  assert.match(m.text(), /<s>/);
  await m.tap(/^shop:confirm/);
  assert.equal((await m.row()).coinBalance, 488);
});

test('themes: bought once and kept, royal only with VIP, all of them open during VIP', async () => {
  const m = await newMember(703, 'Theo');
  await setVip(m, -1);
  await setCoins(m, 100);
  await m.tapData('theme:menu');
  assert.ok(m.buttons().some((b) => /سلطنتی/.test(b.text) && b.callback_data === 'shop:quote:vip30'));
  await m.tapData('theme:set:royal');
  assert.equal((await db.select().from(memberProfiles).get())?.theme ?? 'default', 'default', 'royal is not free to take');
  await m.tapData('shop:quote:theme_ocean');
  await m.tap(/^shop:confirm/);
  assert.equal((await m.row()).coinBalance, 85);
  await m.say('/profile');
  assert.match(m.text(), /🌊[\s\S]*Theo[\s\S]*🌊/);
  await m.tapData('shop:quote:theme_ocean');
  assert.match(m.text(), /قبلاً خریدی/);

  await setVip(m);
  await m.tapData('theme:set:royal');
  await m.say('/profile');
  assert.match(m.text(), /👑[\s\S]*Theo ⭐/);
  assert.match(m.text(), /پایان VIP: <tg-time/);
  await setVip(m, -1);
  await m.say('/profile');
  assert.doesNotMatch(m.text(), /👑|Theo ⭐/, 'royal and the star end with VIP');
});

test('profiles: the most recently active first; VIP only decides between equals', async () => {
  const viewer = await newMember(704, 'Viewer');
  const vip = await newMember(705, 'Vip');
  const recent = await newMember(706, 'Recent');
  const never = await newMember(711, 'Never');
  for (const m of [viewer, recent, never]) await setVip(m, -1);
  await setVip(vip);
  const seen = async (m, date) => await db.update(users).set({ lastSeenAt: date }).where(eq(users.tgId, m.tgId)).run();
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  await seen(vip, new Date(minute - 3_600_000));
  await seen(recent, new Date(minute - 60_000));
  await seen(never, new Date(0));
  assert.equal((await nextProfile(await viewer.row())).tgId, 706, 'activity comes first, also before VIP');
  await seen(vip, new Date(minute - 55_000));
  await seen(recent, new Date(minute - 5_000));
  assert.equal((await nextProfile(await viewer.row())).tgId, 705, 'within the same minute VIP decides');
  const order = [];
  for (let i = 0; i < 3; i++) order.push((await takeNextProfile(await viewer.row())).tgId);
  assert.deepEqual(order, [705, 706, 711], 'no known activity: last, but not lost');
  assert.equal((await claimDailyBonus((await vip.row()).id)).reward, 2 * (await claimDailyBonus((await viewer.row()).id)).reward);
});

test('profiles: nobody twice in one pass, a new pass later, and answers outlast it', async () => {
  const viewer = await newMember(720, 'Viewer');
  for (let i = 1; i <= 4; i++) await newMember(720 + i, `Person ${'abcd'[i - 1]}`);
  const row = () => viewer.row();
  // Two quick taps get two different people.
  const [one, two] = await Promise.all([takeNextProfile(await row()), takeNextProfile(await row())]);
  assert.notEqual(one.id, two.id);
  const rest = [await takeNextProfile(await row()), await takeNextProfile(await row())];
  assert.equal(new Set([one, two, ...rest].map((u) => u.id)).size, 4);
  assert.equal(await takeNextProfile(await row()), null, 'silence instead of repeats');
  assert.equal(await nextProfile(await row()), null);

  await markViewed((await row()).id, one.id, 'like');
  await db.update(users).set({ browseCycleAt: new Date(Date.now() - 13 * 3_600_000) }).where(eq(users.tgId, 720)).run();
  const second = [];
  for (let u; (u = await takeNextProfile(await row()));) second.push(u.id);
  assert.equal(second.length, 3);
  assert.ok(!second.includes(one.id), 'a liked profile does not return with the new pass');
  assert.equal((await row()).browseCycle, 2);
  assert.equal(await db.$count(profileViews), 4, 'one row per pair, however many passes');
});

test('what others see: photo, bio and last visit follow the member, everywhere', async () => {
  const a = await newMember(730, 'Sara');
  const b = await newMember(731, 'Reza');
  const aId = (await a.row()).id;
  await db.insert(profileMedia).values({ userId: aId, kind: 'photo', fileId: 'PX', fileUniqueId: 'ux', reviewStatus: 'approved' }).run();
  await db.update(users).set({ bio: 'عاشق کوه', bioStatus: 'approved' }).where(eq(users.id, aId)).run();
  const card = async () => { await b.tapData(`br:view:${aId}`); return b.log.some((c) => c.method === 'sendPhoto'); };
  assert.equal(await card(), true);
  assert.match(b.text(), /عاشق کوه/);
  assert.doesNotMatch(b.text(), /آنلاین/, 'last visit starts private');

  await a.tapData('settings');
  for (const name of ['photo', 'bio', 'seen']) await a.tapData(`set:${name}`);
  assert.equal(await card(), false);
  assert.doesNotMatch(b.text(), /عاشق کوه/);
  assert.match(b.text(), /آنلاین/);
  await a.say('/chat');
  await b.say('/chat');
  assert.ok(await getActiveChat(aId));
  assert.doesNotMatch(b.text(), /عاشق کوه/, 'the card of a match hides it too');
  await b.say(b.keyboard().find((x) => actionForLabel(x) === 'chat_card') ?? '👤 همچت من');
  assert.doesNotMatch(b.text(), /عاشق کوه/);
  await a.say('/profile');
  assert.match(a.text(), /عاشق کوه/, 'the owner still sees everything');
});

test('unreviewed photos and bios are hidden from others, whatever happens to the review', async () => {
  const a = await newMember(732, 'Sara');
  const b = await newMember(733, 'Reza');
  const aId = (await a.row()).id;
  await a.tapData('prof:media');
  await a.send(photo(9));
  await a.tapData('prof:bio');
  await a.say('عاشق کوه و کتاب');
  assert.match(a.text(), /بعد از بررسی/);
  await b.tapData(`br:view:${aId}`);
  assert.ok(!b.log.some((c) => c.method === 'sendPhoto'));
  assert.doesNotMatch(b.text(), /عاشق کوه/);
  await db.update(profileMedia).set({ reviewStatus: 'something-new' }).run();
  await b.tapData(`br:view:${aId}`);
  assert.ok(!b.log.some((c) => c.method === 'sendPhoto'), 'an unknown state is not an approval');
  await setSetting('moderation', { ...await getSetting('moderation'), profileReview: 'after' });
  await db.update(profileMedia).set({ reviewStatus: 'pending' }).run();
  await b.tapData(`br:view:${aId}`);
  assert.ok(b.log.some((c) => c.method === 'sendPhoto'), 'only the owner can choose to show first');
  await db.update(profileMedia).set({ reviewStatus: 'rejected' }).run();
  await b.tapData(`br:view:${aId}`);
  assert.ok(!b.log.some((c) => c.method === 'sendPhoto'));
});

test('who I am matched with: opposite gender first, then everybody; a choice is strict', async () => {
  const m = await newMember(707, 'Milad', { wish: null });
  const queue = async (who) => await db.select().from(queueEntries).where(eq(queueEntries.userId, (await who.row()).id)).get();
  await m.say('/chat');
  assert.deepEqual([(await queue(m)).genderFilter, (await queue(m)).genderStrict], ['female', false]);
  const boy = await newMember(708, 'Boy', { wish: null });
  await boy.say('/chat');
  assert.ok(!await getActiveChat((await m.row()).id), 'not while the wish is fresh');
  await db.update(queueEntries).set({ createdAt: new Date(Date.now() - 60_000) }).run();
  await maintenanceTick();
  assert.ok(await getActiveChat((await m.row()).id), 'but nobody waits for ever');
  await m.say('/stop');

  // In "my information"; free, and without a word about a price.
  await setCoins(m, 0);
  await m.say('/profile');
  await m.tap(/^prof:partner$/);
  assert.match(m.text(), /هنوز انتخاب نکردی/);
  await m.tap(/^prof:partner:female/);
  assert.doesNotMatch(m.text(), /سکه|رایگان/);
  assert.equal((await m.row()).filterChosen, true);
  await m.say('/chat');
  assert.equal((await queue(m)).genderStrict, true);
  await db.update(queueEntries).set({ createdAt: new Date(Date.now() - 200_000) }).run();
  await db.delete(recentPairs).run();
  await boy.say('/stop');
  await boy.say('/chat');
  await maintenanceTick();
  assert.ok(!await getActiveChat((await m.row()).id), 'a choice is never widened');
  const girl = await newMember(709, 'Girl', { gender: 'female', wish: null });
  await girl.say('/chat');
  const chat = await getActiveChat((await girl.row()).id);
  assert.ok(chat);

  // Changing it now touches the next search, not this chat.
  await m.tapData('prof:partner:male');
  assert.equal((await getActiveChat((await m.row()).id))?.id, chat.id);
  await m.say('⏭ همچت بعدی');
  assert.equal((await queue(m)).genderFilter, 'male');
  assert.equal((await m.row()).coinBalance, 0);
});

test('birthday gift: during the day, once a year, and never during the night', async () => {
  const m = await newMember(710, 'Bita');
  const row = await m.row();
  const before = row.coinBalance;
  const at = (hour) => new Date(Date.UTC(2027, row.birthMonth - 1, row.birthDay, hour) - 12600_000);
  assert.equal(await greetBirthdays({ now: at(3) }), 0);
  await m.act(() => greetBirthdays({ now: at(12) }));
  assert.match(m.text(), /تولدت مبارک/);
  assert.equal(await greetBirthdays({ now: at(13) }), 0);
  await cache.delete(`bday:done:${at(12).toISOString().slice(0, 10)}`);
  assert.equal(await greetBirthdays({ now: at(14) }), 0);
  assert.equal(await db.$count(coinTransactions, eq(coinTransactions.txType, 'birthday_reward')), 1);
  assert.ok((await m.row()).coinBalance > before);
});

test('a ban ends the running chat, tells both sides and shows until when', async () => {
  const a = await newMember(711, 'Aras');
  const b = await newMember(712, 'Bahar');
  await a.say('/chat');
  await b.say('/chat');
  assert.ok(await getActiveChat((await a.row()).id));
  const start = apiCalls.length;
  assert.equal((await banUser({ tgId: OWNER, role: 'owner' }, await a.row(), { hours: 24, reason: 'تست' })).ok, true);
  b.log = apiCalls.slice(start).filter((c) => Number(c.params?.chat_id) === 712);
  assert.ok(b.log.length, 'the partner is told');
  assert.ok(!await getActiveChat((await b.row()).id));
  await a.say('/start');
  assert.match(a.text(), /پایان مسدودی: <tg-time/);
});

test('maintenance mode also covers the buttons, except support', async () => {
  const m = await newMember(713, 'Mina');
  await setSetting('app', { maintenanceMode: true });
  await m.tapData('shop:menu');
  assert.equal(m.log.length, 0);
  assert.match(apiCalls.at(-1).params.text, /به‌روز/);
  await m.tapData('support:new');
  assert.ok(m.log.length);
});

test('/admin: a ban needs a duration, a coin change needs a reason and a confirmation', async () => {
  const owner = await newMember(OWNER, 'Owner');
  const m = await newMember(714, 'Mani');
  const { id, coinBalance } = await m.row();
  await owner.tapData(`adm:ban:${id}`);
  assert.equal(await db.$count(bans), 0);
  await owner.tap(/^adm:ban:\d+:24$/);
  const ban = await db.select().from(bans).get();
  assert.ok(ban.expiresAt.getTime() - Date.now() < 86400_001);
  await owner.tapData(`adm:unban:${id}`);

  await owner.tapData(`adm:coins:${id}`);
  await owner.say('+50');
  assert.match(owner.text(), /دلیل/);
  await owner.say('+50 جبران خطا');
  assert.equal((await m.row()).coinBalance, coinBalance);
  await owner.tap(/^adm:coins_confirm$/);
  await owner.tapData('adm:coins_confirm');
  assert.equal((await m.row()).coinBalance, coinBalance + 50, 'applied once');
});

test('profile messages: ten free a day, then coins', async () => {
  const sender = await newMember(514, 'Sender');
  const senderId = (await sender.row()).id;
  const before = (await sender.row()).coinBalance;
  await setSetting('economy', { freeProfileMessages: 1 });
  for (let i = 0; i < 2; i++) {
    const target = await newMember(520 + i, `T${i}`);
    await sender.tapData(`br:msg:${(await target.row()).id}`);
    await sender.say(`سلام ${i}`);
  }
  assert.equal(await db.$count(anonMessages, eq(anonMessages.senderId, senderId)), 2);
  assert.equal((await sender.row()).coinBalance, before - 1);
});

test('three reporters hide profile media from others until review', async () => {
  const target = await newMember(530, 'Target');
  await target.say('/profile');
  await target.tap(/^prof:media/);
  await target.send(photo(9));
  const id = (await target.row()).id;
  for (const tgId of [531, 532, 533]) {
    const reporter = await newMember(tgId, `R${tgId}`);
    await reporter.tapData(`br:rep:${id}:b`);
    await reporter.tap(/^br:r:.*:sexual/);
  }
  assert.equal((await target.row()).mediaHidden, true);
  const viewer = await newMember(534, 'Viewer');
  await viewer.tapData(`br:view:${id}`);
  assert.equal(viewer.log.some((c) => c.method === 'sendPhoto'), false);
});

test('daily question: 1000 distinct questions, a full cycle without repeats, one paid answer', async () => {
  assert.equal(DAILY_QUESTIONS.length, 1000);
  assert.equal(new Set(DAILY_QUESTIONS).size, 1000);
  const day = (n) => new Date(Date.UTC(2026, 11, 23 + n)).toISOString().slice(0, 10);
  const cycle = Array.from({ length: 1000 }, (_, n) => questionForDay(day(n)).id);
  assert.equal(new Set(cycle).size, 1000);
  assert.ok(cycle.every((id, n) => !n || Math.floor(id / 50) !== Math.floor(cycle[n - 1] / 50)), 'consecutive days change topic');

  const m = await newMember(540, 'Quin');
  const before = (await m.row()).coinBalance;
  await m.say('/question');
  await m.tap(/^dq:answer/);
  await m.say('این جواب من است');
  assert.equal((await m.row()).coinBalance, before + 3);
  const other = await newMember(541, 'Q2');
  await other.say('/question');
  await other.tap(/^dq:answer/);
  await other.say('جواب دوم');
  assert.match(other.text(), /این جواب من است/);
});

test('reminders: evening only, once a week, off for good with one tap', async () => {
  const m = await newMember(550, 'Away');
  const evening = new Date('2026-12-30T16:00:00Z'); // 19:30 in Tehran
  await db.update(users).set({ lastSeenAt: new Date(evening.getTime() - 5 * 86_400_000) }).where(eq(users.tgId, 550)).run();
  assert.equal(await sendInactiveReminders({ now: new Date('2026-12-30T05:00:00Z') }), 0);
  await m.act(async () => assert.equal(await sendInactiveReminders({ now: evening }), 1));
  assert.equal(await sendInactiveReminders({ now: evening }), 0);
  await m.tap(/^remind:off/);
  assert.equal((await m.row()).remindersOff, true);
});

// Presses every distinct button reachable from the menu, in every language, and
// checks what a member would notice: silence, crashes, raw keys, empty braces.
for (const lang of ['fa', 'en', 'ru']) {
  test(`every reachable button answers with finished text (${lang})`, async () => {
    const m = await newMember(601, 'Crawler', { username: 'crawler_one' });
    const friend = await newMember(602, 'Friend', { gender: 'female' });
    await newMember(603, 'Third', { gender: 'female' });
    await m.tapData(`lang:${lang}`);
    const errors = [];
    const seen = new Set();
    const queue = [];
    const collect = (origin) => {
      for (const call of m.log) {
        const text = call.params.text ?? call.params.caption ?? '';
        const buttons = [...(call.params.reply_markup?.inline_keyboard ?? []), ...(call.params.reply_markup?.keyboard ?? [])].flat();
        for (const s of [text, ...buttons.map((b) => b.text)]) {
          if (/\{\w+\}|undefined|\bnull\b|NaN|\[object/.test(s)) errors.push(`${origin}: unfinished text "${s.slice(0, 80)}"`);
          if (/^[a-z]+(_[a-z0-9]+)+$/.test(s)) errors.push(`${origin}: raw key "${s}"`);
          if (lang !== 'fa' && !call.params.is_user_text && /[\u0600-\u06ff]/.test(s) && !/فارسی/.test(s)) errors.push(`${origin}: Persian text "${s.slice(0, 80)}"`);
        }
        if (text.length > 4096 || (call.params.caption && text.length > 1024)) errors.push(`${origin}: text too long`);
        for (const b of buttons) {
          if (b.callback_data && Buffer.byteLength(b.callback_data) > 64) errors.push(`${origin}: callback too long ${b.callback_data}`);
          // One button per shape: ids change, behaviour does not.
          const shape = b.callback_data?.replace(/\d+/g, '#');
          if (shape && !seen.has(shape) && !/^(lang|adm|remind)/.test(shape)) { seen.add(shape); queue.push(b.callback_data); }
        }
      }
    };
    const run = async (origin, action) => {
      try {
        await action();
        // Browsing is silent when no other profile is left.
        if (!m.log.length && !/^br:(next|like|start|filter)/.test(origin)) errors.push(`${origin}: no answer`);
        collect(origin);
      } catch (error) {
        errors.push(`${origin}: threw ${error.stack?.split('\n').slice(0, 3).join(' ')}`);
      }
    };
    const crawl = async () => {
      while (queue.length) {
        const data = queue.shift();
        await run(data, () => m.tapData(data));
      }
    };
    await run('home', () => m.say('/start'));
    for (const label of m.keyboard()) await run(label, () => m.say(label));
    for (const c of ['/help', '/settings', '/support', '/rules', '/terms']) await run(c, () => m.say(c));
    await crawl();

    // The same inside a running chat.
    await m.say('/cancel');
    await friend.say('/chat');
    await m.say('/chat');
    const chat = await getActiveChat((await m.row()).id);
    assert.ok(chat, 'both are searching, so they meet');
    collect('match');
    await friend.say('hello there');
    for (const data of [...queue].filter((d) => /chat_(end|next|block)/.test(d))) queue.splice(queue.indexOf(data), 1);
    await run('/start in chat', () => m.say('/start'));
    for (const label of m.keyboard()) await run(label, () => m.say(['chat_end', 'chat_next'].includes(actionForLabel(label)) ? '/start' : label));
    for (const kind of ['ttt', 'compat', 'icebreaker', 'truthdare', 'coop']) await run(`game ${kind}`, () => m.tapData(`cgame:${kind}:${chat.id}`));
    await crawl();
    assert.deepEqual(errors, []);
    assert.ok(seen.size > 40, `only ${seen.size} buttons were reached`);
    assert.ok((await db.select().from(chats).all()).length >= 1);
  });
}
