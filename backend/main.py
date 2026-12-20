"""Class chat backend.

A WhatsApp-style app for one class: 1-on-1 chats, a group chat, a class
directory (phone + email), class news, a study/homework board, a joke of
the day, and a birthday list.

Data is persisted to data.json locally. When deployed on Vercel (read-only
filesystem) it uses an Upstash KV (Redis) store if the env vars are set —
same pattern as the portfolio backend.
"""

import base64
import hashlib
import json
import os
import re
import secrets
import threading
import time
import uuid
from collections import deque
from datetime import date, datetime
from pathlib import Path
from typing import Optional

import requests
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

DATA_FILE = Path(__file__).parent / "data.json"
_lock = threading.Lock()

app = FastAPI(title="Red Peppa API")

allowed_origins = [
    "http://localhost:5174",
    "http://127.0.0.1:5174",
]
if extra_origin := os.environ.get("FRONTEND_URL"):
    allowed_origins.append(extra_origin)

# Any local port is allowed so dev tools / preview proxies work. In
# production, *.vercel.app is allowed too — Vercel hands every
# deployment a unique URL (and the frontend project has its own alias),
# so the API must accept them or every request is CORS-blocked.
# FRONTEND_ORIGIN_REGEX can whitelist additional origins if needed.
local_origin_regex = r"https?://(localhost|127\.0\.0\.1)(:\d+)?"
vercel_regex = r"https://[a-z0-9-]+\.vercel\.app"
origin_regex = f"(?:{local_origin_regex})|(?:{vercel_regex})"
if env_regex := os.environ.get("FRONTEND_ORIGIN_REGEX"):
    origin_regex = f"(?:{origin_regex})|(?:{env_regex})"

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=origin_regex,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------- persistence ----------

KV_URL = (
    os.environ.get("KV_REST_API_URL")
    or os.environ.get("UPSTASH_REDIS_REST_URL")
    or ""
).rstrip("/")
KV_TOKEN = os.environ.get("KV_REST_API_TOKEN") or os.environ.get(
    "UPSTASH_REDIS_REST_TOKEN"
) or ""
USE_KV = bool(KV_URL and KV_TOKEN)
KV_KEY = os.environ.get("KV_KEY", "red-peppa-data")
KV_VER_KEY = os.environ.get("KV_VER_KEY", "red-peppa-version")
KV_PRES_KEY = os.environ.get("KV_PRES_KEY", "red-peppa-online")
_KV_HEADERS = {"Authorization": f"Bearer {KV_TOKEN}"}

EMPTY_DATA = {
    "users": [],      # {id, name, phone, email, birthday: "MM-DD"}
    "messages": [],   # {id, sender, to ("group" or user id), text, ts}
    "news": [],       # {id, author, text, ts}
    "jokes": [],      # {id, author, text, ts}
    "study": [],      # {id, author, subject, text, ts}
    "announcements": [],  # {id, author, text, ts}
    "calls": [],      # {id, caller, callee, offer, answer, state, cand_caller, cand_callee, ts}
    "call_log": [],   # {id, caller, callee, video, ts, answered, ended_ts}
    "reports": [],    # {id, reporter, reported, message_id, message_text, ts, status}
    "warnings": [],   # {id, user, text, ts, seen}
    "typing": {},     # {chat_id: {user_id: ts}}
    "feed": [],       # {id, author, text, media, ts, likes[], comments[], pinned}
    "ai_chats": {},   # {user_id: [{role, content, ts}]} Red Peppa AI history
    "blocked_names": [],  # names that can't sign up again
    "signup_code": "",    # when set, new signups must supply it
    "errors": [],     # {ts, path, err} recent server errors (admin only)
    "chat_pins": {},  # {"group" | "dm:a:b" (sorted): message_id} pinned-in-chat
}


def load_data() -> dict:
    if not USE_KV:
        if not DATA_FILE.exists():
            return json.loads(json.dumps(EMPTY_DATA))
        data = json.loads(DATA_FILE.read_text())
    else:
        r = requests.get(f"{KV_URL}/get/{KV_KEY}", headers=_KV_HEADERS, timeout=10)
        r.raise_for_status()
        result = r.json().get("result")
        data = json.loads(result) if result else json.loads(json.dumps(EMPTY_DATA))
    for key, default in EMPTY_DATA.items():
        data.setdefault(key, default)
    return data


def save_data(data: dict) -> None:
    data["_v"] = now_ts()
    if not USE_KV:
        DATA_FILE.write_text(json.dumps(data, indent=2))
        return
    r = requests.post(
        f"{KV_URL}/set/{KV_KEY}",
        headers={**_KV_HEADERS, "Content-Type": "application/json"},
        data=json.dumps(data),
        timeout=10,
    )
    r.raise_for_status()
    # Tiny separate key so clients can check for changes without the
    # backend re-downloading the whole blob on every poll.
    rv = requests.post(
        f"{KV_URL}/set/{KV_VER_KEY}",
        headers={**_KV_HEADERS, "Content-Type": "application/json"},
        data=str(data["_v"]),
        timeout=10,
    )
    rv.raise_for_status()


def get_version() -> float:
    if not USE_KV:
        return load_data().get("_v", 0)
    r = requests.get(
        f"{KV_URL}/get/{KV_VER_KEY}", headers=_KV_HEADERS, timeout=10
    )
    r.raise_for_status()
    result = r.json().get("result")
    return float(result) if result else 0


def now_ts() -> float:
    return time.time()


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def get_user_or_404(data: dict, user_id: str) -> dict:
    for u in data["users"]:
        if u["id"] == user_id:
            return u
    raise HTTPException(status_code=404, detail="User not found")


STATUS_TTL = 24 * 3600  # statuses disappear after 24 hours


def public_user(u: dict) -> dict:
    """User record without the password hash/salt."""
    status_ts = u.get("status_ts", 0)
    status = u.get("status", "") if now_ts() - status_ts < STATUS_TTL else ""
    return {
        "id": u["id"],
        "name": u["name"],
        "phone": u["phone"],
        "email": u["email"],
        "birthday": u["birthday"],
        "status": status,
        "status_ts": status_ts if status else 0,
        "admin": bool(u.get("admin")),
        "last_seen": u.get("last_seen", 0),
        "banned_until": u.get("banned_until", 0),
        "avatar": u.get("avatar", ""),
    }


def get_admin_or_403(data: dict, uid: str) -> dict:
    u = get_user_or_404(data, uid)
    if not u.get("admin"):
        raise HTTPException(status_code=403, detail="Admin only")
    return u


def auth_any(data: dict, request: Request) -> dict:
    """Verify the x-user-id + x-token headers against a real user record."""
    uid = request.headers.get("x-user-id", "")
    u = next((x for x in data["users"] if x["id"] == uid), None)
    if (
        not u
        or u.get("pending")
        or not u.get("token")
        or request.headers.get("x-token") != u["token"]
    ):
        raise HTTPException(status_code=401, detail="Log in again")
    return u


def auth_admin(data: dict, request: Request) -> dict:
    u = auth_any(data, request)
    if not u.get("admin"):
        raise HTTPException(status_code=403, detail="Admin only")
    return u


_rate: dict[str, deque] = {}


def rate_check(key: str, max_n: int, window: float) -> None:
    """Sliding-window rate limiter, in-memory per key."""
    q = _rate.setdefault(key, deque())
    t = now_ts()
    while q and t - q[0] > window:
        q.popleft()
    if len(q) >= max_n:
        raise HTTPException(
            status_code=429, detail="Slow down — too many tries"
        )
    q.append(t)


def assert_not_banned(u: dict) -> None:
    until = u.get("banned_until", 0)
    if until == -1 or until > now_ts():
        raise HTTPException(status_code=403, detail="You are banned")


def touch_user(data: dict, uid: str) -> bool:
    """Stamp last_seen on a user (throttled to ~15s). Returns True if changed."""
    if not uid:
        return False
    for u in data["users"]:
        if u["id"] == uid:
            if now_ts() - u.get("last_seen", 0) > 15:
                u["last_seen"] = now_ts()
                return True
            return False
    return False


def hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode(), bytes.fromhex(salt), 60_000
    ).hex()


BOT_ID = "peppabot"
BOT_NAME = "🎂 Red Peppa"


# ---------- models ----------


class UserIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    password: str = Field(min_length=1, max_length=100)
    phone: str = Field(min_length=1, max_length=30)
    email: str = Field(min_length=1, max_length=120)
    birthday: str = Field(min_length=1, max_length=10)  # "MM-DD"
    code: Optional[str] = Field(default=None, max_length=40)


class UserUpdate(BaseModel):
    phone: Optional[str] = Field(default=None, max_length=30)
    email: Optional[str] = Field(default=None, max_length=120)
    birthday: Optional[str] = Field(default=None, max_length=10)
    password: Optional[str] = Field(default=None, max_length=100)
    status: Optional[str] = Field(default=None, max_length=120)
    avatar: Optional[str] = Field(default=None, max_length=200)


class LoginIn(BaseModel):
    name: str = Field(min_length=1)
    password: str = Field(min_length=1)


class MessageIn(BaseModel):
    sender: str
    to: str  # "group" or a user id
    text: str = Field(default="", max_length=2000)
    kind: str = Field(default="text", max_length=10)
    media: str = Field(default="", max_length=2000)
    file_name: str = Field(default="", max_length=200)
    poll: Optional[dict] = None  # {question, options[]} for kind="poll"
    wave: Optional[list[float]] = None  # amplitude bars for audio messages
    reply_to: Optional[dict] = None  # {name, text} snapshot of quoted message
    fwd: bool = False  # marks a forwarded message


class MediaIn(BaseModel):
    data: str = Field(min_length=10, max_length=4_000_000)  # data URL
    name: str = Field(default="", max_length=120)  # original filename


class PostIn(BaseModel):
    author: str
    text: str = Field(min_length=1, max_length=2000)


class StudyIn(BaseModel):
    author: str
    subject: str = Field(default="", max_length=60)
    text: str = Field(min_length=1, max_length=2000)


# ---------- users / directory ----------


@app.get("/api/users")
def list_users(request: Request):
    data = load_data()
    auth_any(data, request)
    return {
        "users": sorted(
            (
                public_user(u)
                for u in data["users"]
                if not u.get("pending")
            ),
            key=lambda u: u["name"].lower(),
        )
    }


@app.post("/api/login")
def login(creds: LoginIn, request: Request):
    rate_check(f"login:{request.client.host}", 10, 60)
    data = load_data()
    for u in data["users"]:
        if u["name"].lower() == creds.name.strip().lower():
            if hash_password(creds.password, u["pw_salt"]) == u["pw_hash"]:
                if u.get("pending"):
                    raise HTTPException(
                        status_code=403,
                        detail="Waiting for the admin to approve your account",
                    )
                u["last_seen"] = now_ts()
                u.setdefault("token", secrets.token_hex(16))
                save_data(data)
                return {**public_user(u), "token": u["token"]}
            break
    raise HTTPException(status_code=401, detail="Wrong name or password")


@app.post("/api/users", status_code=201)
def create_user(user: UserIn, request: Request):
    rate_check(f"signup:{request.client.host}", 10, 300)
    with _lock:
        data = load_data()
        name = user.name.strip()
        if name.lower() in {n.lower() for n in data.get("blocked_names", [])}:
            raise HTTPException(
                status_code=403, detail="That name can't be used"
            )
        required_code = data.get("signup_code", "").strip()
        if required_code and (user.code or "").strip() != required_code:
            raise HTTPException(
                status_code=403, detail="Wrong class code — ask the admin"
            )
        if any(u["name"].lower() == name.lower() for u in data["users"]):
            raise HTTPException(status_code=409, detail="That name is already taken")
        if user.birthday:
            try:
                datetime.strptime(user.birthday, "%m-%d")
            except ValueError:
                raise HTTPException(
                    status_code=400, detail="Birthday must be MM-DD (e.g. 03-14)"
                )
        salt = secrets.token_hex(16)
        record = {
            "id": new_id(),
            "name": name,
            "phone": user.phone.strip(),
            "email": user.email.strip(),
            "birthday": user.birthday.strip(),
            "pw_salt": salt,
            "pw_hash": hash_password(user.password, salt),
            "pending": True,  # needs admin approval before logging in
            "requested_ts": now_ts(),
        }
        # Bootstrap: the very first account in an empty database becomes
        # the admin — needed to recover from a wiped store, since no
        # admin would exist to approve anyone.
        if not data["users"]:
            record["pending"] = False
            record["admin"] = True
        data["users"].append(record)
        save_data(data)
        admins = [u["id"] for u in data["users"] if u.get("admin")]
        push_payload = {
            "title": "👋 Join request",
            "body": f"{name} wants to join the class",
            "tag": "join-request",
        }
    _push_async(admins, push_payload)
    return {"pending": True, "name": name}


@app.put("/api/users/{user_id}")
def update_user(user_id: str, update: UserUpdate, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != user_id and not actor.get("admin"):
            raise HTTPException(status_code=403, detail="Not your account")
        user = get_user_or_404(data, user_id)
        if update.birthday is not None:
            if update.birthday:
                try:
                    datetime.strptime(update.birthday, "%m-%d")
                except ValueError:
                    raise HTTPException(
                        status_code=400, detail="Birthday must be MM-DD (e.g. 03-14)"
                    )
            user["birthday"] = update.birthday.strip()
        if update.phone is not None:
            user["phone"] = update.phone.strip()
        if update.email is not None:
            user["email"] = update.email.strip()
        if update.password:
            user["pw_salt"] = secrets.token_hex(16)
            user["pw_hash"] = hash_password(update.password, user["pw_salt"])
        if update.status is not None:
            user["status"] = update.status.strip()
            user["status_ts"] = now_ts()
        if update.avatar is not None:
            av = update.avatar.strip()
            if av and not (
                av.startswith("media:")
                or av.startswith("/avatars/")
                or av.startswith("http://")
                or av.startswith("https://")
            ):
                raise HTTPException(
                    status_code=400, detail="Avatar must be an uploaded image"
                )
            user["avatar"] = av
        save_data(data)
    return public_user(user)


@app.delete("/api/users/{user_id}", status_code=204)
def delete_user(user_id: str, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != user_id and not actor.get("admin"):
            raise HTTPException(status_code=403, detail="Not your account")
        get_user_or_404(data, user_id)
        data["users"] = [u for u in data["users"] if u["id"] != user_id]
        save_data(data)


# ---------- messages ----------


@app.get("/api/messages/group")
def group_messages(request: Request, since: float = 0, me: str = ""):
    data = load_data()
    actor = auth_any(data, request)
    if me and actor["id"] != me:
        raise HTTPException(status_code=403, detail="Not your account")
    names = {u["id"]: u["name"] for u in data["users"]}
    all_ids = set(names)
    names[BOT_ID] = BOT_NAME
    changed = touch_user(data, me)
    msgs = []
    for m in data["messages"]:
        if m["to"] != "group" or m["ts"] <= since:
            continue
        seen_by = m.setdefault("seen_by", {})
        if me and me in all_ids and me != m["sender"] and me not in seen_by:
            seen_by[me] = now_ts()
            changed = True
        seen = all(uid == m["sender"] or uid in seen_by for uid in all_ids)
        msgs.append(
            {
                **m,
                "sender_name": names.get(m["sender"], "?"),
                "poll_names": (
                    {
                        uid: names.get(uid, "?")
                        for uid in (m.get("poll") or {}).get("votes", {})
                    }
                    if m.get("kind") == "poll"
                    else {}
                ),
                "seen": seen,
                "seen_details": [
                    {"name": names.get(uid, "?"), "ts": ts}
                    for uid, ts in seen_by.items()
                    if uid != m["sender"]
                ],
            }
        )
    if changed:
        save_data(data)
    cutoff = now_ts() - 8
    typing = [
        names.get(uid, "?")
        for uid, ts in data.get("typing", {}).get("group", {}).items()
        if ts > cutoff and uid != me
    ]
    return {"messages": msgs, "typing": typing, "pinned": _pinned_msg(data, "group", names)}


@app.get("/api/messages/dm/{other_id}")
def dm_messages(other_id: str, request: Request, me: str = "", since: float = 0):
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != me:
        raise HTTPException(status_code=403, detail="Not your conversation")
    get_user_or_404(data, other_id)
    users = {u["id"]: u for u in data["users"]}
    names = {uid: u["name"] for uid, u in users.items()}
    pair = {me, other_id}
    changed = touch_user(data, me)
    msgs = []
    for m in data["messages"]:
        if m["to"] == "group" or {m["sender"], m["to"]} != pair or m["ts"] <= since:
            continue
        seen_by = m.setdefault("seen_by", {})
        if m["to"] == me and me not in seen_by:
            seen_by[me] = now_ts()
            changed = True
        msgs.append(
            {
                **m,
                "sender_name": names.get(m["sender"], "?"),
                "poll_names": (
                    {
                        uid: names.get(uid, "?")
                        for uid in (m.get("poll") or {}).get("votes", {})
                    }
                    if m.get("kind") == "poll"
                    else {}
                ),
                "seen": other_id in seen_by,
                "seen_details": [
                    {"name": names.get(uid, "?"), "ts": ts}
                    for uid, ts in seen_by.items()
                    if uid != m["sender"]
                ],
            }
        )
    if changed:
        save_data(data)
    cutoff = now_ts() - 8
    ts = data.get("typing", {}).get(me, {}).get(other_id, 0)
    typing = [names.get(other_id, "?")] if ts > cutoff else []
    peer = users.get(other_id, {})
    peer_seen = peer.get("last_seen", 0) or max(
        (m["ts"] for m in data["messages"] if m["sender"] == other_id),
        default=0,
    )
    return {
        "messages": msgs,
        "typing": typing,
        "peer_last_seen": peer_seen,
        "peer_avatar": peer.get("avatar", ""),
        "pinned": _pinned_msg(data, "dm:" + ":".join(sorted([me, other_id])), names),
    }


class TypingIn(BaseModel):
    user: str
    to: str


@app.post("/api/typing", status_code=204)
def set_typing(body: TypingIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        rate_check(f"typing:{body.user}", 30, 10)
        touch_user(data, body.user)
        t = data.setdefault("typing", {})
        cutoff = now_ts() - 30
        for chat_key in t:
            t[chat_key] = {
                uid: ts for uid, ts in t[chat_key].items() if ts > cutoff
            }
        t.setdefault(body.to, {})[body.user] = now_ts()
        save_data(data)


# ---------- media (photos / gifs) ----------

MEDIA_DIR = Path(__file__).parent / "media"
MEDIA_PREFIX = "red-peppa-media:"


ALLOWED_MEDIA_PREFIXES = (
    "data:image/",
    "data:audio/",
    "data:video/mp4",
    "data:application/pdf",
    "data:application/zip",
    "data:application/msword",
    "data:application/vnd.",  # office docs (docx, xlsx…)
    "data:application/octet-stream",
    "data:text/plain",
)


@app.post("/api/media", status_code=201)
def upload_media(media: MediaIn, request: Request):
    data = load_data()
    actor = auth_any(data, request)
    rate_check(f"media:{actor['id']}", 8, 60)
    if not media.data.startswith(ALLOWED_MEDIA_PREFIXES):
        raise HTTPException(
            status_code=400, detail="That file type isn't allowed"
        )
    mid = new_id()
    blob = json.dumps({"data": media.data, "name": media.name})
    if USE_KV:
        r = requests.post(
            f"{KV_URL}/set/{MEDIA_PREFIX}{mid}",
            headers={**_KV_HEADERS, "Content-Type": "application/json"},
            data=blob,
            timeout=15,
        )
        r.raise_for_status()
    else:
        MEDIA_DIR.mkdir(exist_ok=True)
        (MEDIA_DIR / mid).write_text(blob)
    return {"id": mid}


@app.get("/api/media/{media_id}")
def get_media(media_id: str):
    if not media_id.isalnum() or len(media_id) > 20:
        raise HTTPException(status_code=404, detail="Not found")
    if USE_KV:
        r = requests.get(
            f"{KV_URL}/get/{MEDIA_PREFIX}{media_id}", headers=_KV_HEADERS, timeout=10
        )
        result = r.json().get("result")
        if result is None:
            raise HTTPException(status_code=404, detail="Not found")
        raw = result
    else:
        f = MEDIA_DIR / media_id
        if not f.exists():
            raise HTTPException(status_code=404, detail="Not found")
        raw = f.read_text().strip()
    try:
        blob = json.loads(raw)
        data_url = blob["data"] if isinstance(blob, dict) else blob
        header, b64 = data_url.split(",", 1)
        mime = header[5:].split(";")[0] or "image/jpeg"
        fname = (blob.get("name") or "") if isinstance(blob, dict) else ""
        headers = {}
        if fname and not mime.startswith(("image/", "audio/")):
            safe = "".join(c for c in fname if c.isalnum() or c in " .-_")[:80]
            headers["Content-Disposition"] = f'inline; filename="{safe}"'
        return Response(
            content=base64.b64decode(b64), media_type=mime, headers=headers
        )
    except Exception:
        raise HTTPException(status_code=404, detail="Not found")


# ---------- web push notifications ----------


def _vapid(data: dict) -> dict:
    """Generate-once VAPID keypair, persisted in the data store."""
    if "vapid" not in data:
        from cryptography.hazmat.primitives import serialization
        from py_vapid import Vapid

        v = Vapid()
        v.generate_keys()
        pub = v.public_key.public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        data["vapid"] = {
            "private": v.private_pem().decode(),
            "public": base64.urlsafe_b64encode(pub).rstrip(b"=").decode(),
        }
    return data["vapid"]


def _push_worker(recipients: list, payload: dict) -> None:
    """Runs in a thread: fires web-push at subscribed users, prunes dead subs."""
    try:
        from py_vapid import Vapid
        from pywebpush import WebPushException, webpush
    except ImportError:
        return
    with _lock:
        data = load_data()
        vapid = data.get("vapid")
        subs = data.get("push_subs", {})
        if not vapid or not subs:
            return
        try:
            vv = Vapid.from_pem(vapid["private"].encode())
        except Exception:
            return
        body = json.dumps(payload)
        dirty = False
        for uid in recipients:
            for ep, sub in list(subs.get(uid, {}).items()):
                try:
                    webpush(
                        subscription_info=sub,
                        data=body,
                        vapid_private_key=vv,
                        vapid_claims={"sub": "mailto:admin@redpeppa.app"},
                        ttl=120,
                        timeout=8,
                    )
                except WebPushException as e:
                    code = e.response.status_code if e.response is not None else 0
                    if code in (404, 410):  # subscription dead — drop it
                        subs.get(uid, {}).pop(ep, None)
                        dirty = True
                except Exception:
                    pass
        if dirty:
            save_data(data)


def _push_async(recipients: list, payload: dict) -> None:
    if recipients:
        threading.Thread(
            target=_push_worker, args=(recipients, payload), daemon=True
        ).start()


def _check_birthdays() -> None:
    """Auto-post 🎂 to the group on kids' birthdays. Claims the day
    atomically (KV setnx / local flag) so it can't double-post, then the
    actual post + push runs once — triggered by any chat_list poll."""
    today = date.today()
    mmdd = today.strftime("%m-%d")
    if USE_KV:
        try:
            r = requests.get(
                f"{KV_URL}/setnx/bdayfired-{today.isoformat()}/1",
                headers=_KV_HEADERS,
                timeout=8,
            )
            if r.json().get("result") != 1:  # already fired today
                return
        except Exception:
            return
    with _lock:
        data = load_data()
        if not USE_KV:
            if data.get("bday_fired") == today.isoformat():
                return
            data["bday_fired"] = today.isoformat()
        kids = [
            u
            for u in data["users"]
            if not u.get("pending") and u.get("birthday") == mmdd
        ]
        for u in kids:
            data["messages"].append(
                {
                    "id": new_id(),
                    "sender": BOT_ID,
                    "to": "group",
                    "text": f"🎂 Happy birthday, {u['name']}! 🎉",
                    "kind": "text",
                    "poll": None,
                    "file_name": "",
                    "media": "",
                    "wave": [],
                    "reactions": [],
                    "reply_to": None,
                    "ts": now_ts(),
                }
            )
        recipients = [u["id"] for u in data["users"] if not u.get("pending")]
        save_data(data)
    if not kids:
        return
    names = " and ".join(u["name"] for u in kids)
    _push_async(
        recipients,
        {
            "title": "🎂 Birthday today!",
            "body": f"It's {names}'s birthday — wish them a good one! 🎉",
            "tag": "birthday",
            "chat": "group",
        },
    )


class PushSubIn(BaseModel):
    endpoint: str
    keys: dict = Field(default_factory=dict)


@app.get("/api/push/key")
def push_key(request: Request):
    with _lock:
        data = load_data()
        auth_any(data, request)
        vapid = _vapid(data)
        save_data(data)
    return {"key": vapid["public"]}


@app.post("/api/push/subscribe", status_code=201)
def push_subscribe(sub: PushSubIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if not sub.endpoint.startswith("https://"):
            raise HTTPException(status_code=400, detail="Bad subscription")
        data.setdefault("push_subs", {}).setdefault(actor["id"], {})[
            sub.endpoint
        ] = {
            "endpoint": sub.endpoint,
            "keys": {
                "p256dh": str(sub.keys.get("p256dh", "")),
                "auth": str(sub.keys.get("auth", "")),
            },
        }
        save_data(data)
    return {"ok": True}


@app.delete("/api/push/subscribe", status_code=204)
def push_unsubscribe(request: Request, endpoint: str = ""):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        subs = data.get("push_subs", {}).get(actor["id"], {})
        if endpoint:
            subs.pop(endpoint, None)
        else:
            subs.clear()
        save_data(data)


@app.post("/api/messages", status_code=201)
def send_message(msg: MessageIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != msg.sender:
            raise HTTPException(status_code=403, detail="Not your account")
        sender = actor
        assert_not_banned(sender)
        rate_check(f"msg:{msg.sender}", 8, 10)
        touch_user(data, msg.sender)
        if msg.to != "group":
            get_user_or_404(data, msg.to)
        text = msg.text.strip()
        kind = (
            msg.kind
            if msg.kind
            in ("text", "image", "sticker", "audio", "file", "poll")
            else "text"
        )
        media = msg.media.strip()
        if kind in ("text", "sticker") and not text:
            raise HTTPException(status_code=400, detail="Message text is required")
        if kind in ("image", "audio", "file") and not (
            media.startswith("media:")
            or media.startswith("http://")
            or media.startswith("https://")
            or media.startswith("/")
        ):
            raise HTTPException(
                status_code=400, detail="Media message needs a media id or URL"
            )
        if text and any(
            m["sender"] == msg.sender
            and m["to"] == msg.to
            and m.get("text") == text
            and now_ts() - m["ts"] < 6
            for m in data["messages"][-60:]
        ):
            raise HTTPException(
                status_code=429, detail="Same message sent twice"
            )
        poll_rec = None
        if kind == "poll":
            p = msg.poll or {}
            question = str(p.get("question", "")).strip()[:200]
            options = [
                str(o).strip()[:80] for o in p.get("options", []) if str(o).strip()
            ][:8]
            if not question or len(options) < 2:
                raise HTTPException(
                    status_code=400,
                    detail="A poll needs a question and 2+ options",
                )
            poll_rec = {"question": question, "options": options, "votes": {}}
        record = {
            "id": new_id(),
            "sender": msg.sender,
            "to": msg.to,
            "text": text,
            "kind": kind,
            "poll": poll_rec,
            "file_name": msg.file_name.strip() if kind == "file" else "",
            "media": media if kind in ("image", "audio", "file") else "",
            "wave": [
                max(0.0, min(1.0, float(x)))
                for x in (msg.wave or [])[:60]
            ]
            if kind == "audio"
            else [],
            "reactions": [],  # [{user, emoji}]
            "starred_by": [],  # [user_id] who starred this message
            "fwd": bool(msg.fwd),
            "reply_to": msg.reply_to,
            "ts": now_ts(),
        }
        data["messages"].append(record)
        save_data(data)
        push_body = text or {
            "image": "📷 Photo",
            "audio": "🎤 Voice message",
            "file": f"📎 {record['file_name'] or 'File'}",
            "poll": f"📊 {poll_rec['question']}" if poll_rec else "📊 Poll",
            "sticker": "Sticker",
        }.get(kind, "New message")
        if msg.to == "group":
            push_recipients = [
                u["id"]
                for u in data["users"]
                if u["id"] != msg.sender
                and not u.get("pending")
                and "group" not in u.get("muted", [])
            ]
        else:
            target = next(
                (u for u in data["users"] if u["id"] == msg.to), None
            )
            push_recipients = (
                [msg.to]
                if target and msg.sender not in target.get("muted", [])
                else []
            )
        push_payload = {
            "title": sender["name"],
            "body": push_body[:150],
            "tag": f"chat-{msg.to}",
            "chat": msg.to,
        }
    _push_async(push_recipients, push_payload)
    return record


class MessageEdit(BaseModel):
    text: str = Field(min_length=1)


@app.patch("/api/messages/{message_id}")
def edit_message(message_id: str, body: MessageEdit, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        msg = next(
            (m for m in data["messages"] if m["id"] == message_id), None
        )
        if msg is None:
            raise HTTPException(status_code=404, detail="Message not found")
        if msg["sender"] != actor["id"] and not actor.get("admin"):
            raise HTTPException(status_code=403, detail="Not your message")
        if msg.get("kind", "text") != "text":
            raise HTTPException(
                status_code=400, detail="Only text messages can be edited"
            )
        msg["text"] = body.text
        msg["edited"] = True
        save_data(data)
        return msg


@app.delete("/api/messages/{message_id}", status_code=204)
def delete_message(message_id: str, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        msg = next(
            (m for m in data["messages"] if m["id"] == message_id), None
        )
        if msg is None:
            raise HTTPException(status_code=404, detail="Message not found")
        if msg["sender"] != actor["id"] and not actor.get("admin"):
            raise HTTPException(status_code=403, detail="Not your message")
        data["messages"] = [
            m for m in data["messages"] if m["id"] != message_id
        ]
        save_data(data)
    media = msg.get("media", "")
    if media.startswith("media:"):
        mid = media[6:]
        if USE_KV:
            requests.post(
                f"{KV_URL}/del/{MEDIA_PREFIX}{mid}", headers=_KV_HEADERS, timeout=10
            )
        else:
            (MEDIA_DIR / mid).unlink(missing_ok=True)


@app.get("/api/chats/{user_id}")
def chat_list(user_id: str, request: Request):
    """For the chat list tab: every classmate + the group, with the last
    message and unread-ish info (just last message + timestamp)."""
    _check_birthdays()  # before load_data so a stale snapshot can't wipe it
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != user_id:
        raise HTTPException(status_code=403, detail="Not your account")
    users = {u["id"]: u for u in data["users"]}
    pinned = set(actor.get("pinned", []))
    muted = set(actor.get("muted", []))
    archived = set(actor.get("archived", []))
    if touch_user(data, user_id):
        save_data(data)

    last_group = None
    last_dm: dict[str, dict] = {}
    last_active: dict[str, float] = {}
    unread: dict[str, int] = {}
    for m in data["messages"]:
        last_active[m["sender"]] = max(
            last_active.get(m["sender"], 0), m["ts"]
        )
        seen_by = m.get("seen_by", {})
        if m["to"] == "group":
            last_group = m
            if m["sender"] != user_id and user_id not in seen_by:
                unread["group"] = unread.get("group", 0) + 1
        elif m["sender"] == user_id and m["to"] == user_id:
            last_dm[user_id] = m  # Saved Messages (self-chat)
        elif m["sender"] == user_id:
            last_dm[m["to"]] = m
        elif m["to"] == user_id:
            last_dm[m["sender"]] = m
            if user_id not in seen_by:
                unread[m["sender"]] = unread.get(m["sender"], 0) + 1

    all_ids = set(users)
    chats = []
    for uid, u in users.items():
        if uid == user_id:
            continue
        last = last_dm.get(uid)
        chats.append(
            {
                "id": uid,
                "name": u["name"],
                "group": False,
                "last_text": last["text"] if last else "",
                "last_ts": last["ts"] if last else 0,
                "last_kind": last.get("kind", "text") if last else "text",
                "last_mine": bool(last and last["sender"] == user_id),
                "seen": bool(last and last["sender"] == user_id and uid in last.get("seen_by", {})),
                "last_seen": u.get("last_seen", 0) or last_active.get(uid, 0),
                "pinned": uid in pinned,
                "muted": uid in muted,
                "archived": uid in archived,
                "avatar": u.get("avatar", ""),
                "unread": min(unread.get(uid, 0), 99),
            }
        )
    # Self-chat — a chat with yourself, like WhatsApp's "You".
    last_self = last_dm.get(user_id)
    chats.append(
        {
            "id": user_id,
            "name": f"{actor['name']} (You)",
            "group": False,
            "saved": True,
            "last_text": last_self["text"] if last_self else "",
            "last_ts": last_self["ts"] if last_self else 0,
            "last_kind": last_self.get("kind", "text") if last_self else "text",
            "last_mine": True,
            "seen": True,
            "last_seen": 0,
            "pinned": user_id in pinned,
            "muted": user_id in muted,
            "archived": user_id in archived,
            "avatar": actor.get("avatar", ""),
            "unread": 0,
        }
    )
    group_seen = bool(
        last_group
        and last_group["sender"] == user_id
        and all(
            uid == user_id or uid in last_group.get("seen_by", {}) for uid in all_ids
        )
    )
    chats.insert(
        0,
        {
            "id": "group",
            "name": "Class Group",
            "group": True,
            "last_text": last_group["text"] if last_group else "",
            "last_ts": last_group["ts"] if last_group else 0,
            "last_kind": last_group.get("kind", "text") if last_group else "text",
            "last_mine": bool(last_group and last_group["sender"] == user_id),
            "seen": group_seen,
            "pinned": "group" in pinned,
            "muted": "group" in muted,
            "archived": "group" in archived,
            "unread": min(unread.get("group", 0), 99),
        },
    )
    # Class Group is always on top; then pinned chats, then most recent.
    chats.sort(key=lambda c: (not c["group"], not c["pinned"], -c["last_ts"]))
    return {"chats": chats}


class ChatPrefIn(BaseModel):
    chat: str
    key: str  # "pinned" | "muted" | "archived"
    on: bool


@app.post("/api/users/{user_id}/chat-pref")
def set_chat_pref(user_id: str, body: ChatPrefIn, request: Request):
    """Pin, mute, or archive a conversation for this user."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != user_id:
            raise HTTPException(status_code=403, detail="Not your account")
        if body.key not in ("pinned", "muted", "archived"):
            raise HTTPException(status_code=400, detail="Bad pref")
        if body.chat == "group" and body.key == "archived" and body.on:
            raise HTTPException(
                status_code=400, detail="The class group can't be archived"
            )
        if body.chat != "group":
            get_user_or_404(data, body.chat)
        u = get_user_or_404(data, user_id)
        lst = u.setdefault(body.key, [])
        if body.on and body.chat not in lst:
            lst.append(body.chat)
        elif not body.on:
            u[body.key] = [c for c in lst if c != body.chat]
        save_data(data)
    return {"ok": True}


# ---------- news ----------


@app.get("/api/news")
def list_news(request: Request):
    data = load_data()
    auth_any(data, request)
    names = {u["id"]: u["name"] for u in data["users"]}
    items = [
        {**n, "author_name": names.get(n["author"], "?")}
        for n in data["news"]
    ]
    items.sort(key=lambda n: n["ts"], reverse=True)
    return {"news": items}


@app.post("/api/news", status_code=201)
def post_news(post: PostIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != post.author:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"post:{post.author}", 6, 60)
        record = {
            "id": new_id(),
            "author": post.author,
            "text": post.text.strip(),
            "ts": now_ts(),
        }
        data["news"].append(record)
        save_data(data)
    return record


# ---------- announcements ----------


@app.get("/api/announcements")
def list_announcements(request: Request):
    data = load_data()
    auth_any(data, request)
    names = {u["id"]: u["name"] for u in data["users"]}
    items = [
        {**a, "author_name": names.get(a["author"], "?")}
        for a in data["announcements"]
    ]
    items.sort(key=lambda a: a["ts"], reverse=True)
    return {"announcements": items}


@app.post("/api/announcements", status_code=201)
def post_announcement(post: PostIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != post.author:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"post:{post.author}", 6, 60)
        record = {
            "id": new_id(),
            "author": post.author,
            "text": post.text.strip(),
            "ts": now_ts(),
        }
        data["announcements"].append(record)
        save_data(data)
    return record


# ---------- study board ----------


@app.get("/api/study")
def list_study(request: Request):
    data = load_data()
    auth_any(data, request)
    names = {u["id"]: u["name"] for u in data["users"]}
    items = [
        {**s, "author_name": names.get(s["author"], "?")}
        for s in data["study"]
    ]
    items.sort(key=lambda s: s["ts"], reverse=True)
    return {"posts": items}


@app.post("/api/study", status_code=201)
def post_study(post: StudyIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != post.author:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"post:{post.author}", 6, 60)
        record = {
            "id": new_id(),
            "author": post.author,
            "subject": post.subject.strip(),
            "text": post.text.strip(),
            "ts": now_ts(),
        }
        data["study"].append(record)
        save_data(data)
    return record


# ---------- jokes ----------


@app.get("/api/jokes")
def list_jokes(request: Request):
    data = load_data()
    auth_any(data, request)
    names = {u["id"]: u["name"] for u in data["users"]}
    jokes = [{**j, "author_name": names.get(j["author"], "?")} for j in data["jokes"]]
    jokes.sort(key=lambda j: j["ts"], reverse=True)

    joke_of_the_day = None
    if jokes:
        idx = date.today().toordinal() % len(jokes)
        # jokes is newest-first; index into the chronological list instead
        chronological = list(reversed(jokes))
        joke_of_the_day = chronological[idx]

    return {"joke_of_the_day": joke_of_the_day, "jokes": jokes}


@app.post("/api/jokes", status_code=201)
def post_joke(post: PostIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != post.author:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"post:{post.author}", 6, 60)
        record = {
            "id": new_id(),
            "author": post.author,
            "text": post.text.strip(),
            "ts": now_ts(),
        }
        data["jokes"].append(record)
        save_data(data)
    return record


# ---------- birthdays ----------


@app.get("/api/birthdays")
def list_birthdays(request: Request):
    data = load_data()
    auth_any(data, request)
    today = date.today()
    result = []
    for u in data["users"]:
        if not u.get("birthday"):
            continue
        try:
            month, day = (int(p) for p in u["birthday"].split("-"))
        except ValueError:
            continue
        try:
            next_bday = date(today.year, month, day)
        except ValueError:
            continue  # e.g. Feb 29 stored as 02-29 on a non-leap year edge
        if next_bday < today:
            try:
                next_bday = date(today.year + 1, month, day)
            except ValueError:
                continue
        result.append(
            {
                "id": u["id"],
                "name": u["name"],
                "birthday": u["birthday"],
                "days_until": (next_bday - today).days,
                "today": next_bday == today,
            }
        )
    result.sort(key=lambda b: b["days_until"])
    return {"birthdays": result}


class ReactIn(BaseModel):
    user: str
    emoji: str = Field(min_length=1, max_length=8)


@app.post("/api/messages/{message_id}/react")
def react_message(message_id: str, body: ReactIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        rate_check(f"react:{body.user}", 15, 10)
        msg = next(
            (m for m in data["messages"] if m["id"] == message_id), None
        )
        if msg is None:
            raise HTTPException(status_code=404, detail="Message not found")
        get_user_or_404(data, body.user)
        reactions = msg.setdefault("reactions", [])
        existing = next(
            (r for r in reactions if r["user"] == body.user), None
        )
        if existing:
            reactions.remove(existing)
            if existing["emoji"] == body.emoji:
                save_data(data)
                return msg  # same emoji again = toggle off
        reactions.append({"user": body.user, "emoji": body.emoji})
        save_data(data)
        return msg


class MsgFlagIn(BaseModel):
    user: str
    on: bool = True


def _chat_key(msg: dict) -> str:
    if msg["to"] == "group":
        return "group"
    return "dm:" + ":".join(sorted([msg["sender"], msg["to"]]))


@app.post("/api/messages/{message_id}/star")
def star_message(message_id: str, body: MsgFlagIn, request: Request):
    """Star/unstar a message for yourself (starred list is per-user)."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        msg = next(
            (m for m in data["messages"] if m["id"] == message_id), None
        )
        if msg is None:
            raise HTTPException(status_code=404, detail="Message not found")
        starred = msg.setdefault("starred_by", [])
        if body.on and body.user not in starred:
            starred.append(body.user)
        elif not body.on and body.user in starred:
            starred.remove(body.user)
        save_data(data)
        return msg


@app.post("/api/messages/{message_id}/pin")
def pin_message(message_id: str, body: MsgFlagIn, request: Request):
    """Pin/unpin a message to the top of its chat."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        msg = next(
            (m for m in data["messages"] if m["id"] == message_id), None
        )
        if msg is None:
            raise HTTPException(status_code=404, detail="Message not found")
        key = _chat_key(msg)
        pins = data.setdefault("chat_pins", {})
        if body.on:
            pins[key] = {"id": message_id, "by": body.user, "ts": now_ts()}
        else:
            pins.pop(key, None)
        save_data(data)
        return {"pinned": pins.get(key)}


def _pinned_msg(data: dict, key: str, names: dict):
    pin = data.get("chat_pins", {}).get(key)
    if not pin:
        return None
    msg = next(
        (m for m in data["messages"] if m["id"] == pin.get("id")), None
    )
    if msg is None:
        return None
    return {
        "id": msg["id"],
        "sender_name": names.get(msg["sender"], "?"),
        "text": msg.get("text", ""),
        "kind": msg.get("kind", "text"),
        "file_name": msg.get("file_name", ""),
        "by": names.get(pin.get("by"), "?"),
    }


@app.get("/api/messages/starred/{user_id}")
def starred_messages(user_id: str, request: Request):
    """The user's starred messages across all chats."""
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != user_id:
        raise HTTPException(status_code=403, detail="Not your account")
    names = {u["id"]: u["name"] for u in data["users"]}
    out = []
    for m in data["messages"]:
        if user_id not in m.get("starred_by", []):
            continue
        if m["to"] == "group":
            chat_label, chat_id = "Class Group", "group"
        else:
            other = m["to"] if m["sender"] == user_id else m["sender"]
            chat_label, chat_id = names.get(other, "?"), other
        out.append(
            {
                "id": m["id"],
                "ts": m["ts"],
                "kind": m.get("kind", "text"),
                "text": m.get("text", ""),
                "file_name": m.get("file_name", ""),
                "sender_name": names.get(m["sender"], "?"),
                "chat_label": chat_label,
                "chat_id": chat_id,
            }
        )
    out.sort(key=lambda x: x["ts"], reverse=True)
    return {"messages": out[:100]}


class VoteIn(BaseModel):
    user: str
    option: int = Field(ge=0, le=7)


@app.post("/api/messages/{message_id}/vote")
def vote_poll(message_id: str, body: VoteIn, request: Request):
    """Cast/change a vote on a poll message."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        msg = next(
            (m for m in data["messages"] if m["id"] == message_id), None
        )
        if msg is None or msg.get("kind") != "poll" or not msg.get("poll"):
            raise HTTPException(status_code=404, detail="Poll not found")
        if body.option >= len(msg["poll"]["options"]):
            raise HTTPException(status_code=400, detail="Bad option")
        msg["poll"].setdefault("votes", {})[body.user] = body.option
        save_data(data)
        return msg


@app.get("/api/messages/search")
def search_messages(request: Request, me: str = "", q: str = ""):
    """Search the messages this user can see (group + their DMs)."""
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != me:
        raise HTTPException(status_code=403, detail="Not your account")
    query = q.strip().lower()
    if len(query) < 2:
        return {"results": []}
    users = {u["id"]: u for u in data["users"]}
    names = {uid: u["name"] for uid, u in users.items()}
    names[BOT_ID] = BOT_NAME
    results = []
    for m in reversed(data["messages"]):
        in_group = m["to"] == "group"
        in_dm = me in (m["sender"], m["to"])
        if not in_group and not in_dm:
            continue
        hay = " ".join(
            filter(None, [m.get("text"), m.get("file_name"),
                          (m.get("poll") or {}).get("question")])
        ).lower()
        if query not in hay:
            continue
        if in_group:
            chat_id, chat_name = "group", "Class Group"
        else:
            other = m["to"] if m["sender"] == me else m["sender"]
            chat_id = other
            chat_name = (
                f"{names.get(other, '?')} (You)"
                if other == me
                else names.get(other, "?")
            )
        results.append(
            {
                "id": m["id"],
                "chat_id": chat_id,
                "chat_name": chat_name,
                "sender_name": names.get(m["sender"], "?"),
                "text": m.get("text") or m.get("file_name") or "📷 Photo",
                "kind": m.get("kind", "text"),
                "ts": m["ts"],
            }
        )
        if len(results) >= 30:
            break
    return {"results": results}


# ---------- gif search (proxied so the key isn't in the bundle) ----------

GIPHY_KEY = os.environ.get(
    "GIPHY_API_KEY", "GlVGYHkr3WSBnllca54iNt0yFbjz7L65"
)


@app.get("/api/gifs/search")
def gif_search(request: Request, q: str = "", limit: int = 20):
    """Search GIPHY (or trending when no query). Returns simplified URLs."""
    data = load_data()
    actor = auth_any(data, request)
    rate_check(f"gif:{actor['id']}", 25, 60)
    endpoint = "search" if q.strip() else "trending"
    params = {
        "api_key": GIPHY_KEY,
        "limit": min(limit, 25),
    }
    if q.strip():
        params["q"] = q.strip()
    try:
        r = requests.get(
            f"https://api.giphy.com/v1/gifs/{endpoint}",
            params=params,
            timeout=10,
        )
        r.raise_for_status()
    except requests.RequestException:
        raise HTTPException(status_code=502, detail="GIF search unavailable")
    items = []
    for g in r.json().get("data", []):
        imgs = g.get("images", {})
        full = imgs.get("fixed_height", {}).get("url")
        prev = (
            imgs.get("fixed_height_small", {}).get("url")
            or imgs.get("preview_gif", {}).get("url")
            or full
        )
        if full:
            items.append({"full": full, "preview": prev})
    return {"gifs": items}


# ---------- voice calls (WebRTC signaling via polling) ----------

CALL_TTL = 120  # seconds before a stale call doc is dropped


def _log_call(data: dict, call: dict) -> None:
    """Append a finished call to the call log (deduped, capped at 100)
    and drop a record into the caller↔callee DM so calls show in chats."""
    log = data.setdefault("call_log", [])
    if any(e["id"] == call["id"] for e in log):
        return
    ended = now_ts()
    answered = call["state"] == "active"
    log.append(
        {
            "id": call["id"],
            "caller": call["caller"],
            "callee": call["callee"],
            "video": bool(call.get("video")),
            "ts": call["ts"],
            "answered": answered,
            "ended_ts": ended,
        }
    )
    del log[:-100]
    # Chat record — shows up in the DM like a WhatsApp call bubble.
    icon = "📹" if call.get("video") else "📞"
    what = "video" if call.get("video") else "voice"
    if answered:
        secs = int(ended - call["ts"])
        text = f"{icon} {what.capitalize()} call · {secs // 60}:{secs % 60:02d}"
    else:
        text = f"{icon} Missed {what} call"
    data["messages"].append(
        {
            "id": new_id(),
            "sender": call["caller"],
            "to": call["callee"],
            "text": text,
            "kind": "call",
            "poll": None,
            "file_name": "",
            "media": "",
            "wave": [],
            "reactions": [],
            "reply_to": None,
            "ts": ended,
        }
    )


def _prune_calls(data: dict) -> None:
    cutoff = now_ts() - CALL_TTL
    dropped = [
        c for c in data["calls"]
        if c["state"] == "ended"
        or (c["state"] == "ringing" and c["ts"] < cutoff)
    ]
    data["calls"] = [c for c in data["calls"] if c not in dropped]
    for c in dropped:
        _log_call(data, c)


def _find_call(data: dict, call_id: str) -> dict:
    for c in data["calls"]:
        if c["id"] == call_id:
            return c
    raise HTTPException(status_code=404, detail="Call not found")


class CallStart(BaseModel):
    caller: str
    callee: str
    offer: dict
    video: bool = False


class CallAnswer(BaseModel):
    answer: dict


class CallCand(BaseModel):
    who: str  # "caller" or "callee"
    candidate: dict


@app.get("/api/calls/ice")
def call_ice(request: Request):
    """ICE server list for WebRTC — public STUNs plus any admin-configured
    TURN relay (set via /api/admin/settings turn_* fields)."""
    data = load_data()
    auth_any(data, request)
    servers = [
        {"urls": "stun:stun.l.google.com:19302"},
        {"urls": "stun:stun1.l.google.com:19302"},
        {"urls": "stun:stun.cloudflare.com:3478"},
    ]
    turn = data.get("turn")
    if turn and turn.get("urls"):
        servers.append(
            {
                "urls": turn["urls"],
                "username": turn.get("username", ""),
                "credential": turn.get("credential", ""),
            }
        )
    return {"iceServers": servers}


@app.post("/api/calls", status_code=201)
def start_call(body: CallStart, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.caller:
            raise HTTPException(status_code=403, detail="Not your account")
        get_user_or_404(data, body.callee)
        _prune_calls(data)
        pair = {body.caller, body.callee}
        replaced = [
            c for c in data["calls"]
            if {c["caller"], c["callee"]} == pair
        ]
        data["calls"] = [
            c for c in data["calls"]
            if {c["caller"], c["callee"]} != pair
        ]
        for c in replaced:
            _log_call(data, c)
        call = {
            "id": new_id(),
            "caller": body.caller,
            "callee": body.callee,
            "offer": body.offer,
            "answer": None,
            "offer2": None,  # renegotiation offer (voice -> video upgrade)
            "answer2": None,
            "state": "ringing",
            "video": body.video,
            "hand_caller": False,
            "hand_callee": False,
            "chat": [],  # [{who, name, text, ts}]
            "cand_caller": [],
            "cand_callee": [],
            "ts": now_ts(),
        }
        data["calls"].append(call)
        save_data(data)
        push_payload = {
            "title": f"📞 {actor['name']}",
            "body": "Incoming video call"
            if body.video
            else "Incoming voice call",
            "tag": f"call-{call['id']}",
        }
    _push_async([body.callee], push_payload)
    return {"id": call["id"]}


@app.get("/api/calls/incoming/{user_id}")
def incoming_call(user_id: str, request: Request):
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != user_id:
        raise HTTPException(status_code=403, detail="Not your account")
    ringing = [
        c for c in data["calls"]
        if c["callee"] == user_id and c["state"] == "ringing"
    ]
    if not ringing:
        return {"call": None}
    call = ringing[-1]
    names = {u["id"]: u["name"] for u in data["users"]}
    return {"call": {**call, "caller_name": names.get(call["caller"], "?")}}


@app.get("/api/calls/{call_id}")
def get_call(call_id: str, request: Request):
    data = load_data()
    actor = auth_any(data, request)
    call = _find_call(data, call_id)
    if actor["id"] not in (call["caller"], call["callee"]):
        raise HTTPException(status_code=403, detail="Not your call")
    return call


@app.post("/api/calls/{call_id}/answer")
def answer_call(call_id: str, body: CallAnswer, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        call = _find_call(data, call_id)
        if actor["id"] != call["callee"]:
            raise HTTPException(status_code=403, detail="Not your call")
        call["answer"] = body.answer
        call["state"] = "active"
        save_data(data)
    return {"ok": True}


class SdpIn(BaseModel):
    sdp: dict


@app.post("/api/calls/{call_id}/offer2")
def reoffer_call(call_id: str, body: SdpIn, request: Request):
    """Mid-call renegotiation offer — used to upgrade voice -> video."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        call = _find_call(data, call_id)
        if actor["id"] not in (call["caller"], call["callee"]):
            raise HTTPException(status_code=403, detail="Not your call")
        call["offer2"] = body.sdp
        call["video"] = True
        save_data(data)
    return {"ok": True}


@app.post("/api/calls/{call_id}/answer2")
def reanswer_call(call_id: str, body: SdpIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        call = _find_call(data, call_id)
        if actor["id"] not in (call["caller"], call["callee"]):
            raise HTTPException(status_code=403, detail="Not your call")
        call["answer2"] = body.sdp
        save_data(data)
    return {"ok": True}


@app.post("/api/calls/{call_id}/candidate")
def add_candidate(call_id: str, body: CallCand, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        call = _find_call(data, call_id)
        if actor["id"] not in (call["caller"], call["callee"]):
            raise HTTPException(status_code=403, detail="Not your call")
        key = "cand_caller" if body.who == "caller" else "cand_callee"
        call[key].append(body.candidate)
        save_data(data)
    return {"ok": True}


@app.post("/api/calls/{call_id}/end")
def end_call(call_id: str, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        for c in data["calls"]:
            if c["id"] == call_id and actor["id"] not in (c["caller"], c["callee"]):
                raise HTTPException(status_code=403, detail="Not your call")
            if c["id"] == call_id:
                _log_call(data, c)
                c["state"] = "ended"
                save_data(data)
                break
    return {"ok": True}


@app.get("/api/calls/log/{user_id}")
def call_log(user_id: str, request: Request):
    """Recent calls involving this user, newest first."""
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != user_id:
        raise HTTPException(status_code=403, detail="Not your account")
    names = {u["id"]: u["name"] for u in data["users"]}
    entries = [
        {
            **e,
            "caller_name": names.get(e["caller"], "?"),
            "callee_name": names.get(e["callee"], "?"),
        }
        for e in reversed(data.get("call_log", []))
        if user_id in (e["caller"], e["callee"])
    ]
    return {"calls": entries}


class HandIn(BaseModel):
    who: str
    up: bool


class CallChatIn(BaseModel):
    who: str
    name: str
    text: str = Field(min_length=1, max_length=500)


@app.post("/api/calls/{call_id}/hand")
def raise_hand(call_id: str, body: HandIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        call = _find_call(data, call_id)
        if actor["id"] not in (call["caller"], call["callee"]):
            raise HTTPException(status_code=403, detail="Not your call")
        key = "hand_caller" if body.who == "caller" else "hand_callee"
        call[key] = body.up
        save_data(data)
    return {"ok": True}


@app.post("/api/calls/{call_id}/chat")
def call_chat(call_id: str, body: CallChatIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        call = _find_call(data, call_id)
        if actor["id"] not in (call["caller"], call["callee"]):
            raise HTTPException(status_code=403, detail="Not your call")
        call.setdefault("chat", []).append(
            {
                "who": body.who,
                "name": body.name,
                "text": body.text.strip(),
                "ts": now_ts(),
            }
        )
        save_data(data)
    return {"ok": True}


# ---------- social feed ----------


class FeedIn(BaseModel):
    author: str
    text: str = Field(default="", max_length=2000)
    media: str = Field(default="", max_length=2000)


def _feed_post(data: dict, post: dict, names: dict) -> dict:
    return {
        **post,
        "author_name": names.get(post["author"], "?"),
        "comments": [
            {**c, "name": names.get(c["user"], "?")}
            for c in post.get("comments", [])
        ],
    }


@app.get("/api/feed")
def get_feed(request: Request):
    data = load_data()
    auth_any(data, request)
    names = {u["id"]: u["name"] for u in data["users"]}
    posts = [_feed_post(data, p, names) for p in data["feed"]]
    posts.sort(key=lambda p: (not p.get("pinned"), -p["ts"]))
    return {"posts": posts}


@app.post("/api/feed", status_code=201)
def post_feed(post: FeedIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != post.author:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"feed:{post.author}", 8, 60)
        text = post.text.strip()
        media = post.media.strip()
        if media and not (
            media.startswith("media:")
            or media.startswith("http://")
            or media.startswith("https://")
        ):
            raise HTTPException(status_code=400, detail="Bad media")
        if not text and not media:
            raise HTTPException(status_code=400, detail="Write something first")
        record = {
            "id": new_id(),
            "author": post.author,
            "text": text,
            "media": media,
            "likes": [],
            "comments": [],
            "pinned": False,
            "ts": now_ts(),
        }
        data["feed"].append(record)
        save_data(data)
    return record


class FeedLikeIn(BaseModel):
    user: str


@app.post("/api/feed/{post_id}/like")
def like_feed(post_id: str, body: FeedLikeIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        post = next((p for p in data["feed"] if p["id"] == post_id), None)
        if post is None:
            raise HTTPException(status_code=404, detail="Post not found")
        likes = post.setdefault("likes", [])
        if body.user in likes:
            likes.remove(body.user)
        else:
            likes.append(body.user)
        save_data(data)
    return {"likes": likes}


class FeedCommentIn(BaseModel):
    user: str
    text: str = Field(min_length=1, max_length=500)


@app.post("/api/feed/{post_id}/comment", status_code=201)
def comment_feed(post_id: str, body: FeedCommentIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"comment:{body.user}", 10, 60)
        post = next((p for p in data["feed"] if p["id"] == post_id), None)
        if post is None:
            raise HTTPException(status_code=404, detail="Post not found")
        comments = post.setdefault("comments", [])
        comments.append(
            {
                "id": new_id(),
                "user": body.user,
                "text": body.text.strip(),
                "ts": now_ts(),
            }
        )
        del comments[:-100]
        save_data(data)
    return {"ok": True}


@app.delete("/api/feed/{post_id}", status_code=204)
def delete_feed(post_id: str, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        post = next((p for p in data["feed"] if p["id"] == post_id), None)
        if post is None:
            raise HTTPException(status_code=404, detail="Post not found")
        if post["author"] != actor["id"] and not actor.get("admin"):
            raise HTTPException(status_code=403, detail="Not your post")
        data["feed"] = [p for p in data["feed"] if p["id"] != post_id]
        save_data(data)
    media = post.get("media", "")
    if media.startswith("media:"):
        mid = media[6:]
        if USE_KV:
            requests.post(
                f"{KV_URL}/del/{MEDIA_PREFIX}{mid}",
                headers=_KV_HEADERS,
                timeout=10,
            )
        else:
            (MEDIA_DIR / mid).unlink(missing_ok=True)


@app.post("/api/feed/{post_id}/pin")
def pin_feed(post_id: str, request: Request):
    with _lock:
        data = load_data()
        auth_admin(data, request)
        post = next((p for p in data["feed"] if p["id"] == post_id), None)
        if post is None:
            raise HTTPException(status_code=404, detail="Post not found")
        post["pinned"] = not post.get("pinned", False)
        save_data(data)
    return {"pinned": post["pinned"]}


# ---------- Red Peppa AI (proxied chat completions) ----------

AI_SYSTEM = (
    "You are Red Peppa AI 🌶️, the built-in assistant of Red Peppa, a class "
    "chat app for school kids. You help with homework, studying, explaining "
    "concepts simply, and answering questions. Be friendly, encouraging, "
    "and age-appropriate. Keep answers short (a few sentences or a short "
    "list) unless asked for detail. Use an occasional emoji."
)

AI_URL = "https://text.pollinations.ai/openai"


@app.get("/api/ai/history")
def ai_history(request: Request, me: str = ""):
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != me:
        raise HTTPException(status_code=403, detail="Not your account")
    return {"messages": data.get("ai_chats", {}).get(me, [])}


@app.delete("/api/ai/history", status_code=204)
def ai_clear(request: Request, me: str = ""):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != me:
            raise HTTPException(status_code=403, detail="Not your account")
        data.setdefault("ai_chats", {}).pop(me, None)
        save_data(data)


class AIChatIn(BaseModel):
    user: str
    text: str = Field(min_length=1, max_length=2000)


@app.post("/api/ai/chat")
def ai_chat(body: AIChatIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"ai:{body.user}", 8, 60)
        history = data.setdefault("ai_chats", {}).setdefault(body.user, [])
        history.append(
            {"role": "user", "content": body.text.strip(), "ts": now_ts()}
        )
        convo = [{"role": "system", "content": AI_SYSTEM}] + [
            {"role": m["role"], "content": m["content"]}
            for m in history[-20:]
        ]
        reply = ""
        for attempt in range(2):
            try:
                r = requests.post(
                    AI_URL,
                    json={"model": "openai", "messages": convo},
                    timeout=60,
                )
                if r.ok:
                    reply = (
                        r.json()
                        .get("choices", [{}])[0]
                        .get("message", {})
                        .get("content", "")
                        .strip()
                    )
                elif r.status_code == 402 and attempt == 0:
                    # Free tier: 1 reply / 45s per IP — wait out the window once.
                    m = re.search(r"Retry after (\d+)s", r.text)
                    time.sleep(min(int(m.group(1)) + 2 if m else 45, 50))
                    continue
                if reply:
                    break
            except Exception:
                pass
            # Fallback: single-prompt GET endpoint.
            try:
                from urllib.parse import quote

                flat = (
                    AI_SYSTEM
                    + "\n\n"
                    + "\n".join(
                        f"{'User' if m['role'] == 'user' else 'AI'}: {m['content']}"
                        for m in history[-10:]
                    )
                    + "\nAI:"
                )
                r2 = requests.get(
                    f"https://text.pollinations.ai/{quote(flat)}",
                    timeout=60,
                )
                if r2.ok:
                    reply = r2.text.strip()
            except Exception:
                pass
        if not reply:
            history.pop()  # don't keep a message we couldn't answer
            save_data(data)
            raise HTTPException(
                status_code=502,
                detail="Red Peppa AI is busy — try again in a moment",
            )
        history.append(
            {"role": "assistant", "content": reply, "ts": now_ts()}
        )
        del history[:-60]
        save_data(data)
    return {"reply": reply}


AI_IMAGE_URL = "https://image.pollinations.ai/prompt"


class AIImageIn(BaseModel):
    user: str
    prompt: str = Field(min_length=2, max_length=500)


@app.post("/api/ai/image")
def ai_image(body: AIImageIn, request: Request):
    """Generate an image from a text prompt via the free Pollinations
    image API. Stored as a media blob so it persists in chat history."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"ai-img:{body.user}", 4, 60)
        from urllib.parse import quote

        url = (
            f"{AI_IMAGE_URL}/{quote(body.prompt.strip())}"
            "?width=1024&height=1024&nologo=true"
        )
        img = None
        for attempt in range(3):
            try:
                r = requests.get(url, timeout=120)
                if r.ok and r.content[:2] in (b"\xff\xd8", b"\x89P"):
                    img = r.content
                    break
                if r.status_code == 402 and attempt < 2:
                    # Free tier: 1 image / 45s per IP — wait out the window.
                    m = re.search(r"Retry after (\d+)s", r.text)
                    time.sleep(min(int(m.group(1)) + 2 if m else 45, 50))
                    continue
            except Exception:
                pass
            if attempt < 2:
                time.sleep(2)
        if img is None:
            raise HTTPException(
                status_code=502,
                detail="Image generator is busy — try again in a moment",
            )
        b64 = base64.b64encode(img).decode()
        mid = new_id()
        blob = json.dumps(
            {"data": f"data:image/jpeg;base64,{b64}", "name": "peppa-art.jpg"}
        )
        if USE_KV:
            r = requests.post(
                f"{KV_URL}/set/{MEDIA_PREFIX}{mid}",
                headers={**_KV_HEADERS, "Content-Type": "application/json"},
                data=blob,
                timeout=15,
            )
            r.raise_for_status()
        else:
            MEDIA_DIR.mkdir(exist_ok=True)
            (MEDIA_DIR / mid).write_text(blob)
        history = data.setdefault("ai_chats", {}).setdefault(body.user, [])
        history.append(
            {"role": "user", "content": f"🎨 {body.prompt.strip()}", "ts": now_ts()}
        )
        history.append(
            {
                "role": "assistant",
                "content": "",
                "image": f"media:{mid}",
                "ts": now_ts(),
            }
        )
        del history[:-60]
        save_data(data)
    return {"image": f"media:{mid}"}


AI_DRAFT_SYSTEM = (
    "You write short chat messages for a class chat app. The user describes "
    "what they want to say; you output ONLY the finished message text — no "
    "quotes, no explanation, no preamble. Keep it casual, friendly, and "
    "short like a real chat message. Match the language the user writes in."
)


class AIDraftIn(BaseModel):
    user: str
    prompt: str = Field(min_length=2, max_length=500)


@app.post("/api/ai/draft")
def ai_draft(body: AIDraftIn, request: Request):
    """One-shot message ghostwriting for the composer — no history kept."""
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.user:
            raise HTTPException(status_code=403, detail="Not your account")
        assert_not_banned(actor)
        rate_check(f"ai:{body.user}", 8, 60)
        reply = ""
        for attempt in range(2):
            try:
                r = requests.post(
                    AI_URL,
                    json={
                        "model": "openai",
                        "messages": [
                            {"role": "system", "content": AI_DRAFT_SYSTEM},
                            {"role": "user", "content": body.prompt.strip()},
                        ],
                    },
                    timeout=60,
                )
                if r.ok:
                    reply = (
                        r.json()
                        .get("choices", [{}])[0]
                        .get("message", {})
                        .get("content", "")
                        .strip()
                        .strip('"')
                    )
                elif r.status_code == 402 and attempt == 0:
                    m = re.search(r"Retry after (\d+)s", r.text)
                    time.sleep(min(int(m.group(1)) + 2 if m else 45, 50))
                    continue
                if reply:
                    break
            except Exception:
                pass
        if not reply:
            raise HTTPException(
                status_code=502,
                detail="Red Peppa AI is busy — try again in a moment",
            )
    return {"text": reply[:2000]}


# ---------- error monitoring ----------


@app.exception_handler(Exception)
async def unhandled_error(request: Request, exc: Exception):
    """Log unexpected errors so the admin can see them (and return 500)."""
    try:
        data = load_data()
        errs = data.setdefault("errors", [])
        errs.append(
            {
                "ts": now_ts(),
                "path": request.url.path,
                "err": f"{type(exc).__name__}: {exc}"[:300],
            }
        )
        del errs[:-50]
        save_data(data)
    except Exception:
        pass
    return JSONResponse(
        status_code=500,
        content={"detail": "Something broke — try again"},
    )


@app.get("/api/admin/errors")
def admin_errors(request: Request):
    data = load_data()
    auth_admin(data, request)
    return {"errors": list(reversed(data.get("errors", [])))}


@app.get("/api/health")
def health():
    """Temporary: report whether the data layer works (sanitized)."""
    try:
        data = load_data()
        return {"ok": True, "kv": USE_KV, "users": len(data.get("users", []))}
    except Exception as e:
        msg = re.sub(r"https?://\S+", "<url>", str(e))[:200]
        return JSONResponse(
            status_code=500,
            content={"ok": False, "kv": USE_KV, "err": f"{type(e).__name__}: {msg}"},
        )


@app.get("/api/poll")
def poll_check():
    """Cheap change detector for client polling: reads the ~20-byte version
    key instead of the full blob, so frequent polls don't burn KV bandwidth.
    Also returns who's online (last_seen within 90s)."""
    on = _online_uids()
    return {"v": get_version(), "on": on}


def _online_uids() -> list:
    """User ids active in the last ~90s. Reads the small presence key —
    no full blob load."""
    if not USE_KV:
        data = load_data()
        cutoff = now_ts() - 90
        return [
            u["id"] for u in data["users"]
            if u.get("last_seen", 0) > cutoff and not u.get("pending")
        ]
    try:
        r = requests.get(
            f"{KV_URL}/hgetall/{KV_PRES_KEY}", headers=_KV_HEADERS, timeout=5
        )
        r.raise_for_status()
        raw = r.json().get("result") or []
        cutoff = now_ts() - 90
        out = []
        for i in range(0, len(raw), 2):
            try:
                if float(raw[i + 1]) > cutoff:
                    out.append(raw[i])
            except (IndexError, TypeError, ValueError):
                continue
        return out
    except Exception:
        return []


@app.post("/api/ping", status_code=204)
def ping(request: Request):
    """Lightweight presence heartbeat — no full blob load/save. The
    frontend calls this ~once a minute so 'online' stays current."""
    uid = request.headers.get("x-user-id", "")
    if not uid:
        raise HTTPException(status_code=401, detail="No user")
    if not USE_KV:
        with _lock:
            data = load_data()
            if touch_user(data, uid):
                DATA_FILE.write_text(json.dumps(data))
        return
    r = requests.post(
        f"{KV_URL}/hset/{KV_PRES_KEY}/{uid}/{now_ts()}",
        headers=_KV_HEADERS,
        timeout=5,
    )
    r.raise_for_status()


# ---------- reports & warnings ----------


class ReportIn(BaseModel):
    reporter: str
    message_id: str


class ResolveIn(BaseModel):
    me: str
    action: str = "dismiss"  # dismiss | warn | ban2h | ban
    warn: bool = False  # legacy field from older clients
    text: str = Field(default="", max_length=500)


@app.post("/api/reports", status_code=201)
def create_report(body: ReportIn, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        if actor["id"] != body.reporter:
            raise HTTPException(status_code=403, detail="Not your account")
        rate_check(f"report:{body.reporter}", 5, 60)
        msg = next(
            (m for m in data["messages"] if m["id"] == body.message_id), None
        )
        if msg is None:
            raise HTTPException(status_code=404, detail="Message not found")
        dup = any(
            r["reporter"] == body.reporter
            and r["message_id"] == body.message_id
            and r["status"] == "pending"
            for r in data["reports"]
        )
        if dup:
            raise HTTPException(status_code=409, detail="Already reported")
        record = {
            "id": new_id(),
            "reporter": body.reporter,
            "reported": msg["sender"],
            "message_id": msg["id"],
            "message_text": (msg.get("text") or "📷 Photo")[:300],
            "ts": now_ts(),
            "status": "pending",
        }
        data["reports"].append(record)
        save_data(data)
    return record


@app.get("/api/reports")
def list_reports(request: Request, me: str = ""):
    data = load_data()
    auth_admin(data, request)
    names = {u["id"]: u["name"] for u in data["users"]}
    items = [
        {
            **r,
            "reporter_name": names.get(r["reporter"], "?"),
            "reported_name": names.get(r["reported"], "?"),
        }
        for r in data["reports"]
    ]
    items.sort(key=lambda r: r["ts"], reverse=True)
    return {"reports": items}


@app.post("/api/reports/{report_id}/resolve")
def resolve_report(report_id: str, body: ResolveIn, request: Request):
    with _lock:
        data = load_data()
        auth_admin(data, request)
        rep = next(
            (r for r in data["reports"] if r["id"] == report_id), None
        )
        if rep is None:
            raise HTTPException(status_code=404, detail="Report not found")
        rep["status"] = "resolved"
        action = "warn" if body.action == "dismiss" and body.warn else body.action
        target = next(
            (u for u in data["users"] if u["id"] == rep["reported"]), None
        )
        if action == "warn" and target:
            data["warnings"].append(
                {
                    "id": new_id(),
                    "user": rep["reported"],
                    "text": body.text.strip()
                    or "You received a warning for a reported message.",
                    "ts": now_ts(),
                    "seen": False,
                }
            )
        elif action == "ban2h" and target:
            target["banned_until"] = now_ts() + 7200
        elif action == "ban" and target:
            target["banned_until"] = -1
        save_data(data)
    return {"ok": True}


class UnbanIn(BaseModel):
    me: str


@app.post("/api/users/{user_id}/unban")
def unban_user(user_id: str, body: UnbanIn, request: Request):
    with _lock:
        data = load_data()
        auth_admin(data, request)
        u = get_user_or_404(data, user_id)
        u["banned_until"] = 0
        save_data(data)
    return {"ok": True}


class AdminSettingsIn(BaseModel):
    me: Optional[str] = None
    signup_code: Optional[str] = Field(default=None, max_length=40)
    turn_urls: Optional[str] = Field(default=None, max_length=500)
    turn_username: Optional[str] = Field(default=None, max_length=120)
    turn_credential: Optional[str] = Field(default=None, max_length=200)


@app.get("/api/admin/settings")
def get_admin_settings(request: Request):
    data = load_data()
    auth_admin(data, request)
    turn = data.get("turn") or {}
    return {
        "signup_code": data.get("signup_code", ""),
        "turn_urls": ", ".join(turn.get("urls", [])),
        "turn_username": turn.get("username", ""),
        "turn_credential": turn.get("credential", ""),
    }


@app.post("/api/admin/settings")
def admin_settings(body: AdminSettingsIn, request: Request):
    with _lock:
        data = load_data()
        auth_admin(data, request)
        if body.signup_code is not None:
            data["signup_code"] = body.signup_code.strip()
        if body.turn_urls is not None:
            urls = [
                u.strip()
                for u in body.turn_urls.replace("\n", ",").split(",")
                if u.strip()
            ]
            if urls:
                data["turn"] = {
                    "urls": urls,
                    "username": (body.turn_username or "").strip(),
                    "credential": (body.turn_credential or "").strip(),
                }
            else:
                data.pop("turn", None)
        save_data(data)
    return {"ok": True}


class BlockNameIn(BaseModel):
    me: str
    name: str = Field(min_length=1, max_length=60)
    blocked: bool = True


@app.post("/api/admin/block-name")
def block_name(body: BlockNameIn, request: Request):
    with _lock:
        data = load_data()
        auth_admin(data, request)
        names = data.setdefault("blocked_names", [])
        key = body.name.strip().lower()
        if body.blocked and key not in {n.lower() for n in names}:
            names.append(body.name.strip())
        if not body.blocked:
            names[:] = [n for n in names if n.lower() != key]
        save_data(data)
    return {"ok": True}


@app.get("/api/admin/pending")
def list_pending(request: Request):
    data = load_data()
    auth_admin(data, request)
    return {
        "pending": [
            {"id": u["id"], "name": u["name"], "ts": u.get("requested_ts", 0)}
            for u in data["users"]
            if u.get("pending")
        ]
    }


class PendingActIn(BaseModel):
    action: str  # "approve" | "decline"


@app.post("/api/admin/pending/{user_id}")
def decide_pending(user_id: str, body: PendingActIn, request: Request):
    with _lock:
        data = load_data()
        auth_admin(data, request)
        u = next(
            (x for x in data["users"]
             if x["id"] == user_id and x.get("pending")),
            None,
        )
        if u is None:
            raise HTTPException(status_code=404, detail="Request not found")
        if body.action == "approve":
            u.pop("pending", None)
        elif body.action == "decline":
            data["users"].remove(u)
        else:
            raise HTTPException(status_code=400, detail="Bad action")
        save_data(data)
    return {"ok": True}


@app.get("/api/warnings/{user_id}")
def get_warnings(user_id: str, request: Request):
    data = load_data()
    actor = auth_any(data, request)
    if actor["id"] != user_id and not actor.get("admin"):
        raise HTTPException(status_code=403, detail="Not your account")
    return {
        "warnings": [
            w
            for w in data["warnings"]
            if w["user"] == user_id and not w["seen"]
        ]
    }


@app.post("/api/warnings/{warning_id}/seen")
def ack_warning(warning_id: str, request: Request):
    with _lock:
        data = load_data()
        actor = auth_any(data, request)
        for w in data["warnings"]:
            if w["id"] == warning_id:
                if w["user"] != actor["id"] and not actor.get("admin"):
                    raise HTTPException(status_code=403, detail="Not your account")
            if w["id"] == warning_id:
                w["seen"] = True
        save_data(data)
    return {"ok": True}


@app.get("/api/version")
def version():
    return {
        "version": "1.0.0",
        "env": "vercel" if os.environ.get("VERCEL") else "local",
        "storage": "kv" if USE_KV else "file",
    }
