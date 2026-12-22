// Durable multiplayer chat games with stale-move version protection:
// - Tic-tac-toe (ttt)
// - Compatibility test (compat: 5 random questions, independent answers, % match)
// - Icebreaker / Would-You-Rather / Truth-or-Dare / Co-op prompts
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { socialGames, users } from '../schema.js';
import { pickRandomCompatQuestions, getCompatQuestion, pickIcebreaker, pickTruthDare, pickCoopPrompt } from './contentBanks.js';
import { sendText, editText } from './outbox.js';
import { inline, btn } from './keyboards.js';
import { escapeHtml, nowDate } from './text.js';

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

function renderTttBoard(game, viewerId) {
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
    ? (game.result === 'draw' ? '🤝 مساوی!' : game.result === (game.initiatorId === viewerId ? 'X' : 'O') ? '🎉 برنده شدی!' : '😅 باختی!')
    : (game.turnUserId === viewerId ? `🎯 نوبت توئه (${myMark})` : '⏳ منتظر حرکت همچتت...');
  return { text: `🎮 <b>دوز (Tic-Tac-Toe)</b>\n${status}`, reply_markup: inline(rows) };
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
  const rA = renderTttBoard(game, game.initiatorId);
  const rB = renderTttBoard(game, game.opponentId);
  const mA = uA ? await sendText(uA.tgId, rA.text, { parse_mode: 'HTML', reply_markup: rA.reply_markup }) : null;
  const mB = uB ? await sendText(uB.tgId, rB.text, { parse_mode: 'HTML', reply_markup: rB.reply_markup }) : null;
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
    .where(and(eq(socialGames.id, game.id), eq(socialGames.version, game.version)))
    .returning();
  if (!updated.length) return { ok: false, reason: 'STALE_MOVE' };

  const next = updated[0];
  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, next.initiatorId)).get(),
    db.select().from(users).where(eq(users.id, next.opponentId)).get(),
  ]);
  if (uA && next.msgA) {
    const rA = renderTttBoard(next, next.initiatorId);
    await editText(uA.tgId, next.msgA, rA.text, { parse_mode: 'HTML', reply_markup: rA.reply_markup });
  }
  if (uB && next.msgB) {
    const rB = renderTttBoard(next, next.opponentId);
    await editText(uB.tgId, next.msgB, rB.text, { parse_mode: 'HTML', reply_markup: rB.reply_markup });
  }
  return { ok: true, game: next, winner };
}

function renderCompatQuestion(game, user, qIndex) {
  const qIds = game.state?.questionIds ?? [];
  const q = getCompatQuestion(qIds[qIndex]);
  if (!q) return null;
  const lang = user.language || 'fa';
  const text = `💞 <b>تست تفاهم (${qIndex + 1}/${qIds.length})</b>\n\n${escapeHtml(q.q[lang] ?? q.q.fa)}`;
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

export async function answerCompatQuestion(user, gameId, qIndex, optionIdx) {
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

  await db.update(socialGames)
    .set({
      state,
      status: bothDone ? 'finished' : 'active',
      result: bothDone ? `${pct}%` : null,
      version: sql`${socialGames.version} + 1`,
      updatedAt: nowDate(),
    })
    .where(eq(socialGames.id, game.id))
    .run();

  if (bothDone) {
    const [uA, uB] = await Promise.all([
      db.select().from(users).where(eq(users.id, game.initiatorId)).get(),
      db.select().from(users).where(eq(users.id, game.opponentId)).get(),
    ]);
    for (const u of [uA, uB]) {
      if (!u) continue;
      const lines = (state.questionIds ?? []).map((qid, i) => {
        const q = getCompatQuestion(qid);
        const aOpt = q?.options?.[state.answersA[String(i)]]?.[u.language] ?? '—';
        const bOpt = q?.options?.[state.answersB[String(i)]]?.[u.language] ?? '—';
        return `${i + 1}. ${q?.q?.[u.language] ?? ''}\n   ${aOpt}  |  ${bOpt}`;
      }).join('\n');
      await sendText(
        u.tgId,
        `💞 <b>نتیجه تست تفاهم: شما ${pct}٪ تفاهم دارید!</b>\n\n${lines}`,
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

export async function sendPromptGame(chat, kind, lang = 'fa') {
  const [uA, uB] = await Promise.all([
    db.select().from(users).where(eq(users.id, chat.userAId)).get(),
    db.select().from(users).where(eq(users.id, chat.userBId)).get(),
  ]);
  const text = kind === 'truthdare'
    ? `🎯 <b>جرأت یا حقیقت:</b>\n${escapeHtml(pickTruthDare(lang))}`
    : kind === 'coop'
      ? `🤝 <b>چالش همکاری:</b>\n${escapeHtml(pickCoopPrompt(lang))}`
      : `💡 <b>سوال یخ‌شکن:</b>\n${escapeHtml(pickIcebreaker(lang))}`;
  for (const u of [uA, uB]) {
    if (u && !u.botBlocked) await sendText(u.tgId, text, { parse_mode: 'HTML' });
  }
}
