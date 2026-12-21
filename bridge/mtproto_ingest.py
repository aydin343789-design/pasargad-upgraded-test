"""
Pasargad MTProto Ingest Service (FastAPI + Telethon).

Why this exists:
  Telegram's public web view (t.me/s/<channel>) serves text, photos, albums,
  videos (<= 20 MB), voice notes, and stickers — but NEVER exposes raw download
  bytes for documents (.apk, .zip, .pdf, large videos, audio documents).

  Plug this service into Cloudflare Worker env vars:
    CONNECT_INGEST_URL   = https://your-host/ingest
    CONNECT_INGEST_TOKEN = <strong-random-secret>

  Every post (with exact formatting, albums, videos, audio, stickers, AND
  real downloadable URLs for every file type) will then appear inside Pasargad.
"""
from __future__ import annotations

import mimetypes
import os
import secrets
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from telethon import TelegramClient
from telethon.sessions import StringSession
from telethon.tl.types import (
    DocumentAttributeAudio,
    DocumentAttributeFilename,
    DocumentAttributeSticker,
    DocumentAttributeVideo,
    MessageMediaDocument,
    MessageMediaPhoto,
)

API_ID = int(os.environ.get("TG_API_ID", "0"))
API_HASH = os.environ.get("TG_API_HASH", "")
STRING_SESSION = os.environ.get("TG_SESSION", "")
INGEST_TOKEN = os.environ.get("CONNECT_INGEST_TOKEN", "")
PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "http://127.0.0.1:8080").rstrip("/")

app = FastAPI(title="Pasargad MTProto Ingest", version="1.0.0")
_client: TelegramClient | None = None


async def get_client() -> TelegramClient:
    global _client
    if _client is None:
        if not API_ID or not API_HASH or not STRING_SESSION:
            raise HTTPException(500, "TG_API_ID, TG_API_HASH, and TG_SESSION are required.")
        _client = TelegramClient(StringSession(STRING_SESSION), API_ID, API_HASH)
        await _client.connect()
    if not _client.is_connected():
        await _client.connect()
    return _client


def require_token(authorization: str = Header(default="")) -> None:
    if not INGEST_TOKEN:
        return
    expected = f"Bearer {INGEST_TOKEN}"
    if not secrets.compare_digest(authorization, expected):
        raise HTTPException(401, "unauthorized")


def _fmt_duration(seconds: int | float | None) -> str | None:
    if not seconds:
        return None
    total = max(0, int(seconds))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def _classify_document(msg: Any) -> tuple[str, str, str, str | None]:
    doc = msg.media.document
    mime = doc.mime_type or "application/octet-stream"
    name = ""
    duration: str | None = None
    kind = "file"
    for attr in doc.attributes or []:
        if isinstance(attr, DocumentAttributeFilename):
            name = attr.file_name
        elif isinstance(attr, DocumentAttributeSticker):
            kind = "sticker"
        elif isinstance(attr, DocumentAttributeVideo):
            kind = "roundvideo" if getattr(attr, "round_message", False) else "video"
            duration = _fmt_duration(attr.duration)
        elif isinstance(attr, DocumentAttributeAudio):
            kind = "voice" if getattr(attr, "voice", False) else "audio"
            duration = _fmt_duration(attr.duration)
            if not name and (attr.title or attr.performer):
                name = " - ".join(p for p in [attr.performer, attr.title] if p)
    if not name:
        ext = mimetypes.guess_extension(mime) or ""
        name = f"{kind}-{msg.id}{ext}"
    return kind, name, mime, duration


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "service": "pasargad-mtproto-ingest"}


@app.post("/ingest", dependencies=[Depends(require_token)])
async def ingest(request: Request) -> dict[str, Any]:
    body = await request.json()
    channel = str(body.get("channel") or "").strip().lstrip("@")
    limit = min(100, max(1, int(body.get("limit") or 30)))
    if not channel:
        raise HTTPException(400, "channel is required")

    client = await get_client()
    entity = await client.get_entity(channel)
    title = getattr(entity, "title", f"@{channel}")
    subscribers = getattr(entity, "participants_count", None)
    avatar_url = f"{PUBLIC_BASE_URL}/avatar/{channel}"

    posts: list[dict[str, Any]] = []
    async for msg in client.iter_messages(entity, limit=limit):
        if not msg:
            continue
        media_list: list[dict[str, Any]] = []
        link = f"https://t.me/{channel}/{msg.id}"
        file_url = f"{PUBLIC_BASE_URL}/file/{channel}/{msg.id}"

        if isinstance(msg.media, MessageMediaPhoto):
            media_list.append({
                "kind": "photo",
                "url": file_url,
                "link": link,
                "mime": "image/jpeg",
                "name": f"photo-{msg.id}.jpg",
            })
        elif isinstance(msg.media, MessageMediaDocument) and msg.media.document:
            kind, name, mime, duration = _classify_document(msg)
            media_list.append({
                "kind": kind,
                "url": file_url,
                "link": link,
                "mime": mime,
                "name": name,
                "size": int(msg.media.document.size or 0),
                "duration": duration,
            })

        text = (msg.message or "").strip()
        if not text and not media_list:
            continue
        posts.append({
            "id": str(msg.id),
            "text": text,
            "caption": "",
            "publishedAt": int(msg.date.timestamp() * 1000) if msg.date else 0,
            "media": media_list,
            "views": str(msg.views) if msg.views else None,
            "link": link,
        })

    return {
        "ok": True,
        "title": title,
        "subscribers": subscribers,
        "avatarUrl": avatar_url,
        "route": "configured-ingest",
        "posts": posts,
    }


@app.get("/avatar/{channel}")
async def channel_avatar(channel: str) -> StreamingResponse:
    client = await get_client()
    entity = await client.get_entity(channel.lstrip("@"))
    data = await client.download_profile_photo(entity, file=bytes)
    if not data:
        raise HTTPException(404, "no avatar")
    return StreamingResponse(iter([data]), media_type="image/jpeg")


@app.get("/file/{channel}/{msg_id}")
async def stream_file(channel: str, msg_id: int, request: Request) -> StreamingResponse:
    """Streams ANY Telegram file (APK, PDF, ZIP, MP4, MP3, photo) with HTTP Range support."""
    client = await get_client()
    entity = await client.get_entity(channel.lstrip("@"))
    msg = await client.get_messages(entity, ids=msg_id)
    if not msg or not msg.media:
        raise HTTPException(404, "media not found")

    if isinstance(msg.media, MessageMediaPhoto):
        mime = "image/jpeg"
        filename = f"photo-{msg_id}.jpg"
        size = 0
        raw = await client.download_media(msg, file=bytes)
        if not raw:
            raise HTTPException(404, "empty photo")
        return StreamingResponse(
            iter([raw]),
            media_type=mime,
            headers={"Content-Length": str(len(raw)), "Access-Control-Allow-Origin": "*"},
        )

    doc = msg.media.document
    kind, filename, mime, _ = _classify_document(msg)
    size = int(doc.size or 0)
    range_header = request.headers.get("range")
    offset = 0
    end = size - 1 if size else 0
    status_code = 200
    if range_header and size and range_header.startswith("bytes="):
        parts = range_header[6:].split("-")
        offset = int(parts[0]) if parts[0] else 0
        end = int(parts[1]) if len(parts) > 1 and parts[1] else size - 1
        end = min(end, size - 1)
        status_code = 206

    chunk_size = 512 * 1024
    aligned_offset = (offset // 4096) * 4096
    skip = offset - aligned_offset
    remaining = (end - offset + 1) if size else None

    async def body_iter():
        nonlocal skip, remaining
        async for chunk in client.iter_download(doc, offset=aligned_offset, request_size=chunk_size):
            if skip:
                if len(chunk) <= skip:
                    skip -= len(chunk)
                    continue
                chunk = chunk[skip:]
                skip = 0
            if remaining is not None:
                if len(chunk) >= remaining:
                    yield chunk[:remaining]
                    break
                remaining -= len(chunk)
            yield chunk

    headers = {
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Content-Disposition": f'inline; filename="{filename.replace(chr(34), "")}"',
    }
    if size:
        headers["Content-Length"] = str(end - offset + 1)
        if status_code == 206:
            headers["Content-Range"] = f"bytes {offset}-{end}/{size}"

    return StreamingResponse(body_iter(), status_code=status_code, media_type=mime, headers=headers)
