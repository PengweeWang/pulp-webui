"""APT (pulp_deb) management endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.auth import require_admin
from app.inspectors.deb_inspector import inspect_deb_package
from app.pulp.client import get_pulp_client
from app.pulp.deb import DebAdapter
from app.services.staging_service import SourceRef, cleanup_temp_paths, resolve_source_files
from app.workers.task_runner import JobContext, get_task_runner

router = APIRouter(prefix="/api/v1/deb", tags=["deb"])


class InitDebRepoRequest(BaseModel):
    name: str
    base_path: str | None = None
    description: str = ""


class DebInspectRequest(BaseModel):
    sources: list[SourceRef]
    extract_zip: bool = True


class DebImportRequest(BaseModel):
    sources: list[SourceRef]
    distribution: str = "noble"
    component: str = "main"
    extract_zip: bool = True


class DebRemoveRequest(BaseModel):
    content_hrefs: list[str]
    republish: bool = True


@router.get("/repositories", dependencies=[Depends(require_admin)])
async def list_repositories() -> list[dict[str, Any]]:
    return await DebAdapter().list_repositories()


@router.post("/repositories/init", dependencies=[Depends(require_admin)])
async def init_repository(body: InitDebRepoRequest) -> dict[str, Any]:
    return await DebAdapter().init_repository(
        name=body.name.strip(),
        base_path=(body.base_path or body.name).strip(),
        description=body.description,
    )


@router.delete("/repositories/{repo_name}", dependencies=[Depends(require_admin)])
async def delete_repository(repo_name: str) -> dict[str, bool]:
    await DebAdapter().delete_repository(repo_name)
    return {"ok": True}


@router.get("/repositories/{repo_name}/packages", dependencies=[Depends(require_admin)])
async def list_packages(
    repo_name: str,
    package: str = "",
    architecture: str = "",
    limit: int = 200,
    offset: int = 0,
) -> dict[str, Any]:
    return await DebAdapter().list_packages(
        repo_name, package=package, architecture=architecture, limit=limit, offset=offset
    )


@router.get("/repositories/{repo_name}/versions", dependencies=[Depends(require_admin)])
async def list_versions(repo_name: str) -> list[dict[str, Any]]:
    return await DebAdapter().list_versions(repo_name)


@router.delete("/repositories/{repo_name}/versions/{version}", dependencies=[Depends(require_admin)])
async def delete_version(repo_name: str, version: int, republish: bool = True) -> dict[str, Any]:
    return await DebAdapter().delete_version(repo_name, version, republish=republish)


@router.post("/repositories/{repo_name}/publish", dependencies=[Depends(require_admin)])
async def publish_repository(repo_name: str) -> dict[str, Any]:
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        ctx.update(progress=30, current_step="正在重建 APT Publication 索引", log=f"发布仓库 {repo_name}")
        task = await DebAdapter().publish(repo_name)
        ctx.update(progress=100, pulp_task_href=task.get("pulp_href"), log="Publication 发布完成")
        return {"pulp_task_href": task.get("pulp_href")}

    return runner.submit(
        kind="deb_publish",
        title=f"发布 APT 索引: {repo_name}",
        ecosystem="deb",
        total_items=1,
        coro_factory=_run,
        audit_action="deb_publish",
        audit_target=repo_name,
    )


@router.post("/repositories/{repo_name}/remove", dependencies=[Depends(require_admin)])
async def remove_packages(repo_name: str, body: DebRemoveRequest) -> dict[str, Any]:
    if not body.content_hrefs:
        raise HTTPException(status_code=400, detail="未选择要删除的软件包")
    adapter = DebAdapter()
    task = await adapter.remove_packages(repo_name, body.content_hrefs)
    pub_task = None
    if body.republish:
        pub_task = await adapter.publish(repo_name)
    return {"remove_task": task, "publish_task": pub_task}


@router.post("/inspect", dependencies=[Depends(require_admin)])
async def inspect_debs(body: DebInspectRequest) -> dict[str, Any]:
    files = resolve_source_files(
        body.sources,
        allowed_extensions=(".deb",),
        extract_zip=body.extract_zip,
        ecosystem="deb",
    )
    items = []
    for f in files:
        info = inspect_deb_package(f.disk_path, display_name=f.display_name)
        items.append({**info, "source": f.source, "path": f.rel_path})
    return {"items": items}


@router.post("/repositories/{repo_name}/import", dependencies=[Depends(require_admin)])
async def import_debs(repo_name: str, body: DebImportRequest) -> dict[str, Any]:
    files = resolve_source_files(
        body.sources,
        allowed_extensions=(".deb",),
        extract_zip=body.extract_zip,
        ecosystem="deb",
    )
    if not files:
        raise HTTPException(status_code=400, detail="未找到任何 .deb 文件")
    dist_codename = body.distribution.strip()
    component = body.component.strip() or "main"
    if not dist_codename:
        raise HTTPException(status_code=400, detail="请指定 Ubuntu 系统代号 (如 noble / jammy)")

    adapter = DebAdapter()
    repo = await adapter.get_repository_by_name(repo_name)
    repo_href = repo["pulp_href"]
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        client = get_pulp_client()
        uploaded: list[str] = []
        failed: list[dict[str, str]] = []
        total = len(files)
        try:
            for idx, f in enumerate(files, start=1):
                info = inspect_deb_package(f.disk_path, display_name=f.display_name)
                if not info["valid"]:
                    failed.append({"file": f.display_name, "error": str(info["error"])})
                    ctx.log(f"跳过无效包 {f.display_name}: {info['error']}")
                    continue

                ctx.update(
                    progress=int((idx - 1) / max(total, 1) * 85),
                    current_step=f"上传 .deb ({idx}/{total}): {f.display_name}",
                    processed_items=idx - 1,
                    log=f"处理 {info['package']}={info['version']} ({info['architecture']})",
                )
                try:
                    artifact_href = await client.upload_artifact(
                        f.disk_path, sha256=str(info["sha256"])
                    )
                    await adapter.upload_package(
                        repo_href=repo_href,
                        artifact_href=artifact_href,
                        distribution=dist_codename,
                        component=component,
                    )
                    uploaded.append(f.display_name)
                except Exception as exc:
                    failed.append({"file": f.display_name, "error": str(exc)})
                    ctx.log(f"上传失败 {f.display_name}: {exc}")

            pub_href = None
            if uploaded:
                ctx.update(
                    progress=90,
                    processed_items=total,
                    current_step=f"正在刷新 APT Publication ({dist_codename}/{component})",
                    log="批量包入库完成，触发单次 Publication 索引发布...",
                )
                pub_task = await adapter.publish(repo_name)
                pub_href = pub_task.get("pulp_href")
            elif failed:
                raise RuntimeError("所有 .deb 包均导入失败，请检查详情日志")

            return {
                "uploaded_count": len(uploaded),
                "failed_count": len(failed),
                "uploaded": uploaded,
                "failed": failed,
                "publication_task": pub_href,
            }
        finally:
            cleanup_temp_paths(
                [*body.sources, *(SourceRef(source=f.source, path=f.rel_path) for f in files)]
            )

    return runner.submit(
        kind="deb_import",
        title=f"导入 {len(files)} 个 .deb 到 {repo_name} ({dist_codename}/{component})",
        ecosystem="deb",
        total_items=len(files),
        coro_factory=_run,
        audit_action="deb_import",
        audit_target=f"{repo_name}:{dist_codename}/{component}",
    )
