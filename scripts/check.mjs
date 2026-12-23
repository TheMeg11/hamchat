// Static & contract validator for HamChat Telegram Serverless (no network required).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const TGCLOUD = path.join(ROOT, 'tgcloud');
const WEBAPP = path.join(ROOT, 'webapp');

const ALLOWED_HANDLERS = new Set([
  'message', 'edited_message', 'channel_post', 'edited_channel_post',
  'business_connection', 'business_message', 'edited_business_message',
  'deleted_business_messages', 'message_reaction', 'message_reaction_count',
  'inline_query', 'chosen_inline_result', 'callback_query', 'shipping_query',
  'pre_checkout_query', 'purchased_paid_media', 'poll', 'poll_answer',
  'my_chat_member', 'chat_member', 'chat_join_request', 'chat_boost',
  'removed_chat_boost',
]);

const ALLOWED_SDK = new Set(['sdk', 'sdk/db', 'sdk/api', 'sdk/kv', 'sdk/cache', 'sdk/tasks']);
const FORBIDDEN_PATTERNS = [
  { name: 'process.env', re: /\bprocess\.env\b/ },
  { name: 'node: import', re: /from\s+['"]node:/ },
  { name: 'require()', re: /\brequire\s*\(/ },
  { name: 'setTimeout/setInterval', re: /\bset(?:Timeout|Interval)\s*\(/ },
  { name: 'Bale API reference', re: /\btapi\.bale\.ai\b|\bbale_id\b|\bBALE_TOKEN\b/i },
  { name: 'Railway reference', re: /\bRAILWAY_[A-Z_]+\b|\brailway\.app\b/i },
  { name: 'foreignKey/.references', re: /\.references\s*\(|\bforeignKey\s*\(/ },
];

const errors = [];
const warnings = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

// 1) Parse tgcloud.jsonc (strip comments)
const jsoncPath = path.join(ROOT, 'tgcloud.jsonc');
let config = null;
try {
  const raw = fs.readFileSync(jsoncPath, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  config = JSON.parse(raw);
} catch (e) {
  errors.push(`tgcloud.jsonc parse error: ${e.message}`);
}

if (config?.schedules) {
  for (const [name, sched] of Object.entries(config.schedules)) {
    const taskFile = path.join(TGCLOUD, 'tasks', `${sched.task}.js`);
    if (!fs.existsSync(taskFile)) {
      errors.push(`Schedule "${name}" points to missing task file: ${path.relative(ROOT, taskFile)}`);
    }
    const fields = String(sched.cron ?? '').trim().split(/\s+/);
    if (fields.length !== 5) {
      errors.push(`Schedule "${name}" cron must have 5 fields (got ${fields.length}): ${sched.cron}`);
    }
  }
}

// 2) Validate handlers are flat & valid update types
const handlersDir = path.join(TGCLOUD, 'handlers');
if (fs.existsSync(handlersDir)) {
  for (const ent of fs.readdirSync(handlersDir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      errors.push(`tgcloud/handlers/ must be flat; found directory: ${ent.name}`);
      continue;
    }
    if (!ent.name.endsWith('.js')) continue;
    const base = ent.name.slice(0, -3);
    if (!ALLOWED_HANDLERS.has(base)) {
      errors.push(`Invalid Telegram update handler name: ${ent.name}`);
    }
  }
}

// 3) Check every JS file inside tgcloud/
const files = walk(TGCLOUD).filter((f) => f.endsWith('.js'));
let maxBytes = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, 'utf8');
  const bytes = Buffer.byteLength(src, 'utf8');
  if (bytes > maxBytes) maxBytes = bytes;
  if (bytes > 1024 * 1024) {
    errors.push(`Module exceeds 1 MiB limit (${bytes} B): ${rel}`);
  }

  // Syntax check using Node itself
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    errors.push(`Syntax error in ${rel}: ${e.stderr?.toString() || e.message}`);
  }

  // Forbidden platform constructs (scan code without comments)
  const codeOnly = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
  for (const pat of FORBIDDEN_PATTERNS) {
    if (pat.re.test(codeOnly)) {
      errors.push(`Forbidden ${pat.name} in ${rel}`);
    }
  }

  // Import validation (relative .js or allowed sdk/* only)
  const importRe = /\b(?:from|import)\s*\(?['"]([^'"]+)['"]\)?/g;
  let m;
  while ((m = importRe.exec(src)) !== null) {
    const spec = m[1];
    if (ALLOWED_SDK.has(spec)) continue;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      if (!spec.endsWith('.js')) {
        errors.push(`Relative import missing .js extension in ${rel}: ${spec}`);
        continue;
      }
      const target = path.resolve(path.dirname(file), spec);
      if (!fs.existsSync(target)) {
        errors.push(`Broken relative import in ${rel}: ${spec}`);
      }
    } else if (!spec.startsWith('http')) {
      errors.push(`Disallowed bare/npm import in ${rel}: ${spec}`);
    }
  }
}

// 4) Validate static webapp files
const webappFiles = walk(WEBAPP);
if (!fs.existsSync(path.join(WEBAPP, 'index.html'))) {
  errors.push('Missing webapp/index.html');
}
for (const file of webappFiles.filter((f) => f.endsWith('.js'))) {
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    errors.push(`Syntax error in ${rel}: ${e.stderr?.toString() || e.message}`);
  }
  for (const [, spec] of src.matchAll(/(?:from|import)\s*\(?['"](\.{1,2}\/[^'"]+)['"]/g)) {
    if (!fs.existsSync(path.resolve(path.dirname(file), spec))) errors.push(`Broken relative import in ${rel}: ${spec}`);
  }
  for (const [, name] of src.matchAll(/callEndpoint\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
    if (!fs.existsSync(path.join(TGCLOUD, 'endpoints', `${name}.js`))) errors.push(`${rel} calls missing endpoint: ${name}`);
  }
}

// 5) Every text exists in three languages, and every literal tr() key exists.
const importLib = (name) => import(`file://${path.join(TGCLOUD, 'lib', name)}`);
const texts = { ...(await importLib('i18nData.js')).STRINGS, ...(await importLib('i18nFlows.js')).FLOW_STRINGS };
for (const [k, v] of Object.entries(texts)) {
  for (const lang of ['fa', 'en', 'ru']) {
    if (!v?.[lang] || typeof v[lang] !== 'string') errors.push(`i18n key "${k}" missing "${lang}" translation`);
  }
}
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  for (const [, key] of src.matchAll(/\b(?:tr\s*\([^,]+,|t\(|say\(user,)\s*'([A-Za-z0-9_]+)'/g)) {
    if (!(key in texts)) errors.push(`Missing i18n key "${key}" referenced in ${path.relative(ROOT, file)}`);
  }
}

// 6) Named imports must exist in the module they come from: a missing one only
// shows up when that line runs, which is how /support once broke unnoticed.
const exportsOf = new Map();
function exportedNames(file) {
  if (!exportsOf.has(file)) {
    const src = fs.readFileSync(file, 'utf8');
    const names = new Set([...src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]));
    for (const [, list] of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
      for (const item of list.split(',')) if (item.trim()) names.add(item.trim().split(/\s+as\s+/).at(-1));
    }
    exportsOf.set(file, names);
  }
  return exportsOf.get(file);
}
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  for (const [, list, spec] of src.matchAll(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)'/gm)) {
    for (const item of list.split(',').map((x) => x.trim()).filter(Boolean)) {
      const [name] = item.split(/\s+as\s+/);
      const target = spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : null;
      if (target && fs.existsSync(target) && !exportedNames(target).has(name)) {
        errors.push(`${path.relative(ROOT, file)} imports "${name}", which ${spec} does not export`);
      }
    }
  }
}

// 7) The audit log is append-only. Only the removal of a deleted member's own
// details may touch earlier rows.
for (const file of files) {
  if (path.basename(file) === 'deletion.js') continue;
  if (/\.(update|delete)\(auditLogs\)|(UPDATE|DELETE FROM)\s+audit_logs/i.test(fs.readFileSync(file, 'utf8'))) {
    errors.push(`${path.relative(ROOT, file)} changes or removes audit log rows`);
  }
}
// 8) Every endpoint reports its failures.
for (const file of files.filter((f) => path.basename(path.dirname(f)) === 'endpoints')) {
  const name = path.basename(file, '.js');
  if (!fs.readFileSync(file, 'utf8').includes(`export default endpoint('${name}',`)) errors.push(`endpoints/${name}.js is not wrapped in endpoint()`);
}

console.log(`Checked ${files.length} tgcloud modules (largest ${(maxBytes / 1024).toFixed(1)} KiB), ${webappFiles.length} webapp files.`);
if (warnings.length) {
  console.warn('Warnings:\n' + warnings.map((w) => `  - ${w}`).join('\n'));
}
if (errors.length) {
  console.error('Errors:\n' + errors.map((e) => `  - ${e}`).join('\n'));
  process.exit(1);
}
console.log('✅ All Telegram Serverless static checks passed!');
