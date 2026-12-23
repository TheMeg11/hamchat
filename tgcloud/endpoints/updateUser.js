import { db, EndpointError } from 'sdk';
import { eq, and } from 'sdk/db';
import { users, adminNotes, adminTags, userPins } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import {
  applyGrant, banUser, grantPreview, loadTarget, notifyUser,
  operationKey, requireReason, unbanUser,
} from '../lib/adminOps.js';
import { closeUserActivity, sanctionBlock } from '../lib/sanctions.js';
import { creditCoins, debitCoins } from '../lib/economy.js';
import { clearProfileMedia } from '../lib/profile.js';
import { allowAction } from '../lib/rateGate.js';

function unwrap(res) {
  if (!res.ok) throw new EndpointError(res.reason, { code: res.reason });
  return res;
}

const ACTIONS = {
  async ban(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.ban');
    const target = await loadTarget(input.userId);
    const hours = Number(input.hours ?? 0);
    if (!Number.isSafeInteger(hours) || hours < 0 || hours > 87600) throw new EndpointError('Invalid ban duration', { code: 'INVALID_HOURS' });
    return unwrap(await banUser(admin, target, { hours, reason: requireReason(input.reason) }));
  },

  async unban(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.ban');
    return await unbanUser(admin, await loadTarget(input.userId), { reason: String(input.reason ?? '').trim().slice(0, 300) || null });
  },

  // Two steps: without confirm the call only describes what would happen.
  async adjust_coins(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.coins');
    const target = await loadTarget(input.userId);
    const delta = Number(input.delta);
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1000000) {
      throw new EndpointError('Delta must be a non-zero integer', { code: 'INVALID_DELTA' });
    }
    if (delta < 0 && target.coinBalance + delta < 0) throw new EndpointError('INSUFFICIENT_COINS', { code: 'INSUFFICIENT_COINS' });
    if (input.confirm !== true) return { preview: true, delta, balance: target.coinBalance, nextBalance: target.coinBalance + delta };
    const reason = requireReason(input.reason);
    const options = { note: `${admin.tgId}: ${reason}`.slice(0, 200), reference: `admadj:${operationKey(input.opId)}` };
    const res = unwrap(delta > 0
      ? await creditCoins(target.id, delta, 'admin_adjust', options)
      : await debitCoins(target.id, -delta, 'admin_adjust', { ...options, applyFeePolicy: false }));
    if (!res.duplicate) await logAudit(admin.tgId, admin.role, 'users.coins_adjusted', 'user', String(target.id), { delta, balance: res.balance, reason });
    return { ok: true, balance: res.balance, duplicate: Boolean(res.duplicate) };
  },

  async grant(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.coins');
    const target = await loadTarget(input.userId);
    const kind = String(input.kind ?? '');
    const days = Number(input.days ?? 0);
    const { current, next } = await grantPreview(target, kind, days);
    if (input.confirm !== true) return { preview: true, kind, days, current, next };
    return await applyGrant(admin, target, kind, days, requireReason(input.reason), operationKey(input.opId));
  },

  async add_note(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const target = await loadTarget(input.userId);
    const body = String(input.body ?? '').trim().slice(0, 1000);
    if (!body) throw new EndpointError('Note body required', { code: 'EMPTY_NOTE' });
    const [note] = await db.insert(adminNotes).values({ userId: target.id, authorTgId: admin.tgId, body }).returning();
    await logAudit(admin.tgId, admin.role, 'users.note_added', 'user', String(target.id));
    return { ok: true, note };
  },

  async remove_note(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const target = await loadTarget(input.userId);
    const removed = await db.delete(adminNotes).where(and(eq(adminNotes.id, Number(input.noteId)), eq(adminNotes.userId, target.id))).returning();
    if (!removed.length) throw new EndpointError('Note not found', { code: 'NOT_FOUND' });
    await logAudit(admin.tgId, admin.role, 'users.note_removed', 'user', String(target.id), { body: removed[0].body.slice(0, 200) });
    return { ok: true };
  },

  async add_tag(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const target = await loadTarget(input.userId);
    const tag = String(input.tag ?? '').trim().slice(0, 32);
    if (!tag) throw new EndpointError('Tag required', { code: 'EMPTY_TAG' });
    await db.insert(adminTags).values({ userId: target.id, tag, authorTgId: admin.tgId }).onConflictDoNothing().run();
    await logAudit(admin.tgId, admin.role, 'users.tag_added', 'user', String(target.id), { tag });
    return { ok: true, tag };
  },

  async remove_tag(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const target = await loadTarget(input.userId);
    const tag = String(input.tag ?? '');
    await db.delete(adminTags).where(and(eq(adminTags.userId, target.id), eq(adminTags.tag, tag))).run();
    await logAudit(admin.tgId, admin.role, 'users.tag_removed', 'user', String(target.id), { tag });
    return { ok: true };
  },

  async pin(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.view');
    const target = await loadTarget(input.userId);
    if (input.pinned === false) {
      await db.delete(userPins).where(and(eq(userPins.adminTgId, admin.tgId), eq(userPins.userId, target.id))).run();
      return { ok: true, pinned: false };
    }
    await db.insert(userPins).values({ adminTgId: admin.tgId, userId: target.id }).onConflictDoNothing().run();
    return { ok: true, pinned: true };
  },

  async send_message(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const target = await loadTarget(input.userId);
    const body = String(input.body ?? '').trim();
    if (!body || body.length > 3000) throw new EndpointError('Message must be 1–3000 characters', { code: 'INVALID_TEXT' });
    if (!await allowAction('admin_dm', admin.tgId, 20, 60)) throw new EndpointError('Rate limit exceeded', { code: 'RATE_LIMITED' });
    const notice = await notifyUser(target, 'message', { body });
    if (!notice.delivered) throw new EndpointError(notice.reason, { code: notice.reason });
    await logAudit(admin.tgId, admin.role, 'users.message_sent', 'user', String(target.id), { body: body.slice(0, 500) });
    return { ok: true, queued: notice.queued };
  },

  // Removes inappropriate profile content; the user can set a new value later.
  async reset_profile(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.edit');
    const target = await loadTarget(input.userId);
    const blocked = await sanctionBlock(target, admin.role);
    if (blocked) throw new EndpointError(blocked, { code: blocked });
    const fields = { name: { displayName: `کاربر ${target.publicId ?? target.id}` }, bio: { bio: null }, photo: {} };
    const field = String(input.field ?? '');
    if (!Object.hasOwn(fields, field)) throw new EndpointError('Unknown profile field', { code: 'INVALID_FIELD' });
    if (field === 'photo') await clearProfileMedia(target.id);
    else await db.update(users).set(fields[field]).where(eq(users.id, target.id)).run();
    await logAudit(admin.tgId, admin.role, 'users.profile_reset', 'user', String(target.id), {
      field, previous: field === 'name' ? target.displayName : field === 'bio' ? target.bio : null,
    });
    return { ok: true };
  },

  // Media is hidden after several reports; this shows it to members again.
  async restore_media(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'reports.resolve');
    const target = await loadTarget(input.userId);
    await db.update(users).set({ mediaHidden: false }).where(eq(users.id, target.id)).run();
    await logAudit(admin.tgId, admin.role, 'users.media_restored', 'user', String(target.id));
    return { ok: true };
  },

  async end_activity(input, ctx) {
    const admin = await requireEndpointAdmin(ctx, 'users.ban');
    const target = await loadTarget(input.userId);
    const closed = await closeUserActivity(target.id, 'admin_ended');
    await logAudit(admin.tgId, admin.role, 'users.activity_ended', 'user', String(target.id), { chatsClosed: closed });
    return { ok: true, closed };
  },
};

export default async function (input, ctx) {
  const action = String(input?.action ?? '');
  if (!Object.hasOwn(ACTIONS, action)) {
    await requireEndpointAdmin(ctx, 'users.view');
    throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
  }
  return await ACTIONS[action](input, ctx);
}
