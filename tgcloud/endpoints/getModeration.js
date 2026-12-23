import { db } from 'sdk';
import { eq, and, inArray } from 'sdk/db';
import { profileMedia } from '../schema.js';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { clampInt } from '../lib/validators.js';
import { escapeLike, normalizeQuery } from '../lib/search.js';

const LISTS = {
  words: { select: 'SELECT id, word AS value, created_at AS createdAt', from: 'FROM dictionary_words', column: 'word', order: 'id DESC' },
  phrases: { select: 'SELECT id, phrase AS value, created_at AS createdAt', from: 'FROM allowlist_phrases', column: 'phrase', order: 'id DESC' },
  violations: {
    select: `SELECT v.id AS id, v.user_id AS userId, v.chat_id AS chatId, v.kind AS kind, v.matched AS matched, v.snippet AS snippet,
             v.action AS action, v.created_at AS createdAt, u.display_name AS userName, u.public_id AS userPublicId`,
    from: 'FROM violation_logs v LEFT JOIN users u ON u.id = v.user_id', column: 'u.display_name', order: 'v.id DESC',
  },
  // Members with something nobody has looked at yet, oldest file first.
  profiles: {
    select: `SELECT u.id AS id, u.id AS userId, u.display_name AS userName, u.public_id AS userPublicId, u.media_hidden AS mediaHidden,
             CASE WHEN u.bio_status = 'pending' THEN u.bio END AS bio`,
    from: 'FROM users u', column: 'u.display_name', order: 'u.id',
    where: `u.status = 'active' AND u.registration_completed_at IS NOT NULL AND ((COALESCE(u.bio, '') <> '' AND u.bio_status = 'pending')
            OR EXISTS (SELECT 1 FROM profile_media p WHERE p.user_id = u.id AND p.review_status = 'pending'))`,
  },
  spam: {
    select: `SELECT a.id AS id, a.user_id AS userId, a.score AS score, a.level AS level, a.last_rule AS rule, a.restricted_until AS restrictedUntil,
             a.updated_at AS createdAt, u.display_name AS userName, u.public_id AS userPublicId`,
    from: 'FROM abuse_states a LEFT JOIN users u ON u.id = a.user_id', column: 'u.display_name', where: 'a.level >= 2', order: 'a.level DESC, a.updated_at DESC',
  },
  bans: {
    select: `SELECT b.id AS id, b.user_id AS userId, b.reason AS reason, b.expires_at AS expiresAt, b.created_by_id AS createdById,
             b.created_at AS createdAt, u.display_name AS userName, u.public_id AS userPublicId`,
    from: 'FROM bans b LEFT JOIN users u ON u.id = b.user_id', column: 'u.display_name', where: 'b.active = 1', order: 'b.id DESC',
  },
};

export default endpoint('getModeration', async (input, ctx) => {
  const tab = Object.hasOwn(LISTS, String(input?.tab)) ? String(input.tab) : 'words';
  await requireEndpointAdmin(ctx, tab === 'bans' ? 'users.ban' : 'moderation.manage');
  const list = LISTS[tab];
  const page = clampInt(input?.page, 1, 1000, 1);
  const pageSize = clampInt(input?.pageSize, 1, 100, 30);
  const clauses = [list.where ?? '1=1'];
  const params = {};
  const q = normalizeQuery(input?.q ?? '');
  if (q) {
    clauses.push(`lower(coalesce(${list.column}, '')) LIKE :q ESCAPE '\\'`);
    params[':q'] = `%${escapeLike(q)}%`;
  }
  const where = `WHERE ${clauses.join(' AND ')}`;
  const [count, items] = await Promise.all([
    db.get(`SELECT COUNT(*) AS total ${list.from} ${where}`, params),
    db.all(`${list.select} ${list.from} ${where} ORDER BY ${list.order} LIMIT :lim OFFSET :off`, { ...params, ':lim': pageSize, ':off': (page - 1) * pageSize }),
  ]);
  if (tab === 'profiles' && items.length) {
    const media = await db.select().from(profileMedia).where(and(inArray(profileMedia.userId, items.map((item) => item.userId)), eq(profileMedia.reviewStatus, 'pending'))).all();
    for (const item of items) item.media = media.filter((m) => m.userId === item.userId).map(({ id, kind, fileId }) => ({ id, kind, fileId }));
  }
  return { items, total: Number(count?.total ?? 0), page, pageSize };
});
