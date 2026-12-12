"""v2.21: look at a file_id — what it is, and how to show it.

Two independent consumers share these helpers:

* **the bot** — the super admin pastes a ``file_id`` (copied out of the web
  panel) and the bot resolves it and sends the actual content back;
* **the web panel** — a one-shot, never-cached stream of the bytes behind a
  stored message, so a moderator can SEE the photo/video instead of only
  reading its id.

Nothing here is persisted. Bytes live for the duration of one HTTP response or
one send and are then dropped — no disk file, no DB row, no in-process cache.
The only cost of a preview is one bounded download per explicit view, which is
exactly the «یک‌بارمصرف» behaviour asked for: the browser fetches it when the
admin clicks «نمایش», the server answers with ``Cache-Control: no-store`` and
forgets it immediately.

The stored ``ChatMessage``/``AnonMessage`` rows never carry the message *kind*
for a file_id, so the kind has to be guessed from what Telegram/Bale report in
``getFile`` (``file_path`` → directory prefix, then extension) and every guess
has a ``document`` fallback.
"""
from __future__ import annotations

import re

# A single token, no whitespace, long enough that ordinary prose (or a
# public_id — "U" + 8 hex = 9 chars) can never match it. Telegram file_ids are
# base64url-ish (A–Z a–z 0–9 - _); allow the standard-base64 tail too so a
# Bale id in that shape still matches.
FILE_ID_RE = re.compile(r"^[A-Za-z0-9_\-+=/]{24,400}$")

# Telegram's file_path directory prefixes (Bale mirrors the layout).
_PATH_KINDS = (
    ("photos/", "photo"), ("photo/", "photo"),
    ("stickers/", "sticker"), ("animations/", "animation"),
    ("videos/", "video"), ("video/", "video"),
    ("voice/", "voice"), ("audio/", "audio"),
    ("documents/", "document"), ("files/", "document"),
)

_EXT_KINDS = (
    ((".jpg", ".jpeg", ".png"), "photo"),
    ((".webp",), "sticker"),
    ((".tgs",), "sticker"),
    ((".gif",), "animation"),
    ((".mp4", ".mov", ".mkv", ".webm", ".avi"), "video"),
    ((".mp3", ".m4a", ".flac", ".wav"), "audio"),
    ((".ogg", ".oga", ".opus"), "voice"),
)

_EXT_MIME = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".gif": "image/gif",
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
    ".webm": "video/webm", ".avi": "video/x-msvideo",
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".flac": "audio/flac",
    ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg",
    ".opus": "audio/ogg", ".tgs": "application/x-tgs-animation",
    ".pdf": "application/pdf", ".zip": "application/zip",
    ".txt": "text/plain; charset=utf-8", ".json": "application/json",
}

# Fallback MIME per rendering kind when the extension says nothing useful.
_KIND_MIME = {
    "photo": "image/jpeg", "sticker": "image/webp", "animation": "video/mp4",
    "video": "video/mp4", "audio": "audio/mpeg", "voice": "audio/ogg",
    "document": "application/octet-stream",
}

# Send-then-fallback order for a guessed kind: the guess, then a generic file.
SEND_KINDS: dict[str, tuple[str, ...]] = {
    "photo": ("photo", "document"), "sticker": ("sticker", "photo", "document"),
    "animation": ("animation", "video", "document"), "video": ("video", "document"),
    "audio": ("audio", "document"), "voice": ("voice", "audio", "document"),
    "document": ("document",),
}


def looks_like_file_id(text: str) -> bool:
    """True for a bare, pasteable file_id — never for prose or a command."""
    if not text or text.startswith("/"):
        return False
    return bool(FILE_ID_RE.match(text.strip()))


def kind_for(file_path: str) -> str:
    """Guess the rendering kind from ``getFile``'s ``file_path``.

    Directory prefix first (Telegram keeps ``photos/`` … ``stickers/``), then
    the extension. Unknown → ``document``, which every platform accepts.
    """
    path = (file_path or "").lower().lstrip("/")
    for prefix, kind in _PATH_KINDS:
        if path.startswith(prefix):
            return kind
    dot = path.rfind(".")
    ext = path[dot:] if dot > -1 else ""
    for exts, kind in _EXT_KINDS:
        if ext in exts:
            return kind
    return "document"


def mime_for(kind: str, file_path: str = "") -> str:
    """MIME for the response ``Content-Type`` — extension first, kind second."""
    path = (file_path or "").lower()
    dot = path.rfind(".")
    ext = path[dot:] if dot > -1 else ""
    if ext in _EXT_MIME:
        return _EXT_MIME[ext]
    return _KIND_MIME.get(kind, "application/octet-stream")


def is_viewable(kind: str) -> str:
    """Which HTML element can render this kind: img | video | audio | file."""
    if kind in ("photo", "sticker"):
        return "img"
    if kind in ("video", "animation"):
        return "video"
    if kind in ("voice", "audio"):
        return "audio"
    return "file"
