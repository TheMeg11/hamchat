import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { allowlistPhrases, dictionaryWords } from '../schema.js';
import { requireEndpointAdmin, logAudit } from '../lib/adminCore.js';
import { endpoint } from '../lib/endpoint.js';
import { getModerationDictionary, getSetting, invalidateModerationDictionary } from '../lib/config.js';
import { moderateText } from '../lib/moderation.js';

const LISTS = {
  words: { table: dictionaryWords, column: 'word', audit: 'moderation.word' },
  phrases: { table: allowlistPhrases, column: 'phrase', audit: 'moderation.phrase' },
};

export default endpoint('updateModeration', async (input, ctx) => {
  const admin = await requireEndpointAdmin(ctx, 'moderation.manage');
  const action = String(input?.action ?? '');

  // Runs the live filter against sample text without storing anything.
  if (action === 'test') {
    const [config, dictionary] = await Promise.all([getSetting('moderation'), getModerationDictionary()]);
    const res = moderateText(String(input?.text ?? '').slice(0, 1000), config, dictionary.words, dictionary.allow);
    return { ok: true, allowed: res.ok, reason: res.reason ?? null, matched: res.matched ?? null };
  }

  const list = Object.hasOwn(LISTS, String(input?.list)) ? LISTS[input.list] : null;
  if (!list) throw new EndpointError('Unknown list', { code: 'INVALID_LIST' });

  if (action === 'add') {
    // Accepts several entries, one per line.
    const values = [...new Set(String(input?.value ?? '').split('\n').map((v) => v.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean))];
    if (!values.length || values.length > 100 || values.some((v) => v.length < 2 || v.length > 64)) {
      throw new EndpointError('Entries must be 2–64 characters, at most 100 lines', { code: 'INVALID_ENTRY' });
    }
    let added = 0;
    for (const value of values) {
      const row = await db.insert(list.table).values({ [list.column]: value }).onConflictDoNothing({ target: list.table[list.column] }).returning({ id: list.table.id });
      added += row.length;
    }
    await invalidateModerationDictionary();
    await logAudit(admin.tgId, admin.role, `${list.audit}_added`, null, null, { values: values.slice(0, 20), added });
    return { ok: true, added, skipped: values.length - added };
  }

  if (action === 'remove') {
    const removed = await db.delete(list.table).where(eq(list.table.id, Number(input?.id))).returning();
    if (!removed.length) throw new EndpointError('Entry not found', { code: 'NOT_FOUND' });
    await invalidateModerationDictionary();
    await logAudit(admin.tgId, admin.role, `${list.audit}_removed`, null, null, { value: removed[0][list.column] });
    return { ok: true };
  }
  throw new EndpointError('Unsupported action', { code: 'INVALID_ACTION' });
});
