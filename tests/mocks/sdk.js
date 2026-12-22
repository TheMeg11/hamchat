// Faithful in-memory mock of Telegram Serverless SDK (sdk, sdk/db)
// backed by Node 22's real node:sqlite DatabaseSync engine.
import { DatabaseSync } from 'node:sqlite';

let sqlite = null;
const kvStore = new Map();
const cacheStore = new Map();
export const apiCalls = [];
export const enqueuedTasks = [];
let nextMsgId = 1000;
let apiHandler = null;

export function setApiHandler(fn) {
  apiHandler = fn;
}

export class BotApiError extends Error {
  constructor(code, description, parameters = {}) {
    super(`BotApiError ${code}: ${description}`);
    this.code = code;
    this.description = description;
    this.parameters = parameters;
  }
}

export class EndpointError extends Error {
  constructor(message, { code = 'ENDPOINT_ERROR' } = {}) {
    super(message);
    this.code = code;
  }
}

export class InputFile {
  constructor(bytes, filename = 'file.bin', contentType = 'application/octet-stream') {
    this.bytes = bytes;
    this.filename = filename;
    this.contentType = contentType;
  }
}

// ---------- SQLite Drizzle-lite mock ----------

function makeCol(name, type, opts = {}) {
  const col = {
    __col: true,
    name,
    type,
    opts,
    _pk: false,
    _auto: false,
    _notNull: false,
    _unique: false,
    _default: undefined,
    _hasDefault: false,
    _deprecated: null,
    primaryKey(p = {}) { this._pk = true; if (p.autoIncrement) this._auto = true; return this; },
    notNull() { this._notNull = true; return this; },
    unique() { this._unique = true; return this; },
    default(v) { this._default = v; this._hasDefault = true; return this; },
    $defaultFn(fn) { this._defaultFn = fn; return this; },
    deprecated(r) { this._deprecated = r; return this; },
    toString() { return this.name; },
  };
  return col;
}

export const integer = (name, opts = {}) => makeCol(name, 'integer', opts);
export const text = (name, opts = {}) => makeCol(name, 'text', opts);
export const real = (name, opts = {}) => makeCol(name, 'real', opts);
export const float = real;
export const numeric = (name, opts = {}) => makeCol(name, 'numeric', opts);
export const blob = (name, opts = {}) => makeCol(name, 'blob', opts);
export const boolean = (name, opts = {}) => makeCol(name, 'integer', { ...opts, mode: 'boolean' });
export const json = (name, opts = {}) => makeCol(name, 'text', { ...opts, mode: 'json' });

export const index = (name) => ({ on: (...cols) => ({ kind: 'index', name, cols, predicate: null, where(w) { this.predicate = w; return this; } }) });
export const uniqueIndex = (name) => ({ on: (...cols) => ({ kind: 'uniqueIndex', name, cols, predicate: null, where(w) { this.predicate = w; return this; } }) });
export const unique = (name) => ({ on: (...cols) => ({ kind: 'uniqueIndex', name, cols }) });
export const primaryKey = ({ columns }) => ({ kind: 'pk', columns });
export const check = (name, expr) => ({ kind: 'check', name, expr });

const TABLES = [];

export function table(name, cols, extraFn) {
  const colMap = {};
  for (const [prop, col] of Object.entries(cols)) {
    col._prop = prop;
    col._table = name;
    if (!col.name) col.name = prop;
    colMap[prop] = col;
  }
  const rawExtras = extraFn ? extraFn(colMap) : [];
  const extras = Array.isArray(rawExtras) ? rawExtras : Object.values(rawExtras || {});
  const tbl = {
    __table: true,
    _name: name,
    _cols: colMap,
    _extras: extras,
    strict() { return tbl; },
    withoutRowid() { return tbl; },
    constraint() { return tbl; },
    deprecated() { return tbl; },
  };
  for (const [prop, col] of Object.entries(colMap)) {
    tbl[prop] = col;
  }
  TABLES.push(tbl);
  return tbl;
}

export const sqliteTable = table;

// SQL expression builder
export function sql(strings, ...values) {
  return { __sql: true, strings: Array.from(strings), values };
}

function buildSqlExpr(expr, params) {
  if (!expr) return '';
  if (expr.__sql) {
    let out = '';
    for (let i = 0; i < expr.strings.length; i++) {
      out += expr.strings[i];
      if (i < expr.values.length) {
        const v = expr.values[i];
        if (v && v.__col) {
          out += `"${v.name}"`;
        } else if (v && (v.__sql || v.__op)) {
          out += buildSqlExpr(v, params);
        } else {
          params.push(serializeVal(v));
          out += '?';
        }
      }
    }
    return out;
  }
  if (expr.__op === 'and') return `(${expr.args.filter(Boolean).map((a) => buildSqlExpr(a, params)).join(' AND ') || '1=1'})`;
  if (expr.__op === 'or') return `(${expr.args.filter(Boolean).map((a) => buildSqlExpr(a, params)).join(' OR ') || '0=1'})`;
  if (expr.__op === 'not') return `(NOT ${buildSqlExpr(expr.arg, params)})`;
  if (expr.__op === 'bin') {
    const lhs = `"${expr.col.name}"`;
    params.push(serializeVal(expr.val, expr.col));
    return `${lhs} ${expr.sym} ?`;
  }
  if (expr.__op === 'isNull') return `"${expr.col.name}" IS NULL`;
  if (expr.__op === 'isNotNull') return `"${expr.col.name}" IS NOT NULL`;
  if (expr.__op === 'in') {
    if (!expr.vals.length) return '0=1';
    const ph = expr.vals.map((v) => { params.push(serializeVal(v, expr.col)); return '?'; }).join(', ');
    return `"${expr.col.name}" IN (${ph})`;
  }
  return '1=1';
}

export const eq = (col, val) => ({ __op: 'bin', sym: '=', col, val });
export const ne = (col, val) => ({ __op: 'bin', sym: '!=', col, val });
export const gt = (col, val) => ({ __op: 'bin', sym: '>', col, val });
export const gte = (col, val) => ({ __op: 'bin', sym: '>=', col, val });
export const lt = (col, val) => ({ __op: 'bin', sym: '<', col, val });
export const lte = (col, val) => ({ __op: 'bin', sym: '<=', col, val });
export const and = (...args) => ({ __op: 'and', args: args.filter(Boolean) });
export const or = (...args) => ({ __op: 'or', args: args.filter(Boolean) });
export const not = (arg) => ({ __op: 'not', arg });
export const isNull = (col) => ({ __op: 'isNull', col });
export const isNotNull = (col) => ({ __op: 'isNotNull', col });
export const inArray = (col, vals) => ({ __op: 'in', col, vals });
export const asc = (col) => ({ __ord: 'ASC', col });
export const desc = (col) => ({ __ord: 'DESC', col });

function serializeVal(val, col) {
  if (val === undefined || val === null) return null;
  if (val instanceof Date) {
    if (col?.opts?.mode === 'timestamp_ms') return val.getTime();
    return Math.floor(val.getTime() / 1000);
  }
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'object' && !(val instanceof Uint8Array)) {
    return JSON.stringify(val);
  }
  return val;
}

function deserializeVal(val, col) {
  if (val === null || val === undefined) return null;
  if (col?.opts?.mode === 'boolean') return Boolean(val);
  if (col?.opts?.mode === 'timestamp') return new Date(Number(val) * 1000);
  if (col?.opts?.mode === 'timestamp_ms') return new Date(Number(val));
  if (col?.opts?.mode === 'json') {
    if (typeof val === 'string') {
      try { return JSON.parse(val); } catch { return val; }
    }
    return val;
  }
  return val;
}

function mapRow(tbl, row) {
  if (!row) return undefined;
  const out = {};
  for (const [prop, col] of Object.entries(tbl._cols)) {
    if (col.name in row) out[prop] = deserializeVal(row[col.name], col);
  }
  return out;
}

function mapReturningRow(tbl, row, projection) {
  if (!row) return undefined;
  if (!projection) return mapRow(tbl, row);
  const out = {};
  for (const [alias, col] of Object.entries(projection)) {
    if (col?.__col) out[alias] = deserializeVal(row[col.name], col);
    else out[alias] = row[alias] ?? null;
  }
  return out;
}

function createSchema() {
  for (const tbl of TABLES) {
    const colDefs = [];
    for (const col of Object.values(tbl._cols)) {
      let t = col.type.toUpperCase();
      if (col._pk && col._auto) {
        colDefs.push(`"${col.name}" INTEGER PRIMARY KEY AUTOINCREMENT`);
        continue;
      }
      let d = `"${col.name}" ${t}`;
      if (col._pk) d += ' PRIMARY KEY';
      if (col._notNull) d += ' NOT NULL';
      if (col._unique) d += ' UNIQUE';
      if (col._hasDefault) {
        if (col._default && col._default.__sql) {
          d += ` DEFAULT (${col._default.strings.join('')})`;
        } else if (typeof col._default === 'boolean') {
          d += ` DEFAULT ${col._default ? 1 : 0}`;
        } else if (typeof col._default === 'number') {
          d += ` DEFAULT ${col._default}`;
        } else if (typeof col._default === 'string') {
          d += ` DEFAULT '${col._default.replace(/'/g, "''")}'`;
        } else if (col._default && typeof col._default === 'object') {
          d += ` DEFAULT '${JSON.stringify(col._default).replace(/'/g, "''")}'`;
        }
      }
      colDefs.push(d);
    }
    for (const ex of tbl._extras || []) {
      if (ex?.kind === 'pk') {
        colDefs.push(`PRIMARY KEY (${ex.columns.map((c) => `"${c.name}"`).join(', ')})`);
      } else if (ex?.kind === 'check' && ex.expr?.__sql) {
        const exprSql = ex.expr.strings.reduce((acc, s, i) => {
          const v = ex.expr.values[i];
          return acc + s + (v && v.__col ? `"${v.name}"` : (v ?? ''));
        }, '');
        colDefs.push(`CHECK (${exprSql})`);
      }
    }
    sqlite.exec(`CREATE TABLE IF NOT EXISTS "${tbl._name}" (${colDefs.join(', ')})`);
    for (const ex of tbl._extras || []) {
      if (ex?.kind === 'index' || ex?.kind === 'uniqueIndex') {
        const uniq = ex.kind === 'uniqueIndex' ? 'UNIQUE ' : '';
        const colSql = ex.cols.map((c) => {
          if (c?.__col) return `"${c.name}"`;
          if (c?.__sql) {
            return c.strings.reduce((acc, s, i) => {
              const v = c.values[i];
              return acc + s + (v?.__col ? `"${v.name}"` : (v ?? ''));
            }, '');
          }
          return `"${String(c)}"`;
        }).join(', ');
        const predicateParams = [];
        const predicate = ex.predicate ? ` WHERE ${buildSqlExpr(ex.predicate, predicateParams)}` : '';
        getSqlite().prepare(`CREATE ${uniq}INDEX IF NOT EXISTS "${ex.name}" ON "${tbl._name}" (${colSql})${predicate}`).run(...predicateParams);
      }
    }
  }
}

export function resetDb({ preserveKv = false } = {}) {
  const savedKv = preserveKv ? new Map(kvStore) : null;
  if (sqlite) sqlite.close();
  sqlite = new DatabaseSync(':memory:');
  kvStore.clear();
  if (savedKv) for (const [key, value] of savedKv) kvStore.set(key, value);
  cacheStore.clear();
  apiCalls.length = 0;
  enqueuedTasks.length = 0;
  apiHandler = null;
  nextMsgId = 1000;
  createSchema();
}

function getSqlite() {
  if (!sqlite) resetDb();
  return sqlite;
}

function buildSelect(projection) {
  return {
    from(tbl) {
      let _where = null;
      let _order = [];
      let _limit = null;
      let _offset = null;
      let _group = [];
      const exec = (single) => {
        const params = [];
        let sel = '*';
        let projEntries = null;
        if (projection) {
          projEntries = Object.entries(projection);
          sel = projEntries.map(([alias, val]) => {
            if (val && val.__col) return `"${val.name}" AS "${alias}"`;
            if (val && val.__sql) return `(${buildSqlExpr(val, params)}) AS "${alias}"`;
            return `NULL AS "${alias}"`;
          }).join(', ');
        }
        let q = `SELECT ${sel} FROM "${tbl._name}"`;
        if (_where) q += ` WHERE ${buildSqlExpr(_where, params)}`;
        if (_group.length) q += ` GROUP BY ${_group.map((c) => `"${c.name}"`).join(', ')}`;
        if (_order.length) q += ` ORDER BY ${_order.map((o) => `"${o.col.name}" ${o.__ord}`).join(', ')}`;
        if (_limit !== null) q += ` LIMIT ${_limit}`;
        if (_offset !== null) q += ` OFFSET ${_offset}`;
        const stmt = getSqlite().prepare(q);
        const rows = single ? [stmt.get(...params)].filter(Boolean) : stmt.all(...params);
        const mapped = rows.map((row) => {
          if (!projEntries) return mapRow(tbl, row);
          const out = {};
          for (const [alias, val] of projEntries) {
            out[alias] = val && val.__col ? deserializeVal(row[alias], val) : row[alias];
          }
          return out;
        });
        return single ? mapped[0] : mapped;
      };
      const chain = {
        where(w) { _where = w; return chain; },
        orderBy(...o) { _order = o; return chain; },
        groupBy(...g) { _group = g; return chain; },
        limit(n) { _limit = Number(n); return chain; },
        offset(n) { _offset = Number(n); return chain; },
        async all() { return exec(false); },
        async get() { return exec(true); },
        then(res, rej) { return Promise.resolve(exec(false)).then(res, rej); },
      };
      return chain;
    },
  };
}

function buildInsert(tbl) {
  return {
    values(input) {
      const rows = Array.isArray(input) ? input : [input];
      let _conflict = null;
      const runInsert = (wantReturn, projection = null) => {
        const retRows = [];
        for (const row of rows) {
          const cols = [];
          const placeholders = [];
          const params = [];
          for (const [prop, col] of Object.entries(tbl._cols)) {
            if (prop in row && row[prop] !== undefined) {
              cols.push(`"${col.name}"`);
              placeholders.push('?');
              params.push(serializeVal(row[prop], col));
            } else if (col._defaultFn) {
              cols.push(`"${col.name}"`);
              placeholders.push('?');
              params.push(serializeVal(col._defaultFn(), col));
            }
          }
          let q = `INSERT INTO "${tbl._name}" (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`;
          if (_conflict?.mode === 'nothing') {
            q += ' ON CONFLICT DO NOTHING';
          } else if (_conflict?.mode === 'update') {
            const tgt = Array.isArray(_conflict.target)
              ? _conflict.target.map((c) => `"${c.name}"`).join(', ')
              : `"${_conflict.target.name}"`;
            const sets = Object.entries(_conflict.set).map(([p, v]) => {
              const c = tbl._cols[p];
              if (v && v.__sql) return `"${c.name}" = ${buildSqlExpr(v, params)}`;
              params.push(serializeVal(v, c));
              return `"${c.name}" = ?`;
            });
            q += ` ON CONFLICT (${tgt}) DO UPDATE SET ${sets.join(', ')}`;
          }
          if (wantReturn) q += ' RETURNING *';
          const stmt = getSqlite().prepare(q);
          if (wantReturn) {
            const r = stmt.get(...params);
            if (r) retRows.push(mapReturningRow(tbl, r, projection));
          } else {
            stmt.run(...params);
          }
        }
        return retRows;
      };
      const chain = {
        onConflictDoNothing() { _conflict = { mode: 'nothing' }; return chain; },
        onConflictDoUpdate(cfg) { _conflict = { mode: 'update', ...cfg }; return chain; },
        async run() { runInsert(false); return { changes: rows.length }; },
        async returning(projection = null) { return runInsert(true, projection); },
        then(res, rej) { return Promise.resolve(runInsert(false)).then(res, rej); },
      };
      return chain;
    },
  };
}

function buildUpdate(tbl) {
  return {
    set(values) {
      let _where = null;
      const runUpdate = (wantReturn, projection = null) => {
        const params = [];
        const sets = [];
        for (const [prop, val] of Object.entries(values)) {
          const col = tbl._cols[prop];
          if (!col || val === undefined) continue;
          if (val && val.__sql) {
            sets.push(`"${col.name}" = ${buildSqlExpr(val, params)}`);
          } else {
            params.push(serializeVal(val, col));
            sets.push(`"${col.name}" = ?`);
          }
        }
        let q = `UPDATE "${tbl._name}" SET ${sets.join(', ')}`;
        if (_where) q += ` WHERE ${buildSqlExpr(_where, params)}`;
        if (wantReturn) q += ' RETURNING *';
        const stmt = getSqlite().prepare(q);
        if (wantReturn) {
          return stmt.all(...params).map((r) => mapReturningRow(tbl, r, projection));
        }
        return stmt.run(...params);
      };
      const chain = {
        where(w) { _where = w; return chain; },
        async run() { return runUpdate(false); },
        async returning(projection = null) { return runUpdate(true, projection); },
        then(res, rej) { return Promise.resolve(runUpdate(false)).then(res, rej); },
      };
      return chain;
    },
  };
}

function buildDelete(tbl) {
  let _where = null;
  const runDel = (wantReturn) => {
    const params = [];
    let q = `DELETE FROM "${tbl._name}"`;
    if (_where) q += ` WHERE ${buildSqlExpr(_where, params)}`;
    if (wantReturn) {
      q += ' RETURNING *';
      return getSqlite().prepare(q).all(...params).map((r) => mapRow(tbl, r));
    }
    return getSqlite().prepare(q).run(...params);
  };
  const chain = {
    where(w) { _where = w; return chain; },
    async run() { return runDel(false); },
    async returning() { return runDel(true); },
    then(res, rej) { return Promise.resolve(runDel(false)).then(res, rej); },
  };
  return chain;
}

function namedParamsToPositional(q, params) {
  if (!params || Array.isArray(params)) return { sqlStr: q, vals: params ?? [] };
  const vals = [];
  const sqlStr = q.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, key) => {
    vals.push(serializeVal(params[`:${key}`] ?? params[key]));
    return '?';
  });
  return { sqlStr, vals };
}

export const db = {
  select: (proj) => buildSelect(proj),
  insert: (tbl) => buildInsert(tbl),
  update: (tbl) => buildUpdate(tbl),
  delete: (tbl) => buildDelete(tbl),
  async $count(tbl, where) {
    const params = [];
    let q = `SELECT COUNT(*) AS cnt FROM "${tbl._name}"`;
    if (where) q += ` WHERE ${buildSqlExpr(where, params)}`;
    const row = getSqlite().prepare(q).get(...params);
    return Number(row?.cnt ?? 0);
  },
  async get(query, params) {
    if (query?.__sql) {
      const p = [];
      return getSqlite().prepare(buildSqlExpr(query, p)).get(...p);
    }
    const { sqlStr, vals } = namedParamsToPositional(query, params);
    return getSqlite().prepare(sqlStr).get(...vals);
  },
  async all(query, params) {
    if (query?.__sql) {
      const p = [];
      return getSqlite().prepare(buildSqlExpr(query, p)).all(...p);
    }
    const { sqlStr, vals } = namedParamsToPositional(query, params);
    return getSqlite().prepare(sqlStr).all(...vals);
  },
  async run(query, params) {
    if (query?.__sql) {
      const p = [];
      return getSqlite().prepare(buildSqlExpr(query, p)).run(...p);
    }
    const { sqlStr, vals } = namedParamsToPositional(query, params);
    return getSqlite().prepare(sqlStr).run(...vals);
  },
};

export const kv = {
  async get(key) { return kvStore.has(key) ? kvStore.get(key) : null; },
  async set(key, value) { kvStore.set(key, value); },
  async delete(key) { kvStore.delete(key); },
};

export const cache = {
  async get(key) {
    const e = cacheStore.get(key);
    if (!e) return null;
    if (e.exp && e.exp <= Date.now()) { cacheStore.delete(key); return null; }
    return e.val;
  },
  async set(key, val, opts = {}) {
    const ttl = Number(opts?.ttl ?? 2592000);
    cacheStore.set(key, { val, exp: Date.now() + ttl * 1000 });
    return true;
  },
  async incr(key, delta = 1, opts = {}) {
    // The SDK operation is atomic and preserves the existing key's TTL. Keep
    // this synchronous so concurrent mock callers cannot lose increments.
    if (!Number.isInteger(delta)) throw new TypeError('delta must be an integer');
    if (opts?.create === false && opts?.ttl !== undefined) {
      throw new TypeError('ttl cannot be combined with create:false');
    }
    const existing = cacheStore.get(key);
    const expired = existing && existing.exp && existing.exp <= Date.now();
    if (expired) cacheStore.delete(key);
    const current = !expired ? cacheStore.get(key) : null;
    if (!current && opts?.create === false) return null;
    const value = current ? current.val : 0;
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      const error = new Error('NOT_A_NUMBER');
      error.code = 'NOT_A_NUMBER';
      throw error;
    }
    const next = value + delta;
    if (!Number.isSafeInteger(next)) throw new RangeError('counter outside safe integer range');
    if (current) {
      current.val = next;
    } else {
      const ttl = Number(opts?.ttl ?? 2592000);
      cacheStore.set(key, { val: next, exp: Date.now() + ttl * 1000 });
    }
    return next;
  },
  async delete(key) { return cacheStore.delete(key); },
};

export const tasks = {
  async enqueue(name, input = {}, opts = {}) {
    enqueuedTasks.push({ name, input, opts });
    return { ok: true, id: `task_${enqueuedTasks.length}` };
  },
};

export const api = new Proxy({}, {
  get(_t, method) {
    return async (params = {}) => {
      apiCalls.push({ method: String(method), params });
      if (apiHandler) {
        const res = await apiHandler(String(method), params);
        if (res !== undefined) return res;
      }
      if (String(method) === 'getMe') return { id: 999999, username: 'hamchat_test_bot', first_name: 'HamChat' };
      if (String(method) === 'getFile') return { file_id: params.file_id, file_unique_id: 'uniq_' + String(params.file_id).slice(0, 8), file_size: 1234 };
      return { message_id: nextMsgId++, chat: { id: params.chat_id ?? 0 }, ok: true };
    };
  },
});

export default { api, db, kv, cache, tasks, BotApiError, EndpointError, InputFile };
