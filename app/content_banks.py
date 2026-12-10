"""Question/scenario bank loader (data files under ``app/data/banks``).

The banks are generated offline by ``scripts/gen_content_banks.py`` and hold
at least 1,001 distinct source entries per bank in fa/en/ru.  This module is
the single runtime access point: it memory-maps nothing, loads each JSON once
and serves immutable entry lists.

Question-cycle rule (Ask a Question): a chat never sees the same bank entry
twice until every entry has been used; ``ChatQuestionLog`` persists the cycle
so restarts and duplicate callbacks cannot corrupt it.
"""
from __future__ import annotations

import json
import random
from functools import lru_cache
from pathlib import Path
from typing import Optional

from sqlalchemy import delete, func, select

from . import db

DATA_DIR = Path(__file__).resolve().parent / "data" / "banks"
BANKS = ("compat", "askq", "coop", "truthdare", "guess", "common", "mood")

# Fixed mood palette for the My-Mood game (the situation prompts come from the
# mood bank; this palette is the answer set shown to both participants).
MOOD_PALETTE = [
    {"fa": "😊 شاد", "en": "😊 Happy", "ru": "😊 Радостно"},
    {"fa": "😌 آروم", "en": "😌 Calm", "ru": "😌 Спокойно"},
    {"fa": "🤩 هیجان‌زده", "en": "🤩 Excited", "ru": "🤩 В восторге"},
    {"fa": "😔 دلتنگ", "en": "😔 Melancholic", "ru": "😔 Тоскливо"},
    {"fa": "😐 خنثی", "en": "😐 Neutral", "ru": "😐 Равнодушно"},
    {"fa": "😴 خواب‌آلود", "en": "😴 Sleepy", "ru": "😴 Сонно"},
    {"fa": "🥰 عاشق", "en": "🥰 Loving", "ru": "🥰 Влюблённо"},
    {"fa": "😤 کمی عصبانی", "en": "😤 Irritated", "ru": "😤 Раздражённо"},
]


@lru_cache(maxsize=None)
def load(bank: str) -> dict:
    if bank not in BANKS:
        raise KeyError(bank)
    with (DATA_DIR / f"{bank}.json").open(encoding="utf-8") as fh:
        return json.load(fh)


def entries(bank: str) -> list[dict]:
    return load(bank)["entries"]


def entry(bank: str, qid: int) -> dict:
    return entries(bank)[qid]


def count(bank: str) -> int:
    return len(entries(bank))


def text(e: dict, lang: str) -> str:
    return e.get(lang) or e["fa"]


def options(e: dict, lang: str) -> list[str]:
    return [(o.get(lang) or o["fa"]) for o in (e.get("options") or [])]


async def pick_fresh(session, chat_id: int, bank: str) -> Optional[dict]:
    """One unused bank entry for this chat; resets the cycle when exhausted.

    Concurrent taps are serialised by the unique constraint on
    (chat_id, bank, qid): a duplicate insert loses and the loser retries, so a
    single tap can never produce two different question rows.
    """
    from sqlalchemy.exc import IntegrityError

    entries_all = entries(bank)
    for _ in range(3):
        used = set((await session.execute(
            select(db.ChatQuestionLog.qid).where(
                db.ChatQuestionLog.chat_id == chat_id,
                db.ChatQuestionLog.bank == bank))).scalars())
        fresh = [e for e in entries_all if e["id"] not in used]
        if not fresh:
            # Cycle exhausted: start over (per the spec: reset only when needed).
            await session.execute(delete(db.ChatQuestionLog).where(
                db.ChatQuestionLog.chat_id == chat_id,
                db.ChatQuestionLog.bank == bank))
            await session.flush()
            fresh = list(entries_all)
        pick = random.choice(fresh)
        try:
            async with session.begin_nested():
                session.add(db.ChatQuestionLog(
                    chat_id=chat_id, bank=bank, qid=pick["id"]))
                await session.flush()
            return pick
        except IntegrityError:
            continue
    return None


def validate_bank(bank: str) -> dict:
    """Programmatic bank validation (also exercised by the test-suite)."""
    import re
    import unicodedata

    def norm(s: str) -> str:
        s = unicodedata.normalize("NFKC", s or "").replace("\u200c", " ")
        return re.sub(r"\s+", " ", s).strip().casefold()

    rows = entries(bank)
    seen: set[str] = set()
    blank = malformed = 0
    for e in rows:
        ok = True
        for loc in ("fa", "en", "ru"):
            if not (e.get(loc) or "").strip():
                blank += 1
                ok = False
        if bank == "guess":
            if not (e.get("answer", {}).get("fa") or "").strip():
                malformed += 1
                ok = False
            for loc in ("fa", "en", "ru"):
                cl = (e.get("clues") or {}).get(loc)
                if not isinstance(cl, list) or len(cl) < 2 or not all(
                        (c or "").strip() for c in cl):
                    malformed += 1
                    ok = False
        elif "options" in e and not 2 <= len(e["options"]) <= 6:
            malformed += 1
            ok = False
        if bank == "truthdare" and e.get("type") not in ("truth", "dare"):
            malformed += 1
            ok = False
        if ok:
            key = norm(e["fa"])
            if key in seen:
                malformed += 1
            seen.add(key)
    return {
        "bank": bank,
        "total": len(rows),
        "unique_source": len(seen),
        "blank": blank,
        "malformed": malformed,
        "ok": len(rows) >= 1001 and not blank and not malformed,
    }
