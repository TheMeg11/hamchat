import { db } from 'sdk';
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
  return { items, total: Number(count?.total ?? 0), page, pageSize };
});
