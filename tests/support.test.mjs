import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users, supportTickets, supportMessages } from '../tgcloud/schema.js';
import { seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import { createSupportTicket, resolveSupportTicket } from '../tgcloud/lib/support.js';
import { routeCallback } from '../tgcloud/lib/routers/callbackRouter.js';
import { routeMessage } from '../tgcloud/lib/routers/messageRouter.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

test('support compose routes a real request, deduplicates open tickets, and enforces admin RBAC', async () => {
  const from = { id: 9601, first_name: 'Support' };
  await routeCallback({ id: 'callback-support', from, data: 'support:create' });
  let savedUser = await db.select().from(users).where(eq(users.tgId, 9601)).get();
  assert.equal(savedUser.state.step, 'support_compose');

  await routeMessage({ message_id: 1, from, chat: { id: 9601, type: 'private' }, text: 'I need help with my account' });
  const ticket = await db.select().from(supportTickets).get();
  assert.ok(ticket);
  assert.equal(ticket.status, 'open');
  const messages = await db.select().from(supportMessages).where(eq(supportMessages.ticketId, ticket.id)).all();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].body, 'I need help with my account');
  savedUser = await db.select().from(users).where(eq(users.id, ticket.userId)).get();
  assert.equal(savedUser.state, null);

  const duplicate = await createSupportTicket(savedUser, 'general', { body: 'duplicate' });
  assert.equal(duplicate.duplicate, true);
  assert.equal(await db.$count(supportTickets), 1);
  assert.equal(await db.$count(supportMessages), 1);

  const forbidden = await resolveSupportTicket(ticket.id, 999999, 'not allowed');
  assert.equal(forbidden.reason, 'FORBIDDEN');
  const resolved = await resolveSupportTicket(ticket.id, 100001, 'We have resolved your request', 'answered');
  assert.equal(resolved.ok, true);
  assert.equal(resolved.ticket.status, 'answered');
  assert.equal(resolved.ticket.openKey, null);
  assert.equal(await db.$count(supportMessages), 2);

  const next = await createSupportTicket(savedUser, 'general', { body: 'A new request' });
  assert.equal(next.ok, true);
  assert.equal(next.duplicate, false);
  assert.equal(await db.$count(supportTickets), 2);
});

test('support rejects banking details instead of storing them', async () => {
  const { user } = await ensureUser({ id: 9602, first_name: 'Private' });
  const result = await createSupportTicket(user, 'payment', { body: 'card 1234567890123456' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'INVALID_CONTENT');
  assert.equal(await db.$count(supportTickets), 0);
});
