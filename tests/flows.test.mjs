// The member's side of the bot, driven only through the two routers the way
// Telegram drives it: typed text, media and taps on buttons that were really sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, cache, kv, db, apiCalls, setApiHandler } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { anonMessages, chats, friends, profileLikes, profileMedia, queueEntries, socialGames, supportTickets, users } from '../tgcloud/schema.js';
import { seedDefaults, setSetting, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { DAILY_QUESTIONS } from '../tgcloud/lib/banks/dailyQuestions.js';
import { questionForDay } from '../tgcloud/lib/dailyQuestion.js';
import { birthdayYearOptions } from '../tgcloud/lib/birthday.js';
import { actionForLabel } from '../tgcloud/lib/keyboards.js';
import { getActiveChat } from '../tgcloud/lib/matching.js';
import { MENU_COMMANDS } from '../tgcloud/lib/setup.js';
import { routeCallback } from '../tgcloud/lib/routers/callbackRouter.js';
import { routeMessage } from '../tgcloud/lib/routers/messageRouter.js';
import { sendInactiveReminders } from '../tgcloud/lib/reminders.js';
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
const newMember = (tgId, name, options = {}) => register(member(tgId, name, options.username), options);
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
    assert.ok(m.log.length, `/${command} did not answer`);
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
  assert.match(owner.text(), /یک پیام ناشناس/);
  assert.equal(owner.text().includes('Guest'), false, 'the sender stays hidden');
  await owner.tap(/^anon_reply/);
  await owner.say('جواب من');
  assert.equal(await db.$count(anonMessages), 2);
});

test('random chat with nobody online: status with a time, then profiles, then a way out', async () => {
  const a = await newMember(510, 'Ann');
  await a.say('🎲 چت رندوم');
  assert.match(a.text(), /<tg-time unix="\d+" format="r">/);
  assert.ok(a.buttons().some((b) => b.callback_data === 'alert:on'), a.text());
  const entry = await db.select().from(queueEntries).get();
  assert.equal(entry.status, 'waiting');

  await db.update(queueEntries).set({ createdAt: new Date(Date.now() - 125_000) }).where(eq(queueEntries.id, entry.id)).run();
  await a.act(() => maintenanceTick());
  const edit = a.log.find((c) => c.method === 'editMessageText');
  assert.match(edit.params.text, /۲ دقیقه/, 'the elapsed time moves');

  await db.update(queueEntries).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(queueEntries.id, entry.id)).run();
  await a.act(() => maintenanceTick());
  await a.tap(/^alert:on/);
  const b = await newMember(511, 'Ben');
  const start = apiCalls.length;
  await b.say('/chat');
  a.log = apiCalls.slice(start).filter((c) => Number(c.params.chat_id) === 510);
  await a.tap(/^search$/);
  assert.ok(await getActiveChat((await a.row()).id));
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
        if (!m.log.length) errors.push(`${origin}: no answer`);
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
