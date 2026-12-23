import { db } from 'sdk';
import { requireOwner, logAuditStrict } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { clampInt } from '../lib/validators.js';
import { resolveUser } from '../lib/users.js';

// Owner-only index of conversations. Opening the index is audited as well as
// each conversation read (see getChatMessages).
export default endpoint('getChats', async (input, ctx) => {
  const admin = await requireOwner(ctx);
  const tab = ['chats', 'anon', 'queue'].includes(input?.tab) ? input.tab : 'chats';
  const page = clampInt(input?.page, 1, 1000, 1);
  const pageSize = clampInt(input?.pageSize, 1, 50, 20);
  const paging = { ':lim': pageSize, ':off': (page - 1) * pageSize };
  const q = String(input?.q ?? '').trim();
  const user = input?.userId ? { id: Number(input.userId) } : q ? await resolveUser(q) : null;
  await logAuditStrict(admin.tgId, admin.role, 'chats.list_viewed', tab, user?.id ?? null, { page, status: input?.status ?? null, q: q.slice(0, 64) || null });
  if (q && !user) return { items: [], total: 0, page, pageSize };
  const params = user ? { ':uid': user.id } : {};

  if (tab === 'queue') {
    const items = await db.all(
      `SELECT q.id AS id, q.user_id AS userId, q.age_group AS ageGroup, q.gender AS gender, q.gender_filter AS genderFilter,
              q.status AS status, q.created_at AS createdAt, q.expires_at AS expiresAt, u.display_name AS userName, u.public_id AS userPublicId
       FROM queue_entries q LEFT JOIN users u ON u.id = q.user_id
       WHERE q.status IN ('waiting', 'matching') ORDER BY q.created_at ASC LIMIT 100`,
    );
    return { items, total: items.length, page: 1, pageSize: 100 };
  }

  if (tab === 'anon') {
    const where = user ? '(t.owner_id = :uid OR t.sender_id = :uid)' : '1=1';
    const [count, items] = await Promise.all([
      db.get(`SELECT COUNT(*) AS total FROM anon_threads t WHERE ${where}`, params),
      db.all(
        `SELECT t.id AS id, t.owner_id AS userAId, t.sender_id AS userBId, t.created_at AS startedAt,
                a.display_name AS userAName, b.display_name AS userBName,
                (SELECT COUNT(*) FROM anon_messages m WHERE m.thread_id = t.id) AS messageCount,
                (SELECT MAX(m.created_at) FROM anon_messages m WHERE m.thread_id = t.id) AS lastMessageAt
         FROM anon_threads t LEFT JOIN users a ON a.id = t.owner_id LEFT JOIN users b ON b.id = t.sender_id
         WHERE ${where} ORDER BY t.id DESC LIMIT :lim OFFSET :off`,
        { ...params, ...paging },
      ),
    ]);
    return { items, total: Number(count?.total ?? 0), page, pageSize };
  }

  const clauses = [user ? '(c.user_a_id = :uid OR c.user_b_id = :uid)' : '1=1'];
  if (['active', 'ended'].includes(input?.status)) clauses.push(`c.status = '${input.status}'`);
  if (['anon', 'friend'].includes(input?.kind)) clauses.push(`c.kind = '${input.kind}'`);
  const where = clauses.join(' AND ');
  const [count, items] = await Promise.all([
    db.get(`SELECT COUNT(*) AS total FROM chats c WHERE ${where}`, params),
    db.all(
      `SELECT c.id AS id, c.kind AS kind, c.status AS status, c.user_a_id AS userAId, c.user_b_id AS userBId,
              c.started_at AS startedAt, c.ended_at AS endedAt, c.end_reason AS endReason, c.last_message_at AS lastMessageAt,
              c.message_count AS messageCount, a.display_name AS userAName, b.display_name AS userBName
       FROM chats c LEFT JOIN users a ON a.id = c.user_a_id LEFT JOIN users b ON b.id = c.user_b_id
       WHERE ${where} ORDER BY c.id DESC LIMIT :lim OFFSET :off`,
      { ...params, ...paging },
    ),
  ]);
  return { items, total: Number(count?.total ?? 0), page, pageSize };
});
