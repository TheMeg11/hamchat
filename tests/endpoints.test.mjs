import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, kv, db, apiCalls, enqueuedTasks, setApiHandler, BotApiError } from './mocks/sdk.js';
import { eq } from 'sdk/db';
import { users, outboundMessages, broadcastCampaigns } from '../tgcloud/schema.js';
import { seedDefaults, OWNER_IDS_KV_KEY } from '../tgcloud/lib/config.js';
import { ensureUser } from '../tgcloud/lib/users.js';
import { createStarOrder } from '../tgcloud/lib/economy.js';

import getDashboard from '../tgcloud/endpoints/getDashboard.js';
import getUsers from '../tgcloud/endpoints/getUsers.js';
import createBroadcast from '../tgcloud/endpoints/createBroadcast.js';
import getEconomyHealth from '../tgcloud/endpoints/getEconomyHealth.js';
import updateSettings from '../tgcloud/endpoints/updateSettings.js';
import triggerBackup from '../tgcloud/endpoints/triggerBackup.js';

import preCheckoutHandler from '../tgcloud/handlers/pre_checkout_query.js';
import myChatMemberHandler from '../tgcloud/handlers/my_chat_member.js';
import drainOutbox from '../tgcloud/tasks/drainOutbox.js';
import runBroadcast from '../tgcloud/tasks/runBroadcast.js';
import maintenanceTick from '../tgcloud/tasks/maintenanceTick.js';
import dailyMaintenance from '../tgcloud/tasks/dailyMaintenance.js';

test.beforeEach(async () => {
  resetDb();
  await kv.set(OWNER_IDS_KV_KEY, [100001]);
  await seedDefaults();
});

test('Mini App endpoints enforce initData auth & RBAC', async () => {
  await assert.rejects(() => getDashboard({}, {}), /Verified Telegram user/);
  await assert.rejects(() => getDashboard({}, { initData: { user: { id: 9999 } } }), /Admin access/);

  const ownerCtx = { initData: { user: { id: 100001 } } };
  await ensureUser({ id: 7001, first_name: 'کریم' });
  const dash = await getDashboard({}, ownerCtx);
  assert.equal(dash.role, 'owner');
  assert.equal(dash.stats.users.total, 1);

  const list = await getUsers({ q: 'كريم' }, ownerCtx);
  assert.equal(list.total, 1);

  const econ = await getEconomyHealth({}, ownerCtx);
  assert.ok(econ.note.includes('Stars'));

  await assert.rejects(
    () => updateSettings({ section: 'monetization', value: { rose: -1 } }, ownerCtx),
    /INVALID_CONFIG:monetization.rose/,
  );

  const bk = await triggerBackup({}, ownerCtx);
  assert.equal(bk.queued, true);
  assert.equal(enqueuedTasks[0].name, 'sendBackup');
});

test('broadcast endpoint enqueues runBroadcast and task handles 403 block + completion', async () => {
  const ownerCtx = { initData: { user: { id: 100001 } } };
  await ensureUser({ id: 8001, first_name: 'U1' });
  await ensureUser({ id: 8002, first_name: 'U2' });

  const bc = await createBroadcast({ audience: 'all', text: 'سلام همگانی' }, ownerCtx);
  assert.equal(bc.ok, true);
  assert.equal(enqueuedTasks[0].name, 'runBroadcast');

  setApiHandler((method, params) => {
    if (method === 'sendMessage' && Number(params.chat_id) === 8002) {
      throw new BotApiError(403, 'Forbidden');
    }
  });

  await runBroadcast({ campaignId: bc.campaign.id }, { task: { name: 'runBroadcast' } });
  const after1 = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, bc.campaign.id)).get();
  assert.equal(after1.sentCount, 1);
  assert.equal(after1.blockedCount, 1);

  // Next chained run sees no more users and marks completed
  await runBroadcast({ campaignId: bc.campaign.id }, { task: { name: 'runBroadcast' } });
  const after2 = await db.select().from(broadcastCampaigns).where(eq(broadcastCampaigns.id, bc.campaign.id)).get();
  assert.equal(after2.status, 'completed');

  const blockedUser = await db.select().from(users).where(eq(users.tgId, 8002)).get();
  assert.equal(blockedUser.botBlocked, true);
});

test('pre_checkout_query, my_chat_member, drainOutbox, and scheduled tasks', async () => {
  const { user: u } = await ensureUser({ id: 9001, first_name: 'PayUser' });
  const order = await createStarOrder(u.id, 50, 3);

  apiCalls.length = 0;
  await preCheckoutHandler({
    id: 'pq_1',
    from: { id: 9001 },
    currency: 'XTR',
    total_amount: 3,
    invoice_payload: order.payload,
  });
  assert.equal(apiCalls[0].method, 'answerPreCheckoutQuery');
  assert.equal(apiCalls[0].params.ok, true);

  await myChatMemberHandler({ from: { id: 9001 }, new_chat_member: { status: 'kicked' } });
  const afterBlock = await db.select().from(users).where(eq(users.id, u.id)).get();
  assert.equal(afterBlock.botBlocked, true);

  // Outbox drainer delivers queued messages
  await db.insert(outboundMessages).values({
    chatId: 9002,
    method: 'sendMessage',
    params: { chat_id: 9002, text: 'hello from outbox' },
    priority: 1,
    status: 'pending',
    nextAttemptAt: new Date(Date.now() - 1000),
  }).run();
  await drainOutbox({}, {});
  const outRow = await db.select().from(outboundMessages).get();
  assert.equal(outRow.status, 'sent');

  // Scheduled maintenance runs cleanly
  await maintenanceTick({}, {});
  await dailyMaintenance({}, {});
});
