import { db, EndpointError } from 'sdk';
import { and, eq, sql } from 'sdk/db';
import { adCampaigns, adClicks, adSpend } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { isMemberLink, normalizeAdCode } from '../lib/ads.js';

function amount(value, max) {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new EndpointError('Invalid amount', { code: 'INVALID_AMOUNT' });
  return n;
}

const details = (input) => ({
  note: String(input.note ?? '').trim().slice(0, 200) || null,
  costToman: amount(input.costToman, 100_000_000_000),
  giftCoins: amount(input.giftCoins, 10_000),
});

export default endpoint('manageAd', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'ads.manage');
  const action = String(input?.action ?? '');

  if (action === 'create') {
    const code = normalizeAdCode(input.code);
    if (!code) throw new EndpointError('Invalid link name', { code: 'INVALID_AD_CODE' });
    if (await isMemberLink(code)) throw new EndpointError('This name is a member link', { code: 'AD_CODE_IS_MEMBER_LINK' });
    const [created] = await db.insert(adCampaigns).values({ code, ...details(input), createdById: admin.tgId })
      .onConflictDoNothing({ target: adCampaigns.code }).returning();
    if (!created) throw new EndpointError('This name is in use', { code: 'AD_CODE_TAKEN' });
    await logAudit(admin.tgId, admin.role, 'ads.created', 'ad', String(created.id), { code, costToman: created.costToman, giftCoins: created.giftCoins });
    return { ok: true, id: created.id };
  }

  const campaign = await db.select().from(adCampaigns).where(eq(adCampaigns.id, Number(input?.id))).get();
  if (!campaign) throw new EndpointError('Campaign not found', { code: 'NOT_FOUND' });
  const target = eq(adCampaigns.id, campaign.id);
  const audit = (name, after = null) => logAudit(admin.tgId, admin.role, `ads.${name}`, 'ad', String(campaign.id), { code: campaign.code },
    after ? { before: Object.fromEntries(Object.keys(after).map((key) => [key, campaign[key] ?? null])), after } : {});

  if (action === 'update') {
    const values = details(input);
    await db.update(adCampaigns).set(values).where(target).run();
    await audit('updated', values);
    return { ok: true };
  }
  if (action === 'set_active') {
    const active = Boolean(input.active);
    await db.update(adCampaigns).set({ active }).where(target).run();
    await audit(active ? 'resumed' : 'paused', { active });
    return { ok: true, active };
  }
  // Later costs are separate entries, never edited: a wrong one is voided.
  if (action === 'add_spend') {
    const opId = String(input.opId ?? '');
    if (!/^[\w-]{8,64}$/.test(opId)) throw new EndpointError('Operation id required', { code: 'OPERATION_ID_REQUIRED' });
    const day = String(input.day ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || Date.parse(day) > Date.now() + 86400000) throw new EndpointError('Invalid day', { code: 'INVALID_DATE' });
    const amountToman = amount(input.amountToman, 100_000_000_000);
    if (!amountToman) throw new EndpointError('Invalid amount', { code: 'INVALID_AMOUNT' });
    const [entry] = await db.insert(adSpend).values({
      campaignId: campaign.id, day, amountToman, note: String(input.note ?? '').trim().slice(0, 200) || null, opKey: `spend:${opId}`, createdByTgId: admin.tgId,
    }).onConflictDoNothing({ target: adSpend.opKey }).returning();
    if (entry) await logAudit(admin.tgId, admin.role, 'ads.spend_added', 'ad', String(campaign.id), { code: campaign.code, spendId: entry.id, day, amountToman });
    return { ok: true, duplicate: !entry };
  }
  if (action === 'void_spend') {
    const [entry] = await db.update(adSpend).set({ voidedAt: new Date() })
      .where(and(eq(adSpend.id, Number(input.spendId)), eq(adSpend.campaignId, campaign.id), sql`${adSpend.voidedAt} IS NULL`)).returning();
    if (!entry) throw new EndpointError('Entry not found', { code: 'NOT_FOUND' });
    await logAudit(admin.tgId, admin.role, 'ads.spend_voided', 'ad', String(campaign.id), { code: campaign.code, spendId: entry.id, amountToman: entry.amountToman });
    return { ok: true };
  }
  if (action === 'delete') {
    // Results of a used link stay; such a link can only be paused.
    if (await db.$count(adClicks, eq(adClicks.campaignId, campaign.id)) || await db.$count(adSpend, eq(adSpend.campaignId, campaign.id))) throw new EndpointError('This link has results', { code: 'AD_HAS_RESULTS' });
    await db.delete(adCampaigns).where(target).run();
    await audit('deleted');
    return { ok: true };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
