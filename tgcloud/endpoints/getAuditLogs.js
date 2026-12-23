import { db } from 'sdk';
import { requireEndpointAdmin } from '../lib/adminCore.js';
import { clampInt } from '../lib/validators.js';
import { escapeLike } from '../lib/search.js';
import { safeJsonParse } from '../lib/text.js';

export default async function (input, ctx) {
  await requireEndpointAdmin(ctx, 'audit.view');
  const page = clampInt(input?.page, 1, 1000, 1);
  const pageSize = clampInt(input?.limit ?? input?.pageSize, 1, 100, 30);
  const security = input?.tab === 'security';
  const clauses = ['1=1'];
  const params = {};
  if (input?.actor) {
    clauses.push('a.actor_tg_id = :actor');
    params[':actor'] = Number(input.actor) || 0;
  }
  // Prefix of the action name, e.g. "users." or "chats."
  if (input?.scope) {
    clauses.push(`${security ? 'a.kind' : 'a.action'} LIKE :scope ESCAPE '\\'`);
    params[':scope'] = `${escapeLike(String(input.scope).slice(0, 40))}%`;
  }
  const where = clauses.join(' AND ');
  const table = security ? 'security_events' : 'audit_logs';
  const columns = security
    ? 'a.id AS id, a.kind AS action, a.severity AS severity, a.actor_tg_id AS actorTgId, a.detail AS detail, a.created_at AS createdAt'
    : 'a.id AS id, a.action AS action, a.actor_tg_id AS actorTgId, a.actor_role AS actorRole, a.target_type AS targetType, a.target_id AS targetId, a.detail AS detail, a.created_at AS createdAt';
  const [count, rows] = await Promise.all([
    db.get(`SELECT COUNT(*) AS total FROM ${table} a WHERE ${where}`, params),
    db.all(
      `SELECT ${columns}, u.display_name AS actorName FROM ${table} a LEFT JOIN users u ON u.tg_id = a.actor_tg_id
       WHERE ${where} ORDER BY a.id DESC LIMIT :lim OFFSET :off`,
      { ...params, ':lim': pageSize, ':off': (page - 1) * pageSize },
    ),
  ]);
  return {
    items: rows.map((r) => ({ ...r, detail: safeJsonParse(r.detail, r.detail ?? null) })),
    total: Number(count?.total ?? 0), page, pageSize,
  };
}
