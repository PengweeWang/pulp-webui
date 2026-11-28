"""PyPI (pulp_python) management endpoints with Twine Legacy & Content API upload modes."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.auth import require_admin
from app.inspectors.pypi_inspector import inspect_pypi_package
from app.pulp.client import PulpAPIError, compute_sha256, get_pulp_client
from app.pulp.python import PythonAdapter
from app.services.staging_service import SourceRef, cleanup_temp_paths, resolve_source_files
from app.workers.task_runner import JobContext, get_task_runner

router = APIRouter(prefix="/api/v1/pypi", tags=["pypi"])


class InitPyPIRepoRequest(BaseModel):
    name: str
    base_path: str | None = None
    allow_uploads: bool = True
    description: str = ""


class PyPIInspectRequest(BaseModel):
    repo_name: str | None = None
    sources: list[SourceRef]
    extract_zip: bool = True


class PyPIImportItem(BaseModel):
    source: str = "upload"
    path: str
    target_filename: str | None = None
    canonical_filename: str | None = None


class PyPIImportRequest(BaseModel):
    items: list[PyPIImportItem]
    skip_existing: bool = True
    upload_mode: Literal["twine_legacy", "content_api"] = "twine_legacy"


class PyPIRemoveRequest(BaseModel):
    content_hrefs: list[str]


@router.get("/repositories", dependencies=[Depends(require_admin)])
async def list_repositories() -> list[dict[str, Any]]:
    return await PythonAdapter().list_repositories()


@router.post("/repositories/init", dependencies=[Depends(require_admin)])
async def init_repository(body: InitPyPIRepoRequest) -> dict[str, Any]:
    return await PythonAdapter().init_repository(
        name=body.name.strip(),
        base_path=(body.base_path or body.name).strip(),
        allow_uploads=body.allow_uploads,
        description=body.description,
    )


@router.delete("/repositories/{repo_name}", dependencies=[Depends(require_admin)])
async def delete_repository(repo_name: str) -> dict[str, bool]:
    await PythonAdapter().delete_repository(repo_name)
    return {"ok": True}


@router.get("/repositories/{repo_name}/packages", dependencies=[Depends(require_admin)])
async def list_packages(
    repo_name: str,
    name: str = "",
    filename: str = "",
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    return await PythonAdapter().list_packages(
        repo_name, name=name, filename=filename, limit=limit, offset=offset
    )


@router.post("/repositories/{repo_name}/remove", dependencies=[Depends(require_admin)])
async def remove_packages(repo_name: str, body: PyPIRemoveRequest) -> dict[str, Any]:
    if not body.content_hrefs:
        raise HTTPException(status_code=400, detail="未选择要下架的包")
    task = await PythonAdapter().remove_packages(repo_name, body.content_hrefs)
    return {"task": task}


@router.post("/inspect", dependencies=[Depends(require_admin)])
async def inspect_packages(body: PyPIInspectRequest) -> dict[str, Any]:
    files = resolve_source_files(
        body.sources,
        extract_zip=body.extract_zip,
        ecosystem="pypi",
    )
    existing_sha: set[str] = set()
    existing_names: set[str] = set()
    if body.repo_name:
        try:
            existing = await PythonAdapter().list_all_repo_packages(body.repo_name)
            existing_sha = {str(p.get("sha256", "")) for p in existing if p.get("sha256")}
            existing_names = {str(p.get("filename", "")) for p in existing if p.get("filename")}
        except Exception:
            pass

    items = []
    for f in files:
        info = inspect_pypi_package(f.disk_path, display_name=f.display_name)
        already_exists = bool(
            info["sha256"] in existing_sha
            or info["canonical_filename"] in existing_names
            or info["actual_filename"] in existing_names
        )
        items.append(
            {
                **info,
                "already_exists": already_exists,
                "source": f.source,
                "path": f.rel_path,
            }
        )
    return {"items": items}


@router.post("/repositories/{repo_name}/import", dependencies=[Depends(require_admin)])
async def import_packages(repo_name: str, body: PyPIImportRequest) -> dict[str, Any]:
    if not body.items:
        raise HTTPException(status_code=400, detail="未提供任何待导入包")

    adapter = PythonAdapter()
    repo = await adapter.get_repository_by_name(repo_name)
    repo_href = repo["pulp_href"]
    base_path = ""
    if body.upload_mode == "twine_legacy":
        base_path = await adapter.ensure_uploads_enabled(repo_href)

    runner = get_task_runner()
    source_refs = [SourceRef(source=i.source, path=i.path) for i in body.items]
    resolved_list = resolve_source_files(source_refs)
    target_map = {
        (i.source, i.path): (i.target_filename or i.canonical_filename)
        for i in body.items
    }

    async def _run(ctx: JobContext) -> dict[str, Any]:
        client = get_pulp_client()
        existing = await adapter.list_all_repo_packages(repo_name)
        existing_sha = {str(p.get("sha256", "")) for p in existing if p.get("sha256")}
        existing_names = {str(p.get("filename", "")) for p in existing if p.get("filename")}

        created_hrefs: list[str] = []
        uploaded: list[str] = []
        skipped: list[str] = []
        failed: list[dict[str, str]] = []
        total = len(resolved_list)

        try:
            for idx, f in enumerate(resolved_list, start=1):
                info = inspect_pypi_package(f.disk_path, display_name=f.display_name)
                sha = str(info.get("sha256") or compute_sha256(f.disk_path))
                target_name = (
                    target_map.get((f.source, f.rel_path))
                    or str(info.get("canonical_filename") or f.display_name)
                )

                can_legacy = bool(info.get("can_upload_legacy", False))
                if not info["valid"] and not (body.upload_mode == "twine_legacy" and can_legacy):
                    failed.append({"file": f.display_name, "error": str(info["error"])})
                    ctx.log(f"跳过无效包 {f.display_name}: {info['error']}")
                    continue

                if body.skip_existing and (sha in existing_sha or target_name in existing_names):
                    skipped.append(target_name)
                    ctx.log(f"跳过已存在包: {target_name}")
                    continue

                mode_label = "Twine Legacy" if body.upload_mode == "twine_legacy" else "Content API"
                ctx.update(
                    progress=int((idx - 1) / max(total, 1) * 90),
                    current_step=f"[{mode_label}] 入库 ({idx}/{total}): {target_name}",
                    processed_items=idx - 1,
                    log=(
                        f"[{mode_label}] 上传 {target_name}"
                        + (f" (原文件名 {f.display_name})" if target_name != f.display_name else "")
                    ),
                )
                try:
                    if body.upload_mode == "twine_legacy":
                        await adapter.legacy_upload(
                            base_path=base_path,
                            file_path=f.disk_path,
                            target_filename=target_name,
                            sha256=sha,
                        )
                    else:
                        artifact_href = await client.upload_artifact(f.disk_path, sha256=sha)
                        content_href = await adapter.create_package_content(
                            artifact_href=artifact_href,
                            relative_path=target_name,
                        )
                        created_hrefs.append(content_href)
                    uploaded.append(target_name)
                    existing_sha.add(sha)
                    existing_names.add(target_name)
                except PulpAPIError as exc:
                    if body.skip_existing and "already exists" in str(exc).lower():
                        skipped.append(target_name)
                        ctx.log(f"跳过仓库已有包: {target_name}")
                    else:
                        failed.append({"file": target_name, "error": str(exc)})
                        ctx.log(f"入库失败 {target_name}: {exc}")
                except Exception as exc:
                    failed.append({"file": target_name, "error": str(exc)})
                    ctx.log(f"入库失败 {target_name}: {exc}")

            if body.upload_mode == "content_api" and created_hrefs:
                ctx.update(
                    progress=92,
                    processed_items=total,
                    current_step=f"批量关联 {len(created_hrefs)} 个包到仓库 {repo_name}",
                    log=f"执行 repository modify 添加 {len(created_hrefs)} 个包...",
                )
                await adapter.add_packages(repo_href, created_hrefs)

            if not uploaded and not skipped and failed:
                raise RuntimeError("所有 Python 包入库均失败，请检查任务日志")

            return {
                "upload_mode": body.upload_mode,
                "uploaded_count": len(uploaded),
                "skipped_count": len(skipped),
                "failed_count": len(failed),
                "uploaded": uploaded,
                "skipped": skipped,
                "failed": failed,
            }
        finally:
            cleanup_temp_paths(source_refs)

    return runner.submit(
        kind="pypi_import",
        title=f"导入 {len(resolved_list)} 个 PyPI 包到 {repo_name} ({body.upload_mode})",
        ecosystem="pypi",
        total_items=len(resolved_list),
        coro_factory=_run,
        audit_action="pypi_import",
        audit_target=repo_name,
    )
