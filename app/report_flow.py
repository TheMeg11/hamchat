"""v2.14: evidence-backed user reports (anti-fake reporting).

Before this, a report was two taps (🚩 → reason) and could be filed the very
second a chat started, before the partner had said anything. Practically
every stored report was fake, and three of them auto-banned innocent people.

The chat report is now a three-step flow and every step is re-validated on
the server (old buttons / hand-crafted callback data cannot skip a step):

1. reason — only after ``reportMinChatSeconds`` and only while the reporter
   is not suspended (false reports) and under ``reportDailyLimit``;
2. evidence — the reporter must tick at least one of the partner's own last
   messages (``reportMinPartnerMessages`` must exist). «bad_name» uses the
   partner's display name as the evidence instead;
3. confirmation — a summary of the evidence plus the false-report warning.

Callback data (stateless, fits Telegram's 64 bytes):
    rp:r:<code>                          reason chosen
    rp:t:<code>:<anchor>:<mask>:<idx>    toggle one evidence message
    rp:p:<code>:<anchor>:<mask>          back to the evidence picker
    rp:n:<code>:<anchor>:<mask>          continue → confirmation
    rp:ok:<code>:<anchor>:<mask>         submit
``anchor`` is the newest partner message id at the time the picker opened,
so the listed messages never shift while the partner keeps writing; ``mask``
is a bitmask over that list (newest first).
"""
from __future__ import annotations

import logging
from typing import Optional

from sqlalchemy import func, select

from . import service
from .db import ChatMessage, User, session_scope, utcnow
from .i18n import tr

log = logging.getLogger(__name__)

REASONS = {"n": "bad_name", "a": "abuse", "s": "spam", "o": "other"}
CODES = {v: k for k, v in REASONS.items()}
REASON_KEYS = {"bad_name": "report_bad_name", "abuse": "report_abuse",
               "spam": "report_spam", "other": "report_other"}
EVIDENCE_WINDOW = 6          # partner messages offered as evidence
MAX_MASK = (1 << EVIDENCE_WINDOW) - 1
MEDIA_ICON = {"photo": "🖼", "video": "🎬", "voice": "🎤", "audio": "🎵", "document": "📄",
              "sticker": "🙂", "gif": "🎞", "animation": "🎞", "video_note": "⭕",
              "location": "📍", "contact": "👤", "poll": "📊"}


def reason_label(lang: str, reason: str) -> str:
    return tr(lang, REASON_KEYS.get(reason, "report_other"))


def _preview(m: ChatMessage, width: int = 38) -> str:
    text = " ".join((m.text or "").split())
    icon = MEDIA_ICON.get(m.msg_type or "", "")
    if not text:
        return icon or "💬"
    if len(text) > width:
        text = text[:width - 1] + "…"
    return f"{icon} {text}".strip()


def evidence_item(m: ChatMessage) -> dict:
    return {"id": m.id, "type": m.msg_type, "text": (m.text or "")[:500],
            "at": m.created_at.isoformat() if m.created_at else None,
            "flagged": bool(m.flagged)}


def evidence_details(evidence: list, partner_name: str = "") -> str:
    """Human-readable summary stored in Report.details (shown as-is by the
    bot and web admin panels)."""
    lines = ["مدرک انتخاب‌شده توسط گزارش‌دهنده:"]
    for e in evidence:
        if e.get("type") == "name":
            lines.append(f"• نام نمایشی: «{e.get('text', '')}»")
            continue
        at = (e.get("at") or "")[11:16]
        body = e.get("text") or MEDIA_ICON.get(e.get("type") or "", "") or e.get("type") or ""
        flag = " ⚠️فیلتر" if e.get("flagged") else ""
        lines.append(f"• [{at}] ({e.get('type')}) {body}{flag}")
    return "\n".join(lines)[:2000]


def _parse(data: str) -> Optional[tuple]:
    parts = data.split(":")
    if len(parts) < 3 or parts[0] != "rp" or parts[2] not in REASONS:
        return None
    op, code = parts[1], parts[2]
    nums = parts[3:]
    if not all(n.isdigit() for n in nums):
        return None
    vals = [int(n) for n in nums]
    if op == "r" and not vals:
        return op, code, 0, 0, None
    if op in ("p", "n", "ok") and len(vals) == 2:
        return op, code, vals[0], vals[1] & MAX_MASK, None
    if op == "t" and len(vals) == 3 and vals[2] < EVIDENCE_WINDOW:
        return op, code, vals[0], vals[1] & MAX_MASK, vals[2]
    return None


# ---------------------------------------------------------------- render ----
async def _show(user: User, text: str, rows: list, message_id: Optional[int],
                chat_id: Optional[int]) -> None:
    """Edit the flow's own message in place (no chat clutter while ticking
    evidence); fall back to a fresh panel when editing is impossible."""
    from . import bot as B
    adp = B.adapter(user.platform)
    if not adp:
        return
    if message_id:
        try:
            await adp.edit_message(user.platform_user_id, message_id, text, keyboard=rows)
            return
        except Exception as exc:  # noqa: BLE001 — stale/uneditable message
            log.debug("report flow edit failed: %s", exc)
    from . import panels
    try:
        await panels.send(adp, user.platform, user.platform_user_id, text, keyboard=rows,
                          kind="chat" if chat_id else "panel", chat_id=chat_id)
    except Exception as exc:  # noqa: BLE001
        log.warning("report flow send failed to %s: %s", user.public_id, exc)


async def _notice(user: User, chat_id: Optional[int], key: str, **kw) -> None:
    from . import bot as B
    if chat_id:
        await B.send_controls(user, chat_id, text=tr(user.language, key, **kw))
    else:
        await B.send(user, key, **kw)


def _cancel_btn(lang: str):
    from .bot import btn
    return btn(tr(lang, "btn_report_cancel"), "chat_back", style=None)


async def _context(s, user_id: int):
    """(user, chat, partner, cfg) of the reporter's active chat, or Nones."""
    u = await s.get(User, user_id)
    chat = await service.active_chat_for(s, user_id) if u else None
    if not chat:
        return u, None, None, None
    other = chat.user_b_id if chat.user_a_id == u.id else chat.user_a_id
    partner = await s.get(User, other)
    cfg = await service.get_setting(s, "moderation")
    return u, chat, partner, cfg


async def _gate(s, u: User, chat, cfg) -> Optional[tuple[str, dict]]:
    """Reporter-level checks shared by every step."""
    blocked = await service.report_block_reason(s, u, cfg)
    if blocked:
        return blocked
    min_sec = int(cfg.get("reportMinChatSeconds", 20) or 0)
    age = (utcnow() - chat.started_at).total_seconds() if chat.started_at else 1e9
    if age < min_sec:
        return "report_too_early", {"sec": max(1, int(min_sec - age + 0.999))}
    return None


async def _partner_messages(s, chat, partner_id: int, anchor: Optional[int] = None) -> list:
    q = select(ChatMessage).where(ChatMessage.chat_id == chat.id,
                                  ChatMessage.sender_id == partner_id)
    if anchor:
        q = q.where(ChatMessage.id <= anchor)
    return list((await s.execute(q.order_by(ChatMessage.id.desc())
                                 .limit(EVIDENCE_WINDOW))).scalars())


# ------------------------------------------------------------------ steps ----
async def open_chat_report(user: User) -> None:
    """Step 1 — the 🚩 button, /report and the safety submenu land here."""
    from .bot import btn, kb, search_cta, send
    async with session_scope() as s:
        u, chat, partner, cfg = await _context(s, user.id)
        if not chat or not partner:
            await send(user, "not_in_chat", keyboard=search_cta(user.language))
            return
        cid = chat.id
        problem = await _gate(s, u, chat, cfg)
    if problem:
        await _notice(user, cid, problem[0], **problem[1])
        return
    lang = user.language
    rows = [[btn(tr(lang, REASON_KEYS[r]), f"rp:r:{c}", style=None)] for c, r in REASONS.items()]
    rows.append([_cancel_btn(lang)])
    await _show(user, tr(lang, "report_intro"), kb(*rows), None, cid)


async def handle(user: User, data: str, message_id: Optional[int] = None) -> None:
    parsed = _parse(data)
    if not parsed:
        return
    op, code, anchor, mask, idx = parsed
    reason = REASONS[code]
    lang = user.language
    from .bot import btn, kb, search_cta, send
    async with session_scope() as s:
        u, chat, partner, cfg = await _context(s, user.id)
        if not chat or not partner:
            await send(user, "not_in_chat", keyboard=search_cta(lang))
            return
        cid = chat.id
        problem = await _gate(s, u, chat, cfg)
        if problem:
            await _notice(user, cid, problem[0], **problem[1])
            return

        # ---- «bad_name»: the evidence is the partner's display name ----
        if reason == "bad_name":
            name = partner.display_name or ""
            if op == "ok":
                evidence = [{"type": "name", "text": name, "at": utcnow().isoformat()}]
                res = await service.create_report(s, chat, u, partner, reason,
                                                  evidence_details(evidence), evidence)
                created = res["created"]
            else:
                created = None
        else:
            msgs = await _partner_messages(s, chat, partner.id, anchor or None)
            need = max(1, int(cfg.get("reportMinPartnerMessages", 1) or 1))
            if op == "r":
                total = (await s.execute(select(func.count(ChatMessage.id)).where(
                    ChatMessage.chat_id == chat.id,
                    ChatMessage.sender_id == partner.id))).scalar() or 0
                if total < need:
                    await _notice(user, cid, "report_no_evidence", n=need,
                                  reason=reason_label(lang, reason))
                    return
                anchor = msgs[0].id if msgs else 0
            elif not anchor or not msgs or msgs[0].id != anchor:
                # anchor must be one of THIS partner's messages in THIS chat
                await _notice(user, cid, "report_expired")
                return
            if op == "t":
                mask ^= (1 << idx)
            mask &= (1 << len(msgs)) - 1
            chosen = [m for i, m in enumerate(msgs) if mask & (1 << i)]
            if op == "ok":
                if not chosen:
                    op = "p"
                else:
                    evidence = [evidence_item(m) for m in reversed(chosen)]
                    res = await service.create_report(s, chat, u, partner, reason,
                                                      evidence_details(evidence), evidence)
                    created = res["created"]
    # ------------------------------------------------- outside the session ----
    if reason == "bad_name":
        if op == "ok":
            await _show(user, tr(lang, "report_done" if created else "report_dup"),
                        None, message_id, cid)
            return
        text = tr(lang, "report_confirm_title", reason=reason_label(lang, reason),
                  evidence=tr(lang, "report_name_evidence", name=name),
                  limit=cfg.get("reportFalseLimit", 2), days=cfg.get("reportSuspendDays", 7))
        rows = kb([btn(tr(lang, "btn_report_confirm"), f"rp:ok:{code}:0:0", style="danger")],
                  [_cancel_btn(lang)])
        await _show(user, text, rows, message_id, cid)
        return

    if op == "ok":
        await _show(user, tr(lang, "report_done" if created else "report_dup"),
                    None, message_id, cid)
        return
    if op == "n" and chosen:
        ev = "\n".join(f"• {_preview(m, 120)}" for m in reversed(chosen))
        text = tr(lang, "report_confirm_title", reason=reason_label(lang, reason), evidence=ev,
                  limit=cfg.get("reportFalseLimit", 2), days=cfg.get("reportSuspendDays", 7))
        rows = kb([btn(tr(lang, "btn_report_confirm"), f"rp:ok:{code}:{anchor}:{mask}",
                       style="danger")],
                  [btn(tr(lang, "btn_report_edit"), f"rp:p:{code}:{anchor}:{mask}", style=None)],
                  [_cancel_btn(lang)])
        await _show(user, text, rows, message_id, cid)
        return
    # evidence picker (r / t / p, or «continue» with nothing ticked)
    text = tr(lang, "report_pick_title", reason=reason_label(lang, reason))
    if op == "n":
        text += "\n\n" + tr(lang, "report_pick_required")
    rows = []
    for i, m in enumerate(msgs):
        mark = "☑️" if mask & (1 << i) else "⬜️"
        rows.append([btn(f"{mark} {_preview(m)}", f"rp:t:{code}:{anchor}:{mask}:{i}", style=None)])
    rows.append([btn(tr(lang, "btn_report_next"), f"rp:n:{code}:{anchor}:{mask}",
                     style="primary")])
    rows.append([_cancel_btn(lang)])
    await _show(user, text, kb(*rows), message_id, cid)


# --------------------------------------------------- anonymous messages ----
async def anon_gate(user: User) -> Optional[tuple[str, dict]]:
    async with session_scope() as s:
        u = await s.get(User, user.id)
        return await service.report_block_reason(s, u) if u else ("invalid_input", {})


def parse_anon(marker: str) -> tuple[str, str, bool]:
    """'<tid>' | '<tid>_<reason>' | '<tid>_<reason>_ok' → (tid, reason, confirmed)."""
    tid, _, rest = marker.partition("_")
    confirmed = rest.endswith("_ok")
    if confirmed:
        rest = rest[:-3]
    return tid, rest, confirmed


async def anon_confirm(user: User, thread_id: str, reason: str) -> None:
    """Confirmation step for reporting an anonymous message — shows the exact
    message being reported plus the false-report warning."""
    from .bot import btn, kb, send
    from .db import AnonThread
    if reason not in REASON_KEYS:
        return
    async with session_scope() as s:
        th = await s.get(AnonThread, int(thread_id)) if thread_id.isdigit() else None
        if not th or th.owner_id != user.id or not th.message_count:
            await send(user, "invalid_input")
            return
        text = (th.last_text or "").strip() or "—"
    lang = user.language
    if len(text) > 300:
        text = text[:299] + "…"
    rows = kb([btn(tr(lang, "btn_report_confirm"), f"anonrep_{thread_id}_{reason}_ok",
                   style="danger")],
              [btn(tr(lang, "btn_back"), "back_home", style=None)])
    await _show(user, tr(lang, "anon_report_confirm", reason=reason_label(lang, reason),
                         text=text), rows, None, None)


__all__ = ["open_chat_report", "handle", "anon_confirm", "anon_gate", "parse_anon",
           "REASONS", "CODES", "evidence_details"]
