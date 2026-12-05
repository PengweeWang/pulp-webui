"""System health, Pulp overview, orphan cleanup, and audit log endpoints."""

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from app.auth import require_admin
from app.config import get_settings
from app.db import get_db
from app.pulp.client import get_pulp_client
from app.pulp.file import classify_file_repo_ecosystem
from app.workers.task_runner import get_task_runner

router = APIRouter(prefix="/api/v1/system", tags=["system"])


class OrphanCleanupRequest(BaseModel):
    protection_time: int = 0


class ProbeUrlRequest(BaseModel):
    url: str


@router.get("/overview", dependencies=[Depends(require_admin)])
async def system_overview(request: Request) -> dict[str, Any]:
    client = get_pulp_client()
    settings = get_settings()
    status_data = await client.status()
    public_url = await client.resolved_public_url()
    if public_url == "auto":
        host = request.headers.get("x-forwarded-host") or request.headers.get("host")
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme
        if host:
            public_url = f"{proto}://{host}".rstrip("/")

    # Fetch counts across all 5 ecosystems concurrently
    (
        deb_repos,
        python_repos,
        file_repos,
        container_push_repos,
        container_repos,
    ) = await asyncio.gather(
        client.paginate("/pulp/api/v3/repositories/deb/apt/"),
        client.paginate("/pulp/api/v3/repositories/python/python/"),
        client.paginate("/pulp/api/v3/repositories/file/file/"),
        client.paginate("/pulp/api/v3/repositories/container/container-push/"),
        client.paginate("/pulp/api/v3/repositories/container/container/"),
    )

    plugins = {
        v["component"]: v["version"]
        for v in status_data.get("versions", [])
        if v.get("component") in ("core", "deb", "python", "container", "file")
    }

    file_ecosystems = [classify_file_repo_ecosystem(r) for r in file_repos]
    uv_count = sum(1 for e in file_ecosystems if e == "uv-python")
    conda_count = sum(1 for e in file_ecosystems if e == "conda")

    return {
        "pulp_url": settings.pulp_url,
        "public_url": public_url,
        "import_dir": str(settings.import_dir),
        "plugins": plugins,
        "online_workers": len(status_data.get("online_workers", [])),
        "database_connected": status_data.get("database_connection", {}).get("connected", False),
        "storage": status_data.get("storage", {}),
        "counts": {
            "deb_repos": len(deb_repos),
            "python_repos": len(python_repos),
            "file_repos": len(file_repos),
            "uv_repos": uv_count,
            "conda_repos": conda_count,
            "docker_repos": len(container_push_repos) + len(container_repos),
        },
        "recent_jobs": get_db().list_jobs(limit=8),
    }


@router.post("/orphan-cleanup", dependencies=[Depends(require_admin)])
async def trigger_orphan_cleanup(body: OrphanCleanupRequest) -> dict[str, Any]:
    runner = get_task_runner()

    async def _run(ctx: Any) -> dict[str, Any]:
        ctx.update(progress=15, current_step="提交 Pulp 孤儿清理任务", log="执行 orphan cleanup...")
        client = get_pulp_client()
        task = await client.orphan_cleanup(protection_time=body.protection_time)
        ctx.update(
            progress=90,
            current_step="清理完成",
            pulp_task_href=task.get("pulp_href"),
            log=f"孤儿清理完成: {task.get('progress_reports', [])}",
        )
        return {
            "pulp_task_href": task.get("pulp_href"),
            "progress_reports": task.get("progress_reports", []),
        }

    return runner.submit(
        kind="orphan_cleanup",
        title=f"孤儿数据清理 (protection_time={body.protection_time})",
        ecosystem="system",
        total_items=1,
        coro_factory=_run,
        audit_action="orphan_cleanup",
        audit_target="pulp_orphans",
    )


@router.post("/probe", dependencies=[Depends(require_admin)])
async def probe_endpoint(body: ProbeUrlRequest) -> dict[str, Any]:
    client = get_pulp_client()
    return await client.probe_url(body.url)


@router.get("/audit-logs", dependencies=[Depends(require_admin)])
async def list_audit_logs(limit: int = 100, ecosystem: str | None = None) -> list[dict[str, Any]]:
    return get_db().list_audit_logs(limit=limit, ecosystem=ecosystem)
