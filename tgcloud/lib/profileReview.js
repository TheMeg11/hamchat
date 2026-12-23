// Decisions about photos, videos and bios before others see them.
import { db } from 'sdk';
import { eq, and } from 'sdk/db';
import { profileMedia, users } from '../schema.js';
import { tr } from './i18n.js';
import { sendText } from './outbox.js';
import { nowDate } from './text.js';

// media: [{ id, ok }]; bio: { ok, text }. The text is the one the administrator
// saw: a bio changed since then stays under review.
export async function reviewProfile(user, { media = [], bio = null }) {
  const done = { approved: 0, rejected: 0, bio: null, skipped: 0 };
  let newlyRejected = false;
  for (const { id, ok } of media) {
    const status = ok ? 'approved' : 'rejected';
    const before = await db.select().from(profileMedia).where(and(eq(profileMedia.id, Number(id)), eq(profileMedia.userId, user.id))).get();
    if (!before || before.reviewStatus === status) { done.skipped += 1; continue; }
    const [row] = await db.update(profileMedia).set({ reviewStatus: status, reviewedAt: nowDate() })
      .where(and(eq(profileMedia.id, before.id), eq(profileMedia.reviewStatus, before.reviewStatus))).returning();
    if (!row) { done.skipped += 1; continue; }
    done[status] += 1;
    if (!ok) newlyRejected = true;
  }
  if (bio) {
    const status = bio.ok ? 'approved' : 'rejected';
    const [row] = await db.update(users).set({ bioStatus: status }).where(and(eq(users.id, user.id), eq(users.bio, String(bio.text ?? '')))).returning();
    if (row) done.bio = status; else done.skipped += 1;
  }
  // Only a refusal is told: the member has something to change. Approval shows by itself.
  const lines = [newlyRejected && tr(user.language, 'media_rejected'), done.bio === 'rejected' && user.bioStatus !== 'rejected' && tr(user.language, 'bio_rejected')].filter(Boolean);
  if (lines.length && !user.botBlocked) await sendText(user.tgId, lines.join('\n\n')).catch(() => {});
  return done;
}
