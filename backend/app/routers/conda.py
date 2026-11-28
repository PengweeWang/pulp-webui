"""Conda offline channel endpoints (pulp_file + conda-index)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.auth import require_admin
from app.inspectors.conda_inspector import inspect_conda_package
from app.pulp.file import FileAdapter
from app.services.staging_service import SourceRef, cleanup_temp_paths, resolve_source_files
from app.workers.conda_sync import (
    add_conda_packages,
    clear_conda_channel,
    ensure_cache_hydrated,
    read_local_repodata,
    remove_conda_packages,
    sync_channel_to_pulp,
)
from app.workers.task_runner import JobContext, get_task_runner

router = APIRouter(prefix="/api/v1/conda", tags=["conda"])


class InitCondaRepoRequest(BaseModel):
    name: str = "conda"
    base_path: str | None = None
    description: str = "Conda offline channel"


class CondaInspectRequest(BaseModel):
    sources: list[SourceRef]
    extract_zip: bool = True


class CondaImportRequest(BaseModel):
    sources: list[SourceRef]
    extract_zip: bool = True


class CondaRemoveRequest(BaseModel):
    relative_paths: list[str]


@router.get("/repositories", dependencies=[Depends(require_admin)])
async def list_repositories() -> list[dict[str, Any]]:
    return await FileAdapter().list_repositories(ecosystem="conda")


@router.post("/repositories/init", dependencies=[Depends(require_admin)])
async def init_repository(body: InitCondaRepoRequest) -> dict[str, Any]:
    return await FileAdapter().init_repository(
        name=body.name.strip(),
        base_path=(body.base_path or body.name).strip(),
        description=body.description,
        labels={"ecosystem": "conda"},
    )


@router.delete("/repositories/{repo_name}", dependencies=[Depends(require_admin)])
async def delete_repository(repo_name: str) -> dict[str, bool]:
    await FileAdapter().delete_repository(repo_name)
    return {"ok": True}


@router.get("/repositories/{repo_name}/packages", dependencies=[Depends(require_admin)])
async def list_packages(repo_name: str) -> dict[str, Any]:
    adapter = FileAdapter()
    files = await adapter.list_files(repo_name)
    local_repodata = read_local_repodata(repo_name)

    # Also build subdir list from Pulp files directly in case cache wasn't hydrated yet
    pulp_pkg_files = [
        f
        for f in files
        if f["relative_path"].endswith((".conda", ".tar.bz2")) and "/" in f["relative_path"]
    ]
    return {
        "pulp_file_count": len(files),
        "pulp_packages": pulp_pkg_files,
        "repodata": local_repodata["subdirs"],
    }


@router.post("/inspect", dependencies=[Depends(require_admin)])
async def inspect_packages(body: CondaInspectRequest) -> dict[str, Any]:
    files = resolve_source_files(
        body.sources,
        allowed_extensions=(".conda", ".tar.bz2"),
        extract_zip=body.extract_zip,
        ecosystem="conda",
    )
    items = []
    for f in files:
        info = inspect_conda_package(f.disk_path, display_name=f.display_name)
        items.append({**info, "source": f.source, "path": f.rel_path})
    return {"items": items}


@router.post("/repositories/{repo_name}/import", dependencies=[Depends(require_admin)])
async def import_packages(repo_name: str, body: CondaImportRequest) -> dict[str, Any]:
    files = resolve_source_files(
        body.sources,
        allowed_extensions=(".conda", ".tar.bz2"),
        extract_zip=body.extract_zip,
        ecosystem="conda",
    )
    if not files:
        raise HTTPException(status_code=400, detail="未找到任何 .conda 或 .tar.bz2 包")

    await FileAdapter().get_repository_by_name(repo_name)
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        try:
            return await add_conda_packages(repo_name, files, ctx)
        finally:
            cleanup_temp_paths(
                [*body.sources, *(SourceRef(source=f.source, path=f.rel_path) for f in files)]
            )

    return runner.submit(
        kind="conda_import",
        title=f"导入 {len(files)} 个 Conda 包并重建 {repo_name} 索引",
        ecosystem="conda",
        total_items=len(files),
        coro_factory=_run,
        audit_action="conda_import",
        audit_target=repo_name,
    )


@router.post("/repositories/{repo_name}/remove", dependencies=[Depends(require_admin)])
async def remove_packages(repo_name: str, body: CondaRemoveRequest) -> dict[str, Any]:
    if not body.relative_paths:
        raise HTTPException(status_code=400, detail="未选择要删除的 Conda 包")
    await FileAdapter().get_repository_by_name(repo_name)
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        return await remove_conda_packages(repo_name, body.relative_paths, ctx)

    return runner.submit(
        kind="conda_remove",
        title=f"移除 {len(body.relative_paths)} 个 Conda 包并重建 {repo_name} 索引",
        ecosystem="conda",
        total_items=len(body.relative_paths),
        coro_factory=_run,
        audit_action="conda_remove",
        audit_target=repo_name,
    )


@router.post("/repositories/{repo_name}/reindex", dependencies=[Depends(require_admin)])
async def reindex_channel(repo_name: str) -> dict[str, Any]:
    adapter = FileAdapter()
    await adapter.get_repository_by_name(repo_name)
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        cdir = await ensure_cache_hydrated(repo_name, adapter, ctx=ctx)
        return await sync_channel_to_pulp(repo_name, cdir, adapter, ctx)

    return runner.submit(
        kind="conda_reindex",
        title=f"重建 Conda 频道索引并同步: {repo_name}",
        ecosystem="conda",
        total_items=1,
        coro_factory=_run,
        audit_action="conda_reindex",
        audit_target=repo_name,
    )


@router.post("/repositories/{repo_name}/clear", dependencies=[Depends(require_admin)])
async def clear_channel(repo_name: str) -> dict[str, Any]:
    await FileAdapter().get_repository_by_name(repo_name)
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        return await clear_conda_channel(repo_name, ctx)

    return runner.submit(
        kind="conda_clear",
        title=f"清空 Conda 频道包并重建空索引: {repo_name}",
        ecosystem="conda",
        total_items=1,
        coro_factory=_run,
        audit_action="conda_clear",
        audit_target=repo_name,
    )
