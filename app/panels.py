"""Independent match-card and transient-menu keyboard bookkeeping.

The initial connected/partner card must keep its full inline controls while
an active chat opens gift/game/profile/safety menus. Temporary menus still
replace one another. Only explicit retirement of that chat replaces the match
card with a search CTA; callbacks remain chat-scoped even if an edit fails.
Live balance rows on relayed messages have their own persistent bookkeeping.
"""
from __future__ import annotations

import logging
from collections import OrderedDict
from typing import Optional

from .config import RUNTIME

log = logging.getLogger("kanar.panels")

# RUNTIME["panels"] = { "<platform>:<user_id>": (message_id, kind, chat_id) }
_PANELS = "panels"
_MATCH_PANELS = "match_panels"


def _key(platform: str, platform_user_id) -> str:
    return f"{platform}:{platform_user_id}"


def _map(name: str = _PANELS) -> dict:
    panels = RUNTIME.setdefault(name, OrderedDict())
    while len(panels) > 10000:
        panels.pop(next(iter(panels)))
    return panels


def get(platform: str, platform_user_id):
    return _map().get(_key(platform, platform_user_id))


def get_match(platform: str, platform_user_id):
    return _map(_MATCH_PANELS).get(_key(platform, platform_user_id))


async def strip(adp, platform: str, platform_user_id, message_id,
                keyboard: Optional[list] = None, _retry: bool = False) -> bool:
    """Remove/replace the keyboard of a previously sent panel (best effort)."""
    if not adp or not message_id:
        return False
    try:
        res = await adp.edit_reply_markup(platform_user_id, message_id, keyboard, optional=True)
    except Exception as exc:  # too old, deleted, unsupported, network…
        log.debug("panel strip skipped (%s/%s #%s): %s", platform, platform_user_id,
                  message_id, exc)
        return False
    if res is None and not _retry:
        # v2.12: the chat had no spare send budget (a burst of real
        # messages); clean up a moment later instead of competing with them.
        _later(2.0, strip(adp, platform, platform_user_id, message_id, keyboard, _retry=True))
        return False
    return res is not None


def _later(delay: float, coro) -> None:
    """Run a cosmetic coroutine after ``delay`` seconds, outside any update scope."""
    import asyncio

    async def runner():
        try:
            await asyncio.sleep(delay)
            await coro
        except asyncio.CancelledError:
            coro.close()
            raise
        except Exception:
            log.debug("delayed panel clean-up failed", exc_info=True)
    try:
        task = asyncio.get_running_loop().create_task(runner())
    except RuntimeError:
        coro.close()
        return
    _DELAYED.add(task)
    task.add_done_callback(_DELAYED.discard)


_DELAYED: set = set()


_PENDING: set = set()
from contextvars import ContextVar
# per-update scope, so one update only waits for its own clean-ups
_SCOPE: ContextVar = ContextVar("panel_cleanup_scope", default=None)


def _background(coro) -> None:
    """v2.11 (speed): keyboard clean-up of the previous panel no longer blocks
    the reply. It runs next to the rest of the update; process_update awaits
    :func:`drain` at the very end so ordering stays deterministic."""
    import asyncio
    try:
        task = asyncio.get_running_loop().create_task(coro)
    except RuntimeError:
        return
    _PENDING.add(task)
    task.add_done_callback(_PENDING.discard)
    scope = _SCOPE.get()
    if scope is not None:
        scope.add(task)


def begin_scope():
    return _SCOPE.set(set())


async def drain(timeout: float = 10.0, token=None) -> None:
    """Wait for the clean-ups started by the current update (or all of them
    when called outside an update scope)."""
    import asyncio
    scope = _SCOPE.get()
    tasks = [t for t in (scope if scope is not None else _PENDING) if not t.done()]
    if tasks:
        await asyncio.wait(tasks, timeout=timeout)
    if token is not None:
        _SCOPE.reset(token)


def _register(adp, platform: str, platform_user_id, res, kind: str, chat_id) -> None:
    # Match cards are never superseded by transient menus (or vice versa).
    registry = _map(_MATCH_PANELS if kind == "match" else _PANELS)
    prev = registry.get(_key(platform, platform_user_id))
    if prev and prev[0] and prev[0] != (res or {}).get("message_id"):
        _background(strip(adp, platform, platform_user_id, prev[0]))
    registry[_key(platform, platform_user_id)] = ((res or {}).get("message_id"), kind, chat_id)


def _retire_previous(adp, platform: str, platform_user_id) -> None:
    """A home-menu message (normal keyboard) supersedes the last glass panel."""
    prev = _map().pop(_key(platform, platform_user_id), None)
    if prev and prev[0]:
        _background(strip(adp, platform, platform_user_id, prev[0]))


async def send(adp, platform: str, platform_user_id, text: str,
               keyboard=None, *, kind: str = "panel",
               chat_id: Optional[int] = None, reply_to: Optional[int] = None) -> dict:
    """Send a message and register it as the active panel.

    Previous transient menus are replaced, but the initial match card is kept
    in its own registry and remains interactive throughout the active chat.
    v2.11: ``keyboard`` may also be a normal (reply) keyboard dict; those are
    persistent, so they never become «the panel» — but a home-menu one
    (``retire``) strips the previous glass panel.
    """
    if isinstance(keyboard, dict):
        res = await adp.send_message(platform_user_id, text, keyboard=keyboard,
                                     reply_to=reply_to)
        if keyboard.get("retire"):
            _retire_previous(adp, platform, platform_user_id)
        return res
    if kind in ("chat", "match") and chat_id and keyboard:
        keyboard = [[{**button, "callback_data": f"c:{chat_id}:" + button["callback_data"]}
            if button.get("callback_data", "").startswith("chat_") else dict(button)
            for button in row] for row in keyboard]
    res = await adp.send_message(platform_user_id, text, keyboard=keyboard,
                                 reply_to=reply_to)
    if keyboard:
        _register(adp, platform, platform_user_id, res, kind, chat_id)
    return res


async def send_media(adp, platform: str, platform_user_id, msg_type: str,
                     file_id: Optional[str] = None, *, caption: str = "",
                     bytes_data: Optional[bytes] = None, filename: str = "file",
                     keyboard: Optional[list] = None, kind: str = "panel",
                     chat_id: Optional[int] = None) -> dict:
    """Same as send() but for media messages (photo cards at match time)."""
    if kind in ("chat", "match") and chat_id and keyboard:
        keyboard = [[{**button, "callback_data": f"c:{chat_id}:" + button["callback_data"]}
            if button.get("callback_data", "").startswith("chat_") else dict(button)
            for button in row] for row in keyboard]
    res = await adp.send_media(platform_user_id, msg_type, file_id, caption=caption,
                               bytes_data=bytes_data, filename=filename, keyboard=keyboard)
    if keyboard:
        _register(adp, platform, platform_user_id, res, kind, chat_id)
    return res


async def retire_chat(platform: str, platform_user_id, chat_id: int,
                      cta: Optional[list]) -> bool:
    """Turn the chat-control panel of a finished chat into a search CTA."""
    key = _key(platform, platform_user_id)
    adp = RUNTIME.get(f"adapter_{platform}")
    results = []
    for name in (_PANELS, _MATCH_PANELS):
        registry = _map(name)
        rec = registry.get(key)
        if rec and rec[1] in ("chat", "match") and rec[2] == chat_id:
            registry.pop(key, None)
            results.append(await strip(adp, platform, platform_user_id, rec[0], cta))
    return any(results)


def forget(platform: str, platform_user_id) -> None:
    _map().pop(_key(platform, platform_user_id), None)
    _map(_MATCH_PANELS).pop(_key(platform, platform_user_id), None)
