"""v2.11 keyboards: normal (reply) keyboards + coloured inline buttons.

Two kinds of buttons exist in the bot:

* **Normal keyboard** (reply keyboard) — the big buttons at the bottom of the
  screen. Easier to hit and to read with a screen reader, so the main menu and
  the in-chat menu live here. Pressing one simply sends its label as a text
  message; :func:`action_for` maps that label back to the bot action, so a
  label is NEVER relayed to the chat partner.
* **Glass buttons** (inline keyboard) — attached to one message. Used for
  sub-menus, the match card and «more» panels. On Telegram they are coloured
  with Bot API 9.4's ``style`` field (blue = main action, green = buy/confirm,
  red = end/report). Bale has no colour support, so it gets plain buttons.
* v2.12: normal-keyboard buttons are coloured on Telegram as well (Bot API
  9.4 ``KeyboardButton.style``) — but only the few that should stand out,
  see ``REPLY_STYLES``.

Nothing here touches the database or the network — the module is pure so it
can be unit-tested and imported from the platform layer.
"""
from __future__ import annotations

import re
from functools import lru_cache
from typing import Optional

from .i18n import LANG_NAMES, tr

STYLES = ("primary", "success", "danger")

# ----------------------------------------------------------- colours ------
_DANGER_EXACT = {"chat_end", "chat_block", "chat_report", "stop_search", "chat_safety"}
_DANGER_PARTS = ("cancel", "reject", "block", "delete", "frdel_", "anon_report", "_ban")
_SUCCESS_EXACT = {"chat_gift", "bonus", "m:coins", "bage_ok", "wallet", "store"}
_SUCCESS_PARTS = ("buy", "pay", "confirm", "accept", "approve", "claim", "custom_coins",
                  "gift_", "rw:convert", "adm_bcf_fwd")
_PRIMARY_EXACT = {"search", "chat_next", "chat_fun", "gh:home", "m:fun", "chat_more",
                  "home_more", "anon_reply", "chat_back", "chat_icebreaker", "chat_wyr",
                  "chat_compat", "chat_addfriend", "quick_connect", "adm_bcf_copy"}
_PRIMARY_PARTS = ("m:recon", "frdm_", "gi:", "gh:pick:")

# v2.12: more buttons coloured by purpose. These prefix rules run BEFORE the
# generic word rules above (first match wins), so e.g. «unban» is green even
# though it starts like a ban button. Lists/pickers (friends, years, months,
# genders, game answers) deliberately stay plain: a keyboard where everything
# is coloured highlights nothing.
_PREFIX_RULES: tuple = (
    # user side
    ("anonr_", "primary"),            # reply to an anonymous message
    ("anonblk_", "danger"), ("anonrep_", "danger"),   # block / report its sender
    ("m:ra:", "success"), ("m:rd:", "danger"),        # reconnect request: accept / decline
    ("rw:conv", "success"), ("rw:wd", "success"),     # referral wallet: convert / withdraw
    ("gf_everyone", "primary"),       # the default «anyone» search choice
    ("resume_signup", "primary"), ("referral", "success"), ("m:game:compat", "primary"),
    # admin side
    ("admban_", "success"),           # «✅ رفع» — lift a ban
    ("adm_restore_go", "danger"), ("admadminx_", "danger"),
    ("admdictdel_", "danger"), ("admallowdel_", "danger"),
    ("adm_backup_now", "primary"),
)


def _admin_style(data: str) -> Optional[str]:
    if data.startswith("admub_"):     # user ban menu: durations red, unban green
        return "success" if data.endswith("_unban") else "danger"
    if data.startswith("admuc_"):     # coin adjust: +N green, -N red
        return "danger" if "_-" in data else "success"
    if data.startswith("admrep_") and data.endswith(("_pban", "_tban")):
        return "danger"
    if data.startswith("admtkt_") and data.endswith("_reply"):
        return "primary"
    return None


def auto_style(callback_data: str) -> Optional[str]:
    """Colour for a glass button, derived from what the button does."""
    data = callback_data or ""
    if data.startswith("c:"):          # chat-scoped «c:<chat_id>:<action>»
        parts = data.split(":", 2)
        data = parts[2] if len(parts) == 3 else data
    if data in ("back_home", "noop") or data.startswith(("lk:", "lang_")):
        return None                     # navigation / like stay neutral
    if "support" in data:
        return None                     # support tickets are not purchases
    for prefix, style in _PREFIX_RULES:
        if data.startswith(prefix):
            return style
    style = _admin_style(data)
    if style:
        return style
    if data in _DANGER_EXACT or any(p in data for p in _DANGER_PARTS):
        return "danger"
    if data in _SUCCESS_EXACT or any(p in data for p in _SUCCESS_PARTS):
        return "success"
    if data in _PRIMARY_EXACT or any(data.startswith(p) for p in _PRIMARY_PARTS):
        return "primary"
    return None


def build_markup(keyboard, *, colors: bool) -> Optional[dict]:
    """Platform reply_markup from our keyboard description (see module doc)."""
    if not keyboard:
        return None
    if isinstance(keyboard, dict):
        if keyboard.get("remove_keyboard"):
            return {"remove_keyboard": True}
        rows = []
        for row in keyboard.get("keyboard") or []:
            out_row = []
            for b in row:
                label = b if isinstance(b, str) else str(b.get("text", ""))
                if label:
                    out = {"text": label}
                    if colors:   # Bot API 9.4: reply buttons take «style» too
                        style = (b.get("style") if isinstance(b, dict) and "style" in b
                                 else reply_style(label))
                        if style in STYLES:
                            out["style"] = style
                    out_row.append(out)
            if out_row:
                rows.append(out_row)
        if not rows:
            return None
        markup: dict = {"keyboard": rows, "resize_keyboard": True}
        if colors:   # Telegram-only extras; Bale gets the documented minimum
            markup["is_persistent"] = True
            if keyboard.get("placeholder"):
                markup["input_field_placeholder"] = str(keyboard["placeholder"])[:64]
        return markup
    rows = []
    for row in keyboard:
        out_row = []
        for b in row:
            b = dict(b)
            explicit = "style" in b
            style = b.pop("style", None)
            if colors:
                if not explicit:
                    style = auto_style(b.get("callback_data") or "") if b.get("callback_data") else None
                if style in STYLES:
                    b["style"] = style
            out_row.append(b)
        rows.append(out_row)
    return {"inline_keyboard": rows}


# ----------------------------------------------------- reply keyboards ----
# label key -> bot action (callback data handled by bot.handle_callback)
_ACTIONS = {
    "btn_search": "search", "btn_stop_search": "stop_search", "btn_games_hub": "gh:home",
    "btn_friends": "friends_list", "btn_profile": "profile", "btn_rk_store": "wallet",
    "btn_settings_help": "settings_help", "btn_rewards": "rewards", "btn_home_more": "home_more", "btn_admin": "admin_open",
    "btn_next": "chat_next", "btn_end": "chat_end", "btn_room_end": "chat_end",
    "btn_rk_fun": "chat_fun", "btn_chat_partner": "chat_partner",
    "btn_chat_safety": "chat_safety", "btn_chat_more": "chat_more",
    "btn_chat_compat": "chat_compat", "btn_chat_tools": "chat_tools",
    "btn_add_partner_friend": "chat_addfriend",  # v2.16: bottom keyboard
}
# v2.12: colours of the normal (bottom) keyboard. Only buttons that should
# stand out: the main action (blue), leaving/stopping (red) and coins (green).
# Games, friends, profile, «more», partner card… stay plain on purpose.
REPLY_STYLES = {
    "search": "primary", "stop_search": "danger",
    "store": "success", "wallet": "success", "rewards": "success",
    "chat_next": "primary", "chat_end": "danger",
    "chat_addfriend": "success",  # v2.16: replaces «end» on the bottom row
}

HOME_ACTIONS = {"search", "stop_search", "gh:home", "friends_list", "profile", "store",
                "rewards", "home_more", "settings_help", "wallet"}
CHAT_ACTIONS = {"chat_next", "chat_end", "chat_fun", "chat_partner", "chat_safety",
                "chat_more", "chat_compat", "chat_addfriend", "chat_balance", "chat_tools"}


def _label(lang: str, key: str) -> str:
    return tr(lang, key)


def home_keyboard(lang: str, *, searching: bool = False, admin: bool = False) -> dict:
    # Overhaul 2026-12-09 (§15): the top-level «game with friends» entry is
    # consolidated into 👥 دوستان; friend-room games are reached from the
    # friends menu (and old gh: links keep working).
    rows = [[_label(lang, "btn_stop_search" if searching else "btn_search")],
            [_label(lang, "btn_friends"), _label(lang, "btn_profile")],
            [_label(lang, "btn_rk_store"), _label(lang, "btn_rewards")],
            [_label(lang, "btn_settings_help")]]
    if admin:
        rows.append([_label(lang, "btn_admin")])
    return {"keyboard": rows, "mode": "search" if searching else "home"}


def chat_keyboard(lang: str, *, friend: bool = False, admin: bool = False,
                  own_balance: Optional[int] = None,
                  partner_balance: Optional[int] = None) -> dict:
    if friend:
        rows = [[_label(lang, "btn_rk_fun"), _label(lang, "btn_chat_partner")],
                [_label(lang, "btn_chat_tools"), _label(lang, "btn_chat_safety")],
                [_label(lang, "btn_room_end")]]
    else:
        rows = [[_label(lang, "btn_next"), _label(lang, "btn_chat_partner")],
                [_label(lang, "btn_rk_fun"), _label(lang, "btn_chat_safety")],
                [_label(lang, "btn_chat_tools"), _label(lang, "btn_add_partner_friend")],
                [_label(lang, "btn_end")]]
    if own_balance is not None and partner_balance is not None:
        rows.insert(0, [
            {"text": tr(lang, key, n=value),
             "style": "danger" if value < 10 else None}
            for key, value in (("btn_balance_self", own_balance),
                               ("btn_balance_partner", partner_balance))
        ])
    if admin:
        rows.append([_label(lang, "btn_admin")])
    return {"keyboard": rows, "mode": "room" if friend else "chat",
            "placeholder": _label(lang, "rk_chat_placeholder")}


@lru_cache(maxsize=1)
def _label_map() -> dict:
    out = {}
    for lang in LANG_NAMES:
        for key, action in _ACTIONS.items():
            out[tr(lang, key).strip()] = action
    return out


def action_for(text: str) -> Optional[str]:
    """Bot action of a normal-keyboard label, or None for ordinary text."""
    if not text or len(text) > 64:
        return None
    label = text.strip()
    action = _label_map().get(label)
    if action:
        return action
    # Reply-button labels include a snapshot of the balance. Recognise old
    # snapshots in every supported language too; never relay them as chat text.
    for lang in LANG_NAMES:
        for key in ("btn_balance_self", "btn_balance_partner"):
            pattern = re.escape(tr(lang, key, n="{n}")).replace(r"\{n\}", r"\d+")
            if re.fullmatch(pattern, label):
                return "chat_balance"
    return None


def all_labels() -> set:
    return set(_label_map())


def reply_style(label: str) -> Optional[str]:
    """Colour of a normal-keyboard button (by the action its label runs)."""
    return REPLY_STYLES.get(action_for(label) or "")
