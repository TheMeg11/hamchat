import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { adCampaigns, adClicks } from '../schema.js';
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
  if (action === 'delete') {
    // Results of a used link stay; such a link can only be paused.
    if (await db.$count(adClicks, eq(adClicks.campaignId, campaign.id))) throw new EndpointError('This link has results', { code: 'AD_HAS_RESULTS' });
    await db.delete(adCampaigns).where(target).run();
    await audit('deleted');
    return { ok: true };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
