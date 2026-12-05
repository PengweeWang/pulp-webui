"""Authentication and initial setup endpoints."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import shlex
import subprocess

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Response, status
import httpx
from pydantic import BaseModel

from app.auth import (
    COOKIE_NAME,
    create_session_token,
    extract_session_token,
    require_admin,
    verify_admin_password,
    verify_session_token,
)
from app.config import Settings, get_settings

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class LoginRequest(BaseModel):
    password: str


class SetupRequest(BaseModel):
    password: str


def _run_pulp_manager_shell(
    settings: Settings, script: str, extra_env: dict[str, str] | None = None
) -> str:
    manager = Path(settings.pulp_manager_bin)
    if not manager.exists():
        raise RuntimeError(f"未找到 pulpcore-manager: {manager}")

    env = os.environ.copy()
    env.setdefault("PULP_SETTINGS", "/etc/pulp/settings.py")
    env.setdefault("DJANGO_SETTINGS_MODULE", "pulpcore.app.settings")
    if extra_env:
        env.update(extra_env)

    cmd = (
        ["su", "-m", "pulp", "-s", "/bin/bash", "-c", f"{shlex.quote(str(manager))} shell"]
        if os.geteuid() == 0
        else [str(manager), "shell"]
    )
    proc = subprocess.run(
        cmd,
        input=script,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"执行 pulpcore-manager 失败: {detail[-400:]}")
    return proc.stdout


def _check_pulp_admin_exists(settings: Settings) -> bool | None:
    script = (
        "import os\n"
        "from django.contrib.auth import get_user_model\n"
        "exists = get_user_model().objects.filter(username=os.environ['_TARGET_USER']).exists()\n"
        "print('__PULP_ADMIN_EXISTS__:' + ('1' if exists else '0'))\n"
    )
    try:
        out = _run_pulp_manager_shell(settings, script, {"_TARGET_USER": settings.pulp_username})
    except Exception:
        return None
    if "__PULP_ADMIN_EXISTS__:1" in out:
        return True
    if "__PULP_ADMIN_EXISTS__:0" in out:
        return False
    return None


def _set_pulp_admin_password(settings: Settings, password: str) -> None:
    script = (
        "import os\n"
        "from django.contrib.auth import get_user_model\n"
        "U = get_user_model()\n"
        "u, _ = U.objects.get_or_create(\n"
        "    username=os.environ['_TARGET_USER'],\n"
        "    defaults={'is_superuser': True, 'is_staff': True},\n"
        ")\n"
        "u.is_superuser = True\n"
        "u.is_staff = True\n"
        "u.set_password(os.environ['_NEW_PASS'])\n"
        "u.save()\n"
    )
    _run_pulp_manager_shell(
        settings,
        script,
        {"_TARGET_USER": settings.pulp_username, "_NEW_PASS": password},
    )


async def _verify_pulp_credentials(settings: Settings, password: str) -> bool:
    base_url = settings.pulp_url.rstrip("/")
    try:
        async with httpx.AsyncClient(
            base_url=base_url,
            auth=(settings.pulp_username, password),
            verify=not settings.pulp_insecure_ssl,
            timeout=httpx.Timeout(10.0, connect=5.0),
        ) as client:
            resp = await client.get("/pulp/api/v3/repositories/deb/apt/", params={"limit": 1})
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"无法连接 Pulp 服务 ({base_url}): {exc}",
        ) from exc

    if resp.status_code == 200:
        return True
    if resp.status_code in (401, 403):
        return False
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail=f"Pulp 认证接口返回异常状态码 ({resp.status_code})",
    )


def _issue_session_cookie(response: Response, settings: Settings) -> None:
    token = create_session_token(settings.pulp_username)
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
    )


@router.get("/status")
async def auth_status(
    session_cookie: str | None = Cookie(default=None, alias=COOKIE_NAME),
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    settings = get_settings()
    setup_required = settings.is_setup_required()
    token = extract_session_token(session_cookie, authorization)
    authenticated = bool(
        token and not setup_required and verify_session_token(token) is not None
    )
    pulp_admin_exists: bool | None = None
    if setup_required and settings.allinone:
        pulp_admin_exists = await asyncio.to_thread(_check_pulp_admin_exists, settings)

    return {
        "authenticated": authenticated,
        "setup_required": setup_required,
        "allinone": settings.allinone,
        "pulp_admin_exists": pulp_admin_exists,
        "username": settings.pulp_username,
    }


@router.post("/setup")
async def setup_initial_password(body: SetupRequest, response: Response) -> dict[str, object]:
    settings = get_settings()
    if not settings.is_setup_required():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="管理员密码已完成初始化，不可重复设置",
        )

    password = body.password
    if any(c in password for c in ("\r", "\n", "\x00")):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="密码包含非法控制字符")
    if len(password) < 8 or len(password) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="管理员密码长度需在 8 到 128 位之间",
        )

    if settings.allinone:
        admin_exists = await asyncio.to_thread(_check_pulp_admin_exists, settings)
        if admin_exists is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Pulp 服务尚未完成数据库初始化，请等待几秒后重试",
            )
        if not admin_exists:
            try:
                await asyncio.to_thread(_set_pulp_admin_password, settings, password)
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=str(exc),
                ) from exc
            if not await _verify_pulp_credentials(settings, password):
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="已创建 Pulp 管理员账户，但接口校验尚未通过，请稍后重试",
                )
        else:
            if not await _verify_pulp_credentials(settings, password):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Pulp 数据库中已存在管理员账户且密码不匹配，请输入 Pulp 现有密码",
                )
    else:
        if not await _verify_pulp_credentials(settings, password):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Pulp 校验密码失败，请确认用户名与 Pulp 管理员密码是否正确",
            )

    settings.save_pulp_password(password)
    _issue_session_cookie(response, settings)
    return {
        "authenticated": True,
        "username": settings.pulp_username,
        "setup_required": False,
    }


@router.post("/login")
async def login(body: LoginRequest, response: Response) -> dict[str, object]:
    settings = get_settings()
    if settings.is_setup_required():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="尚未设置管理员密码，请先完成初始化",
        )
    if not verify_admin_password(body.password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="管理员密码错误",
        )
    _issue_session_cookie(response, settings)
    return {"authenticated": True, "username": settings.pulp_username}


@router.post("/logout")
async def logout(response: Response) -> dict[str, bool]:
    response.delete_cookie(key=COOKIE_NAME)
    return {"ok": True}


@router.get("/me")
async def me(username: str = Depends(require_admin)) -> dict[str, object]:
    return {"authenticated": True, "username": username}
