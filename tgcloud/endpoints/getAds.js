import { db, EndpointError } from 'sdk';
import { and, desc, eq, isNull } from 'sdk/db';
import { adCampaigns, adSpend, users } from '../schema.js';
import { can, requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { campaignDaily, campaignStats } from '../lib/ads.js';
import { startLink } from '../lib/links.js';

// Without an id: every campaign with its numbers. With an id: one campaign in detail.
export default endpoint('getAds', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'ads.manage');
  const view = async (campaign, stats) => ({ ...campaign, link: await startLink(campaign.code), stats: stats(campaign.id) });
  if (input?.id === undefined) {
    const [rows, stats] = await Promise.all([db.select().from(adCampaigns).orderBy(desc(adCampaigns.id)).limit(300).all(), campaignStats()]);
    return { items: await Promise.all(rows.map((row) => view(row, stats))) };
  }
  const campaign = await db.select().from(adCampaigns).where(eq(adCampaigns.id, Number(input.id))).get();
  if (!campaign) throw new EndpointError('Campaign not found', { code: 'NOT_FOUND' });
  const [stats, daily, spending, people] = await Promise.all([
    campaignStats(campaign.id),
    campaignDaily(campaign.id),
    db.select({ id: adSpend.id, day: adSpend.day, amountToman: adSpend.amountToman, note: adSpend.note }).from(adSpend)
      .where(and(eq(adSpend.campaignId, campaign.id), isNull(adSpend.voidedAt))).orderBy(desc(adSpend.day), desc(adSpend.id)).limit(50).all(),
    can(admin, 'users.view') ? db.select({
      id: users.id, displayName: users.displayName, publicId: users.publicId, registeredAt: users.registeredAt,
      registrationCompletedAt: users.registrationCompletedAt, totalChats: users.totalChats,
    }).from(users).where(eq(users.adCampaignId, campaign.id)).orderBy(desc(users.id)).limit(20).all() : [],
  ]);
  return { campaign: await view(campaign, stats), daily, spending, people };
});
