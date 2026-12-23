// Durable multiplayer chat games with stale-move version protection:
// - Tic-tac-toe (ttt)
// - Compatibility test (compat: 5 random questions, independent answers, % match)
// - Would You Rather (wyr: one question, both answer, then both see the answers)
// - Icebreaker / Truth-or-Dare / Co-op prompts
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { WYR } from './banks/wyr.js';
import { socialGames, users, wyrAnswers } from '../schema.js';
import { pickRandomCompatQuestions, getCompatQuestion, pickIcebreaker, pickTruthDare, pickCoopPrompt } from './contentBanks.js';
import { sendText, editText } from './outbox.js';
import { inline, btn } from './keyboards.js';
import { tr } from './i18n.js';
import { digits, escapeHtml, nowDate } from './text.js';

const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

function checkTttWinner(board) {
  for (const [a, b, c] of WIN_LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  }
  return board.every(Boolean) ? 'draw' : null;
}

function renderTttBoard(game, viewer) {
  const viewerId = viewer.id;
  const lang = viewer.language;
  const board = game.state?.board ?? Array(9).fill('');
  const myMark = game.initiatorId === viewerId ? '❌' : '⭕';
  const rows = [];
  for (let r = 0; r < 3; r++) {
    const row = [];
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const cell = board[idx];
      const label = cell === 'X' ? '❌' : cell === 'O' ? '⭕' : '⬜';
      row.push(btn(label, `ttt:${game.id}:${game.version}:${idx}`));
    }
    rows.push(row);
  }
  const status = game.status === 'finished'
    ? tr(lang, game.result === 'draw' ? 'ttt_draw' : game.result === (game.initiatorId === viewerId ? 'X' : 'O') ? 'ttt_won' : 'ttt_lost')
    : (game.turnUserId === viewerId ? tr(lang, 'ttt_your_turn', { mark: myMark }) : tr(lang, 'not_your_turn'));
  return { text: `<b>${tr(lang, 'game_ttt')}</b>\n${status}`, reply_markup: inline(rows) };
}

export async function startTttGame(chat, initiatorId, opponentId) {
  const [game] = await db.insert(socialGames).values({
    chatId: chat.id,
    kind: 'ttt',
    status: 'active',
    initiatorId: Number(initiatorId),
    opponentId: Number(opponentId),
    turnUserId: Number(initiatorId),
    version: 0,
    state: { board: Array(9).fill('') },
  }).returning();

  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, game.initiatorId)).get(),
    db.select().from(users).where(eq(users.id, game.opponentId)).get(),
  ]);
  const send = async (viewer) => {
    if (!viewer) return null;
    const board = renderTttBoard(game, viewer);
    return await sendText(viewer.tgId, board.text, { parse_mode: 'HTML', reply_markup: board.reply_markup });
  };
  const mA = await send(uA);
  const mB = await send(uB);
  await db.update(socialGames)
    .set({ msgA: mA?.message?.message_id ?? null, msgB: mB?.message?.message_id ?? null })
    .where(eq(socialGames.id, game.id))
    .run();
  return game;
}

export async function playTttMove(user, gameId, expectedVersion, cellIdx) {
  const idx = Number(cellIdx);
  if (!Number.isInteger(idx) || idx < 0 || idx > 8) return { ok: false, reason: 'BAD_CELL' };
  const game = await db.select().from(socialGames).where(eq(socialGames.id, Number(gameId))).get();
  if (!game || game.kind !== 'ttt' || game.status !== 'active') return { ok: false, reason: 'GAME_OVER' };
  if (game.version !== Number(expectedVersion)) return { ok: false, reason: 'STALE_MOVE' };
  if (game.turnUserId !== user.id) return { ok: false, reason: 'NOT_YOUR_TURN' };

  const board = [...(game.state?.board ?? Array(9).fill(''))];
  if (board[idx]) return { ok: false, reason: 'CELL_TAKEN' };
  const mark = game.initiatorId === user.id ? 'X' : 'O';
  board[idx] = mark;
  const winner = checkTttWinner(board);
  const nextTurn = winner ? null : (game.initiatorId === user.id ? game.opponentId : game.initiatorId);

  const updated = await db.update(socialGames)
    .set({
      state: { board },
      turnUserId: nextTurn,
      status: winner ? 'finished' : 'active',
      result: winner,
      version: sql`${socialGames.version} + 1`,
      updatedAt: nowDate(),
    })
    .where(and(eq(socialGames.id, game.id), eq(socialGames.version, game.version), eq(socialGames.status, 'active')))
    .returning();
  if (!updated.length) return { ok: false, reason: 'STALE_MOVE' };

  const next = updated[0];
  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, next.initiatorId)).get(),
    db.select().from(users).where(eq(users.id, next.opponentId)).get(),
  ]);
  if (uA && next.msgA) {
    const rA = renderTttBoard(next, uA);
    await editText(uA.tgId, next.msgA, rA.text, { parse_mode: 'HTML', reply_markup: rA.reply_markup });
  }
  if (uB && next.msgB) {
    const rB = renderTttBoard(next, uB);
    await editText(uB.tgId, next.msgB, rB.text, { parse_mode: 'HTML', reply_markup: rB.reply_markup });
  }
  return { ok: true, game: next, winner };
}

function renderCompatQuestion(game, user, qIndex) {
  const qIds = game.state?.questionIds ?? [];
  const q = getCompatQuestion(qIds[qIndex]);
  if (!q) return null;
  const lang = user.language || 'fa';
  const text = `<b>${tr(lang, 'game_compat')} (${digits(lang, `${qIndex + 1}/${qIds.length}`)})</b>\n\n${escapeHtml(q.q[lang] ?? q.q.fa)}`;
  const rows = q.options.map((opt, idx) => [btn(opt[lang] ?? opt.fa, `cmp:${game.id}:${qIndex}:${idx}`)]);
  return { text, reply_markup: inline(rows) };
}

export async function startCompatGame(chat, initiatorId, opponentId) {
  const qs = pickRandomCompatQuestions(5);
  const [game] = await db.insert(socialGames).values({
    chatId: chat.id,
    kind: 'compat',
    status: 'active',
    initiatorId: Number(initiatorId),
    opponentId: Number(opponentId),
    version: 0,
    state: {
      questionIds: qs.map((q) => q.id),
      answersA: {},
      answersB: {},
    },
  }).returning();

  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, game.initiatorId)).get(),
    db.select().from(users).where(eq(users.id, game.opponentId)).get(),
  ]);
  if (uA) {
    const r = renderCompatQuestion(game, uA, 0);
    await sendText(uA.tgId, r.text, { parse_mode: 'HTML', reply_markup: r.reply_markup });
  }
  if (uB) {
    const r = renderCompatQuestion(game, uB, 0);
    await sendText(uB.tgId, r.text, { parse_mode: 'HTML', reply_markup: r.reply_markup });
  }
  return game;
}

const option = (q, index, lang) => q?.options?.[index]?.[lang] ?? q?.options?.[index]?.fa ?? '—';

export async function answerCompatQuestion(user, gameId, qIndex, optionIdx, tries = 3) {
  const game = await db.select().from(socialGames).where(eq(socialGames.id, Number(gameId))).get();
  if (!game || game.kind !== 'compat' || game.status !== 'active') return { ok: false, reason: 'GAME_OVER' };
  const isA = game.initiatorId === user.id;
  if (!isA && game.opponentId !== user.id) return { ok: false, reason: 'NOT_PARTICIPANT' };

  const state = JSON.parse(JSON.stringify(game.state ?? {}));
  const key = isA ? 'answersA' : 'answersB';
  state[key] = state[key] ?? {};
  state[key][String(qIndex)] = Number(optionIdx);

  const total = (state.questionIds ?? []).length;
  const doneA = Object.keys(state.answersA ?? {}).length >= total;
  const doneB = Object.keys(state.answersB ?? {}).length >= total;
  const bothDone = doneA && doneB;

  let pct = 0;
  if (bothDone) {
    let match = 0;
    for (let i = 0; i < total; i++) {
      if (state.answersA[String(i)] === state.answersB[String(i)]) match++;
    }
    pct = Math.round((match / Math.max(1, total)) * 100);
  }

  // Both players may answer in the same moment; only the latest version is written.
  const saved = await db.update(socialGames)
    .set({
      state,
      status: bothDone ? 'finished' : 'active',
      result: bothDone ? `${pct}%` : null,
      version: sql`${socialGames.version} + 1`,
      updatedAt: nowDate(),
    })
    .where(and(eq(socialGames.id, game.id), eq(socialGames.version, game.version), eq(socialGames.status, 'active')))
    .returning();
  if (!saved.length) return tries > 0 ? await answerCompatQuestion(user, gameId, qIndex, optionIdx, tries - 1) : { ok: false, reason: 'GAME_OVER' };

  if (bothDone) {
    const [uA, uB] = await Promise.all([
      db.select().from(users).where(eq(users.id, game.initiatorId)).get(),
      db.select().from(users).where(eq(users.id, game.opponentId)).get(),
    ]);
    for (const u of [uA, uB]) {
      if (!u) continue;
      const lines = (state.questionIds ?? []).map((qid, i) => {
        const q = getCompatQuestion(qid);
        const aOpt = option(q, state.answersA[String(i)], u.language);
        const bOpt = option(q, state.answersB[String(i)], u.language);
        const [mine, theirs] = u.id === game.initiatorId ? [aOpt, bOpt] : [bOpt, aOpt];
        return `${aOpt === bOpt ? '✅' : '▫️'} ${escapeHtml(q?.q?.[u.language] ?? q?.q?.fa ?? '')}\n${tr(u.language, 'compat_line', { mine: escapeHtml(mine), theirs: escapeHtml(theirs) })}`;
      }).join('\n\n');
      await sendText(
        u.tgId,
        `${tr(u.language, 'compat_result', { pct })}\n\n${lines}`,
        { parse_mode: 'HTML' },
      );
    }
    return { ok: true, finished: true, pct };
  }

  const nextIndex = Number(qIndex) + 1;
  if (nextIndex < total) {
    return { ok: true, finished: false, next: renderCompatQuestion({ ...game, state }, user, nextIndex) };
  }
  return { ok: true, finished: false, waiting: true };
}

// Both partners get the same prompt, each in their own language when it exists.
export async function sendPromptGame(chat, kind) {
  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, chat.userAId)).get(),
    db.select().from(users).where(eq(users.id, chat.userBId)).get(),
  ]);
  const pick = kind === 'truthdare' ? pickTruthDare : kind === 'coop' ? pickCoopPrompt : pickIcebreaker;
  const title = kind === 'truthdare' || kind === 'coop' ? `game_${kind}` : 'game_icebreaker';
  const shared = uA?.language === uB?.language ? pick(uA?.language ?? 'fa') : null;
  for (const u of [uA, uB]) {
    if (u && !u.botBlocked) await sendText(u.tgId, `<b>${tr(u.language, title)}</b>\n${escapeHtml(shared ?? pick(u.language))}`, { parse_mode: 'HTML' });
  }
}

// ---- Would You Rather ----
const LANG_INDEX = { fa: 0, en: 1, ru: 2 };
const wyrOption = (questionId, side, lang) => WYR[questionId][side === 'a' ? 0 : 1][LANG_INDEX[lang] ?? 0];
const playersOf = (game) => Promise.all([game.initiatorId, game.opponentId].map((id) => db.select().from(users).where(eq(users.id, id)).get()));

// A question neither of them has answered; when they know them all, any one.
async function pickWyrQuestion(a, b) {
  const rows = await db.all('SELECT DISTINCT question_id AS id FROM wyr_answers WHERE user_id = :a OR user_id = :b', { ':a': a, ':b': b });
  const known = new Set(rows.map((row) => Number(row.id)));
  const fresh = WYR.map((_, i) => i).filter((i) => !known.has(i));
  const pool = fresh.length ? fresh : WYR.map((_, i) => i);
  return pool[Math.floor(Math.random() * pool.length)];
}

export async function startWyrGame(chat, initiatorId, opponentId) {
  // A new question closes the one still open, so there is never a pile of them.
  await db.update(socialGames).set({ status: 'cancelled', updatedAt: nowDate() })
    .where(and(eq(socialGames.chatId, chat.id), eq(socialGames.kind, 'wyr'), eq(socialGames.status, 'active'))).run();
  const questionId = await pickWyrQuestion(Number(initiatorId), Number(opponentId));
  const [game] = await db.insert(socialGames).values({
    chatId: chat.id, kind: 'wyr', status: 'active', initiatorId: Number(initiatorId), opponentId: Number(opponentId), state: { questionId },
  }).returning();
  for (const user of await playersOf(game)) {
    if (!user || user.botBlocked) continue;
    const lang = user.language;
    await sendText(user.tgId, `<b>${tr(lang, 'game_wyr')}</b>\n${tr(lang, 'wyr_ask')}`, { parse_mode: 'HTML', reply_markup: inline(
      ['a', 'b'].map((side) => [btn(wyrOption(questionId, side, lang), `wyr:${game.id}:${side}`)]),
    ) });
  }
  return game;
}

// The other person's answer is told only when both have chosen, and a choice
// cannot be changed after that person's answer is known.
export async function answerWyr(user, gameId, side) {
  const game = await db.select().from(socialGames).where(eq(socialGames.id, Number(gameId))).get();
  if (!game || game.kind !== 'wyr' || !['a', 'b'].includes(side)) return { ok: false, reason: 'GAME_OVER' };
  if (game.initiatorId !== user.id && game.opponentId !== user.id) return { ok: false, reason: 'NOT_PARTICIPANT' };
  const slot = game.initiatorId === user.id ? 'a' : 'b';
  // One statement: both may tap in the same moment, and the last one finishes.
  const [saved] = await db.all(sql`UPDATE social_games SET version = version + 1, updated_at = unixepoch(),
      state = json_set(state, ${`$.${slot}`}, ${side}),
      status = CASE WHEN json_extract(state, ${`$.${slot === 'a' ? 'b' : 'a'}`}) IS NULL THEN 'active' ELSE 'finished' END
    WHERE id = ${game.id} AND status = 'active' AND json_extract(state, ${`$.${slot}`}) IS NULL RETURNING status, state`);
  if (!saved) return { ok: false, reason: game.status === 'active' ? 'ALREADY_ANSWERED' : 'GAME_OVER' };
  const { questionId } = game.state;
  // The first answer to a question counts for the statistics.
  await db.insert(wyrAnswers).values({ userId: user.id, questionId, choice: side }).onConflictDoNothing().run();
  const choice = wyrOption(questionId, side, user.language);
  if (saved.status !== 'finished') return { ok: true, finished: false, choice };

  const answers = typeof saved.state === 'string' ? JSON.parse(saved.state) : saved.state;
  const stats = await wyrShare(questionId);
  const [first, second] = await playersOf(game);
  for (const [person, mine, theirs] of [[first, answers.a, answers.b], [second, answers.b, answers.a]]) {
    if (!person || person.botBlocked) continue;
    const lang = person.language;
    await sendText(person.tgId, [
      `<b>${tr(lang, mine === theirs ? 'wyr_same' : 'wyr_different')}</b>`,
      tr(lang, 'compat_line', { mine: escapeHtml(wyrOption(questionId, mine, lang)), theirs: escapeHtml(wyrOption(questionId, theirs, lang)) }),
      stats ? tr(lang, 'wyr_share', { pct: digits(lang, stats[mine]) }) : '',
    ].filter(Boolean).join('\n'), { parse_mode: 'HTML', reply_markup: inline([[btn(tr(lang, 'btn_wyr_next'), `cgame:wyr:${game.chatId}`)]]) });
  }
  return { ok: true, finished: true, choice };
}

// Percentages say something, and give nobody away, only with enough answers.
const WYR_MIN_ANSWERS = 20;
async function wyrShare(questionId) {
  const row = await db.get('SELECT COUNT(*) AS n, SUM(choice = \'a\') AS a FROM wyr_answers WHERE question_id = :q', { ':q': questionId });
  if (Number(row?.n ?? 0) < WYR_MIN_ANSWERS) return null;
  const a = Math.round((Number(row.a) / Number(row.n)) * 100);
  return { a, b: 100 - a };
}
