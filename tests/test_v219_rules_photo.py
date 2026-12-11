"""v2.19 — explicit rules + the profile-photo step INSIDE the signup.

Covers:
* the rules text now explicitly forbids swearing, moving the chat to DMs,
  sexual/+18 requests and impersonation, and states the minimum age (13);
* the signup inserts a skippable profile-photo step right AFTER the name:
  - the prompt carries the inappropriate-photo ban warning + a skip button;
  - a photo is stored and the flow continues to the birthdate step;
  - «⏭ رد کردن» and /skip both continue without a photo;
  - a non-photo message re-prompts without leaving the step;
  - an interrupted signup re-enters at the photo step (resume_registration);
* a full signup with a photo lands in the main menu with everything saved;
* the post-signup edit-photo path is unchanged (old «ask_photo» prompt).
"""
from __future__ import annotations

from test_all import adapters, clean_db, register_via_bot  # noqa: F401
from test_chat_personas import Persona, datas  # noqa: F401
from app import db
from app.i18n import S, tr


# ------------------------------------------------------------- rules ----
async def test_rules_text_covers_swearing_dm_sexual_age_impersonation():
    fa, en, ru = (S["rules_body"][k] for k in ("fa", "en", "ru"))
    # 1: swearing / insults
    assert "فحاشی" in fa and "دشنام" in fa and "swearing" in en and "ругань" in ru
    # 2: DM requests + contact info
    assert "پی‌وی" in fa and "DMs" in en and "личные сообщения" in ru
    # 3: sexual / +18
    assert "جنسی" in fa and "+۱۸" in fa and "sexual" in en and "+18" in en
    # 7: minimum age
    assert "۱۳ سال" in fa and "13" in en and "13 лет" in ru
    # 8: impersonation
    assert "جعل هویت" in fa and "Impersonating" in en and "Выдавать себя" in ru
    # the approved six items stay intact
    for head in ("احترام متقابل", "گزارش تخلف", "مسدودی تدریجی"):
        assert head in fa


async def test_rules_screen_shows_the_new_items(adapters):
    p = Persona("telegram", 9701, "Ramin", 21, "male")
    await p.say("/start")
    p.mark()
    await p.press("lang_fa")
    body = " ".join(p.texts())
    for phrase in ("فحاشی", "پی‌وی", "جنسی", "۱۳ سال", "جعل هویت"):
        assert phrase in body


# ---------------------------------------------- signup photo step ----
async def _signup_to_photo(pid: int, name: str) -> Persona:
    """/start → lang → rules → name; lands on the photo step."""
    p = Persona("telegram", pid, name, 22, "female")
    await p.say("/start")
    await p.press("lang_fa")
    await p.press("accept_rules")
    p.mark()
    await p.say(name)
    assert p.got("ask_photo_reg")
    assert (await p.user()).state["step"] == "photo"
    return p


async def test_photo_step_after_name_with_warning_and_skip_button(adapters):
    p = await _signup_to_photo(9702, "شبنم")
    assert "مسدودی" in " ".join(p.texts())          # the inappropriate-photo warning
    assert "reg_skip_photo" in datas(p.last_glass())
    # a non-photo message re-prompts and stays in the step
    p.mark()
    await p.say("این عکس نیست")
    assert p.got("ask_photo_reg")
    assert (await p.user()).state["step"] == "photo"
    # the photo is stored and the flow continues to the birthdate step
    await p.send(photo=[{"file_id": "reg-ph-9702", "file_size": 900,
                         "width": 10, "height": 10}])
    assert p.got("reg_photo_saved")
    u = await p.user()
    assert u.photo_file_id == "reg-ph-9702"
    assert u.state["step"] == "birth_calendar"
    assert p.got("birth_intro")


async def test_skip_button_and_skip_command_continue_without_photo(adapters):
    p = await _signup_to_photo(9703, "کیان")
    await p.press("reg_skip_photo")
    u = await p.user()
    assert u.state["step"] == "birth_calendar" and u.photo_file_id is None
    # the /skip command works on the signup photo step too
    q = await _signup_to_photo(9704, "آرا")
    await q.say("/skip")
    u = await q.user()
    assert u.state["step"] == "birth_calendar" and u.photo_file_id is None


async def test_interrupted_signup_reenters_at_the_photo_step(adapters):
    p = await _signup_to_photo(9705, "نیلوفر")
    # a locked feature command during the signup re-enters the FSM
    p.mark()
    await p.say("/search")
    assert p.got("reg_resume_hint")
    assert p.got("ask_photo_reg")
    assert (await p.user()).state["step"] == "photo"


async def test_full_signup_with_photo_saves_everything(adapters):
    p = await _signup_to_photo(9706, "سهیل")
    await p.send(photo=[{"file_id": "reg-ph-9706", "file_size": 900,
                         "width": 10, "height": 10}])
    await p.press("bcal_gregorian")
    import datetime as _dt
    today = _dt.date.today()
    await p.press(f"byear_{today.year - 24}")
    await p.press(f"bmon_{today.month}")
    await p.press(f"bday_{today.day}")
    await p.press("bage_ok")
    await p.press("reg_male")
    u = await p.user()
    assert u.state is None and u.age == 24 and u.gender == "male"
    assert u.photo_file_id == "reg-ph-9706"
    assert u.accepted_rules_at is not None
    assert u.coin_balance == 30            # 20 welcome + 10 birthdate reward


async def test_edit_photo_after_signup_keeps_the_old_prompt(adapters):
    """The post-signup path is untouched: old prompt, «updated», state cleared."""
    p = Persona("telegram", 9707, "هستی", 26, "female")
    await p.register(adapters)
    p.mark()
    await p.press("edit_photo")
    assert p.got("ask_photo")
    await p.send(photo=[{"file_id": "edit-ph", "file_size": 10,
                         "width": 1, "height": 1}])
    assert p.got("profile_updated")
    u = await p.user()
    assert u.photo_file_id == "edit-ph" and u.state is None
