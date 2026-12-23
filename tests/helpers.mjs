// A member driven only through the two routers, the way Telegram drives the bot.
import assert from 'node:assert/strict';
import { apiCalls, cache, db } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users } from '../tgcloud/schema.js';
import { routeCallback } from '../tgcloud/lib/routers/callbackRouter.js';
import { routeMessage } from '../tgcloud/lib/routers/messageRouter.js';

let seq = 1;
export const nextId = () => seq++;

export function member(tgId, first_name, username) {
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
    say: (text, extra = {}) => self.act(() => routeMessage({ message_id: nextId(), from, chat, text, ...extra })),
    send: (msg) => self.act(() => routeMessage({ message_id: nextId(), from, chat, ...msg })),
    tapData: (data) => self.act(() => routeCallback({ id: `cb${nextId()}`, from, data, message: { message_id: nextId(), chat } })),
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

export async function register(m, { gender = 'male', start = '/start' } = {}) {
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
export async function newMember(tgId, name, options = {}) {
  const m = await register(member(tgId, name, options.username), options);
  const { wish = 'everyone' } = options;
  if (wish) await db.update(users).set({ browseFilter: wish, filterChosen: true }).where(eq(users.tgId, tgId)).run();
  return m;
}
export const photo = (id, extra = {}) => ({ photo: [{ file_id: `P${id}s`, file_unique_id: `u${id}s` }, { file_id: `P${id}`, file_unique_id: `u${id}` }], ...extra });

