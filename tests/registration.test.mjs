import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users } from '../tgcloud/schema.js';
import { ensureUser, isRegistered, nextRegistrationStep } from '../tgcloud/lib/users.js';
import { enqueueSearch } from '../tgcloud/lib/matching.js';
import { seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { routeCallback } from '../tgcloud/lib/routers/callbackRouter.js';
import { routeMessage } from '../tgcloud/lib/routers/messageRouter.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

async function saveRegistration(user, values) {
  await db.update(users).set(values).where(eq(users.id, user.id)).run();
  Object.assign(user, values);
  return await db.select().from(users).where(eq(users.id, user.id)).get();
}

test('registration requires canonical birth data and gender before matchmaking', async () => {
  const { user } = await ensureUser({ id: 9701, first_name: 'Resume' });
  assert.equal(isRegistered(user), false);
  assert.equal(nextRegistrationStep(user), 'rules');
  assert.equal((await enqueueSearch(user)).reason, 'NOT_REGISTERED');

  const incomplete = await saveRegistration(user, {
    acceptedRulesAt: new Date(), displayName: 'Resume', age: 24,
    birthDate: '2000-01-01', birthYear: 2000, birthMonth: 1, birthDay: 1,
    birthCalendar: 'gregorian', gender: '', state: { step: 'reg_birth' },
  });
  assert.equal(isRegistered(incomplete), false);
  assert.equal(nextRegistrationStep(incomplete), 'reg_gender');
  assert.equal((await enqueueSearch(incomplete)).reason, 'NOT_REGISTERED');

  const complete = await saveRegistration(incomplete, {
    gender: 'male', registrationCompletedAt: new Date(), state: null,
  });
  assert.equal(isRegistered(complete), true);
  assert.equal(nextRegistrationStep(complete), null);
  assert.equal((await enqueueSearch(complete)).ok, true);
});

test('an account stuck on the removed photo step resumes at the first missing answer', async () => {
  const { user } = await ensureUser({ id: 9702, first_name: 'Photo' });
  const resumed = await saveRegistration(user, {
    acceptedRulesAt: new Date(), displayName: 'Photo', age: 24,
    birthDate: '2000-01-01', birthYear: 2000, birthMonth: 1, birthDay: 1,
    birthCalendar: 'gregorian', gender: '', state: { step: 'reg_photo' },
  });
  assert.equal(nextRegistrationStep(resumed), 'reg_gender');
  await routeMessage({
    message_id: 1, from: { id: 9702, first_name: 'Photo' },
    chat: { id: 9702, type: 'private' }, text: '/start',
  });
  const saved = await db.select().from(users).where(eq(users.id, user.id)).get();
  assert.equal(saved.state.step, 'reg_gender');
  assert.notEqual(saved.state.step, 'reg_photo');
});

test('stale registration callbacks cannot reopen or change a completed profile', async () => {
  const { user } = await ensureUser({ id: 9703, first_name: 'Done' });
  const complete = await saveRegistration(user, {
    acceptedRulesAt: new Date(), displayName: 'Done', age: 24,
    birthDate: '2000-01-01', birthYear: 2000, birthMonth: 1, birthDay: 1,
    birthCalendar: 'gregorian', gender: 'male', registrationCompletedAt: new Date(), state: null,
  });
  const from = { id: 9703, first_name: 'Done' };
  await routeCallback({ id: 'replay-accept', from, data: 'reg_accept' });
  await routeCallback({ id: 'replay-gender', from, data: 'reg_gender:female' });
  let saved = await db.select().from(users).where(eq(users.id, complete.id)).get();
  assert.equal(saved.gender, 'male');
  assert.equal(saved.state, null);

  const interrupted = await saveRegistration(complete, { gender: '', registrationCompletedAt: null, state: { step: 'reg_name' } });
  await routeCallback({ id: 'stale-gender', from, data: 'reg_gender:female' });
  saved = await db.select().from(users).where(eq(users.id, interrupted.id)).get();
  assert.equal(saved.gender, '');
  assert.notEqual(saved.state.step, null);

  await db.update(users).set({ state: { step: 'reg_gender' } }).where(eq(users.id, interrupted.id)).run();
  await routeCallback({ id: 'valid-gender', from, data: 'reg_gender:female' });
  saved = await db.select().from(users).where(eq(users.id, interrupted.id)).get();
  assert.equal(saved.gender, 'female');
  assert.equal(saved.state.step, 'reg_media');

  // Media is optional; the preview then waits for an explicit confirmation.
  await routeCallback({ id: 'skip-media', from, data: 'reg_media_done' });
  saved = await db.select().from(users).where(eq(users.id, interrupted.id)).get();
  assert.equal(saved.state.step, 'reg_review');
  await routeCallback({ id: 'confirm', from, data: 'reg_confirm' });
  saved = await db.select().from(users).where(eq(users.id, interrupted.id)).get();
  assert.equal(saved.state, null);
  assert.ok(saved.registrationCompletedAt instanceof Date);
});
