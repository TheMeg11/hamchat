#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Compose and validate the app question/scenario banks (run offline).

Usage:  python scripts/gen_content_banks.py

Writes ``app/data/banks/*.json``.  Every bank holds >= 1001 unique source
entries (translations never counted separately), no blank/malformed rows, no
duplicates after NFKC+ZWNJ-insensitive normalisation, and fa/en/ru for each
entry.  The generator is deterministic: re-running produces identical files.

Composition rule: each entry combines one handcrafted question frame with one
distinct concept from the shared lexicon, so consecutive entries ask about
genuinely different things — never a rewording of the same question.
"""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from bankgen import frames as F  # noqa: E402
from bankgen.guess_words import ALL_WORDS  # noqa: E402
from bankgen.lexicon import ACTIVITIES, SITUATIONS, TOPICS  # noqa: E402

OUT = ROOT / "app" / "data" / "banks"
MIN_ENTRIES = 1001
LOCALES = ("fa", "en", "ru")

# Content-safety guardrails for a general audience (spec section 14).
_BLOCKED = re.compile(
    r"(\b(?:suicide|self-harm|kill yourself|sexual|porn|nude|rape|heroin|"
    r"cocaine|selfie nude)\b|اعدام|تجاوز|خودکشی|سکس|پورن|"
    r"наркотик|самоубийств|изнасилован)",
    re.IGNORECASE,
)


def norm(s: str) -> str:
    """Unicode normalisation for duplicate detection (incl. Persian ZWNJ)."""
    s = unicodedata.normalize("NFKC", s or "")
    s = s.replace("\u200c", " ").replace("\u200d", " ")
    s = re.sub(r"\s+", " ", s).strip().casefold()
    return s


def validate(bank: str, entries: list[dict], text_keys=LOCALES) -> None:
    assert len(entries) >= MIN_ENTRIES, f"{bank}: only {len(entries)} entries"
    seen: dict[str, int] = {}
    for i, e in enumerate(entries):
        for loc in text_keys:
            t = (e.get(loc) or "").strip()
            assert t, f"{bank}[{i}]: empty {loc}"
            assert not _BLOCKED.search(t), f"{bank}[{i}]: unsafe {loc}: {t[:60]}"
        key = norm(e["fa"])
        assert key not in seen, (
            f"{bank}: duplicate fa entries {seen[key]} and {i}: {e['fa'][:50]}")
        seen[key] = i
        if bank != "guess":
            # Cross-language collisions inside the answer lexicon are
            # legitimate (e.g. Russian «салат» = lettuce AND salad); the
            # source-language uniqueness above is what counts there.
            for loc in ("en", "ru"):
                key2 = norm(e[loc])
                assert key2 not in seen, (
                    f"{bank}: duplicate {loc} entry at {i}: {e[loc][:50]}")
                seen[key2] = i
        if "options" in e:
            assert isinstance(e["options"], list) and 2 <= len(e["options"]) <= 6, (
                f"{bank}[{i}]: bad options")
            for o in e["options"]:
                for loc in LOCALES:
                    assert (o.get(loc) or "").strip(), (
                        f"{bank}[{i}]: empty option {loc}")
        if "clues" in e:
            for loc in LOCALES:
                cl = e["clues"].get(loc)
                assert isinstance(cl, list) and len(cl) == 3 and all(
                    (c or "").strip() for c in cl), f"{bank}[{i}]: bad clues {loc}"
            for loc in LOCALES:
                assert (e["answer"].get(loc) or "").strip(), (
                    f"{bank}[{i}]: empty answer {loc}")


def write(bank: str, payload: dict) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{bank}.json"
    text = json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=False)
    path.write_text(text + "\n", encoding="utf-8")
    print(f"{bank}: {len(payload['entries'])} entries -> {path.relative_to(ROOT)} "
          f"({len(text) // 1024} KiB)")


def compose(frame_tpl: tuple, slot: tuple, sep: str = "") -> dict:
    fa, en, ru = frame_tpl[0], frame_tpl[1], frame_tpl[2]
    return {
        "fa": fa.format(t=slot[0], s=slot[0], a=slot[0]),
        "en": en.format(t=slot[1], s=slot[1], a=slot[1]),
        "ru": ru.format(t=slot[2], s=slot[2], a=slot[2]),
    }


def take(seq, n):
    return seq[:n]


# ------------------------------------------------------------- banks -------
def build_compat() -> list[dict]:
    # Legacy handcrafted entries keep their historical ids (append-only).
    sys.path.insert(0, str(ROOT))
    from app.compat_questions import _RAW  # noqa: E402

    def split3(s: str):
        fa, en, ru = (p.strip() for p in s.split("|"))
        return {"fa": fa, "en": en, "ru": ru}

    entries = [
        {"id": i, **split3(q), "options": [split3(o) for o in opts], "legacy": True}
        for i, (q, opts) in enumerate(_RAW)
    ]
    topics = take(TOPICS, 120)
    for frame in F.COMPAT_FRAMES:
        grp = F.OPTION_GROUPS[frame[3]]
        for slot in topics:
            e = {"id": len(entries), **compose(frame, slot), "options": grp}
            entries.append(e)
    return entries


def build_askq() -> list[dict]:
    entries: list[dict] = []
    topics = TOPICS[20:140]           # a different slice → variety across banks
    for frame in F.ASKQ_FRAMES:
        for slot in topics:
            entries.append({"id": len(entries), **compose(frame, slot)})
    return entries


def build_coop() -> list[dict]:
    entries: list[dict] = []
    for frame in F.COOP_FRAMES:
        for slot in SITUATIONS:
            entries.append({"id": len(entries), **compose(frame, slot)})
    # handcrafted standalone scenarios (genuine extra content, not padding)
    standalone = [
        ("🤝 یکی از شما یه داستان شروع می‌کنه، اون یکی ادامه می‌ده؛ سه جمله هر کدوم.",
         "🤝 One of you starts a story, the other continues; three sentences each.",
         "🤝 Один начинает историю, другой продолжает; по три предложения."),
        ("🤝 با هم یه لیست پنج‌تایی از کارهایی که تو یه روز ایده‌آل انجام می‌دید بسازید.",
         "🤝 Together make a five-item list for one ideal day.",
         "🤝 Вместе составьте список из пяти пунктов для идеального дня."),
        ("🤝 یه تصمیم سخت فرضی بسازید و با هم حلش کنید.",
         "🤝 Invent a hard hypothetical decision and solve it together.",
         "🤝 Придумайте сложное решение и решите его вместе."),
        ("🤝 برای آخر هفتهٔ آینده یه برنامهٔ واقع‌بینانه بریزید.",
         "🤝 Plan a realistic program for next weekend.",
         "🤝 Составьте реалистичный план на выходные."),
        ("🤝 یه قانون خنده‌دار دونفره اختراع کنید که تا آخر چت رعایتش کنید.",
         "🤝 Invent a funny two-person rule to follow until the chat ends.",
         "🤝 Придумайте смешное правило для двоих до конца чата."),
        ("🤝 هر کدوم یه چالش برای اون یکی طراحی کنید؛ هر دو قبولش کنید.",
         "🤝 Each designs a challenge for the other; both accept.",
         "🤝 Каждый придумывает задание другому; оба принимают."),
        ("🤝 یه سفر یک‌روزهٔ فرضی با بودجهٔ کم برنامه‌ریزی کنید.",
         "🤝 Plan a one-day hypothetical trip on a small budget.",
         "🤝 Спланируйте однодневную поездку с малым бюджетом."),
        ("🤝 یه منوی شام دونفره با سه غذا طراحی کنید.",
         "🤝 Design a two-person dinner menu with three items.",
         "🤝 Составьте меню ужина из трёх блюд."),
        ("🤝 یه مهارت انتخاب کنید و بگید هر کدوم چطور یادش می‌گیره.",
         "🤝 Pick one skill and explain how each of you would learn it.",
         "🤝 Выберите навык и скажите, как каждый будет его учить."),
        ("🤝 یه لیست سه‌تایی از چیزهایی که یه روز خوب رو می‌سازه بسازید.",
         "🤝 Make a three-item list of what makes a good day.",
         "🤝 Составьте список из трёх вещей для хорошего дня."),
        ("🤝 فرض کنید با هم یه کافه باز می‌کنید؛ اسم و اولین منوش چیه؟",
         "🤝 Imagine opening a café together — name and first menu item?",
         "🤝 Представьте, что открываете кафе — название и первое блюдо?"),
        ("🤝 یه سناریوی بارانی بسازید و بگید کجا پناه می‌گیرید.",
         "🤝 Make up a rainy scenario and say where you take shelter.",
         "🤝 Придумайте дождливый сценарий и где вы укроетесь."),
        ("🤝 برای یه دوست خیالی مشترک، یه هدیهٔ مناسب انتخاب کنید.",
         "🤝 Choose one suitable gift for an imaginary shared friend.",
         "🤝 Выберите подарок для общего воображаемого друга."),
        ("🤝 یه بازی دونفرهٔ کوچیک با کلمات اختراع کنید.",
         "🤝 Invent a small two-person word game.",
         "🤝 Придумайте небольшую словесную игру для двоих."),
        ("🤝 یه روتین صبحگاهی مشترک طراحی کنید.",
         "🤝 Design a shared morning routine.",
         "🤝 Составьте общий утренний распорядок."),
        ("🤝 اگه فقط یه روز وقت داشته باشید، با هم چی می‌سازید؟",
         "🤝 With only one day, what would you build together?",
         "🤝 За один день что бы вы создали вместе?"),
        ("🤝 یه لیست سؤال برای شناختن هم درست کنید (سه سؤال).",
         "🤝 Make a three-question list to know each other better.",
         "🤝 Составьте из трёх вопросов, чтобы узнать друг друга."),
        ("🤝 یه فیلم کوتاه فرضی دربارهٔ این چت طراحی کنید.",
         "🤝 Design a short imaginary film about this chat.",
         "🤝 Придумайте короткий фильм об этом чате."),
        ("🤝 یه نقشهٔ گنج خیالی بکشید و قدم‌ها رو توضیح بدید.",
         "🤝 Draw an imaginary treasure map and explain the steps.",
         "🤝 Нарисуйте карту сокровищ и объясните шаги."),
        ("🤝 یه سنت دونفره برای هر شب ابداع کنید.",
         "🤝 Invent a two-person tradition for every evening.",
         "🤝 Придумайте традицию для двоих на каждый вечер."),
    ]
    for fa, en, ru in standalone:
        entries.append({"id": len(entries), "fa": fa, "en": en, "ru": ru})
    return entries


def build_truthdare() -> list[dict]:
    entries: list[dict] = []
    for frame in F.TRUTH_FRAMES:
        for slot in take(TOPICS, 105):
            entries.append({"id": len(entries), "type": "truth",
                            **compose(frame, slot)})
    for frame in F.DARE_FRAMES:
        for slot in ACTIVITIES:
            entries.append({"id": len(entries), "type": "dare",
                            **compose(frame, slot)})
    return entries


def build_guess() -> list[dict]:
    entries: list[dict] = []
    for fa, en, ru, cat in ALL_WORDS:
        key = norm(fa)
        if any(norm(e["answer"]["fa"]) == key for e in entries):
            continue                      # dedupe; uniqueness asserted below
        clues = F.GUESS_CLUES[cat]
        entries.append({
            "id": len(entries),
            "category": cat,
            "answer": {"fa": fa, "en": en, "ru": ru},
            "clues": {
                "fa": [c[0] for c in clues],
                "en": [c[1] for c in clues],
                "ru": [c[2] for c in clues],
            },
            "fa": fa, "en": en, "ru": ru,  # searchable answer text
        })
    return entries


def build_common() -> list[dict]:
    entries: list[dict] = []
    for frame in F.COMMON_FRAMES:
        for slot in take(TOPICS[5:], 150):
            entries.append({
                "id": len(entries), **compose(frame, slot),
                "options": F.OPTION_GROUPS["yes3"],
            })
    return entries


def build_mood() -> list[dict]:
    entries: list[dict] = []
    slots = SITUATIONS + TOPICS[:70]
    for frame in F.MOOD_FRAMES:
        for slot in slots:
            entries.append({"id": len(entries), **compose(frame, slot)})
    return entries


BUILDERS = {
    "compat": build_compat,
    "askq": build_askq,
    "coop": build_coop,
    "truthdare": build_truthdare,
    "guess": build_guess,
    "common": build_common,
    "mood": build_mood,
}


def main() -> int:
    for bank, builder in BUILDERS.items():
        entries = builder()
        validate(bank, entries)
        write(bank, {"bank": bank, "version": 1, "min_required": MIN_ENTRIES,
                     "entries": entries})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
