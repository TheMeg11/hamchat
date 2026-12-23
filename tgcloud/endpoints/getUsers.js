import { db } from 'sdk';
import { sql } from 'sdk/db';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { normalizeQuery, escapeLike } from '../lib/search.js';
import { clampInt } from '../lib/validators.js';

export default endpoint('getUsers', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'users.view');
  const q = normalizeQuery(input?.q ?? '');
  const status = String(input?.status ?? 'all');
  const page = clampInt(input?.page, 1, 500, 1);
  const pageSize = clampInt(input?.pageSize, 1, 50, 20);
  const offset = (page - 1) * pageSize;
  const now = Math.floor(Date.now() / 1000);

  const clauses = ['1=1'];
  const params = {};

  if (q) {
    if (/^\d+$/.test(q)) {
      clauses.push('(tg_id = :exactNum OR id = :exactNum OR public_id LIKE :likeQ)');
      params[':exactNum'] = Number(q);
      params[':likeQ'] = `%${escapeLike(q)}%`;
    } else {
      clauses.push(
        "(lower(replace(replace(replace(coalesce(display_name,''),'ي','ی'),'ك','ک'),'‌',' ')) LIKE :likeQ ESCAPE '\\' " +
        "OR lower(coalesce(username,'')) LIKE :likeQ ESCAPE '\\' " +
        "OR lower(public_id) LIKE :likeQ ESCAPE '\\')",
      );
      params[':likeQ'] = `%${escapeLike(q)}%`;
    }
  }

  if (status === 'banned') clauses.push("status = 'banned'");
  else if (status === 'active') clauses.push("status = 'active'");
  else if (status === 'incomplete') clauses.push("(accepted_rules_at IS NULL OR age < 18 OR gender = '')");
  else if (status === 'new24h') clauses.push(`registered_at >= ${now - 86400}`);
  else if (status === 'new7d') clauses.push(`registered_at >= ${now - 7 * 86400}`);
  else if (status === 'new30d') clauses.push(`registered_at >= ${now - 30 * 86400}`);
  else if (status === 'active24h') clauses.push(`last_seen_at >= ${now - 86400}`);
  else if (status === 'active7d') clauses.push(`last_seen_at >= ${now - 7 * 86400}`);
  else if (status === 'active30d') clauses.push(`last_seen_at >= ${now - 30 * 86400}`);
  else if (status === 'online') clauses.push(`last_seen_at >= ${now - 300}`);
  else if (status === 'blocked') clauses.push('bot_blocked = 1');
  else if (status === 'vip') clauses.push(`id IN (SELECT user_id FROM member_profiles WHERE vip_until > ${now})`);
  else if (status === 'pinned') {
    clauses.push('id IN (SELECT user_id FROM user_pins WHERE admin_tg_id = :adminId)');
    params[':adminId'] = admin.tgId;
  } else if (status === 'tagged') {
    clauses.push('id IN (SELECT user_id FROM admin_tags WHERE tag = :tag)');
    params[':tag'] = String(input?.tag ?? '');
  }

  // Whitelisted sort keys only; never interpolate input into SQL.
  const orderBy = {
    seen: 'last_seen_at DESC, id DESC',
    newest: 'registered_at DESC, id DESC',
    coins: 'coin_balance DESC, id DESC',
    reports: 'reports_received DESC, id DESC',
    chats: 'total_chats DESC, id DESC',
  }[String(input?.sort ?? 'seen')] ?? 'last_seen_at DESC, id DESC';

  const whereSql = clauses.join(' AND ');
  const countRow = await db.get(`SELECT COUNT(*) AS total FROM users WHERE ${whereSql}`, params);
  const rows = await db.all(
    `SELECT id, tg_id AS tgId, public_id AS publicId, username, display_name AS displayName,
            age, gender, language, coin_balance AS coinBalance, ref_balance AS refBalance,
            status, bot_blocked AS botBlocked, total_chats AS totalChats,
            total_messages AS totalMessages, reports_received AS reportsReceived,
            registered_at AS registeredAt, last_seen_at AS lastSeenAt
     FROM users
     WHERE ${whereSql}
     ORDER BY ${orderBy}
     LIMIT :lim OFFSET :off`,
    { ...params, ':lim': pageSize, ':off': offset },
  );

  return {
    items: rows.map((r) => ({ ...r, botBlocked: Boolean(r.botBlocked) })),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  };
});
