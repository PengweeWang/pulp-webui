"""Single-admin HMAC session authentication."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any

from fastapi import Cookie, Header, HTTPException, status

from app.config import get_settings

COOKIE_NAME = "pulp_webui_session"


def _b64_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_session_token(username: str = "admin") -> str:
    settings = get_settings()
    now = int(time.time())
    payload = {
        "sub": username,
        "iat": now,
        "exp": now + settings.session_ttl_seconds,
    }
    body = _b64_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(
        settings.resolved_session_secret().encode("utf-8"),
        body.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{body}.{_b64_encode(sig)}"


def verify_session_token(token: str) -> dict[str, Any] | None:
    try:
        body, sig_b64 = token.split(".", 1)
    except ValueError:
        return None
    settings = get_settings()
    expected_sig = hmac.new(
        settings.resolved_session_secret().encode("utf-8"),
        body.encode("ascii"),
        hashlib.sha256,
    ).digest()
    try:
        actual_sig = _b64_decode(sig_b64)
    except Exception:
        return None
    if not hmac.compare_digest(expected_sig, actual_sig):
        return None
    try:
        payload = json.loads(_b64_decode(body).decode("utf-8"))
    except Exception:
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    return payload


def verify_admin_password(password: str) -> bool:
    expected = get_settings().resolved_admin_password()
    if not expected:
        return False
    return hmac.compare_digest(password.encode("utf-8"), expected.encode("utf-8"))


def extract_session_token(
    session_cookie: str | None = None,
    authorization: str | None = None,
) -> str | None:
    if session_cookie:
        return session_cookie
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return None


def require_admin(
    session_cookie: str | None = Cookie(default=None, alias=COOKIE_NAME),
    authorization: str | None = Header(default=None),
) -> str:
    if get_settings().is_setup_required():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="系统尚未完成初始密码设置",
        )
    token = extract_session_token(session_cookie, authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="未登录或会话已过期",
        )
    payload = verify_session_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="会话无效或已过期",
        )
    return str(payload.get("sub", "admin"))
