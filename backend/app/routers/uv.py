"""uv Python standalone interpreter mirror endpoints (pulp_file)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel

from app.auth import require_admin
from app.inspectors.uv_inspector import (
    build_uv_coverage_matrix,
    inspect_uv_tarball,
    load_saved_uv_manifest,
    parse_uv_metadata_payload,
)
from app.pulp.client import get_pulp_client
from app.pulp.file import FileAdapter
from app.services.staging_service import SourceRef, cleanup_temp_paths, resolve_source_files
from app.workers.task_runner import JobContext, get_task_runner

router = APIRouter(prefix="/api/v1/uv", tags=["uv"])


class InitUvRepoRequest(BaseModel):
    name: str = "uv-python"
    base_path: str | None = None
    description: str = "uv Python standalone interpreter mirror"


class UvInspectRequest(BaseModel):
    sources: list[SourceRef]
    extract_zip: bool = True


class UvImportItem(BaseModel):
    source: str = "upload"
    path: str
    relative_path: str


class UvImportRequest(BaseModel):
    items: list[UvImportItem]
    extract_zip: bool = True


class UvRemoveRequest(BaseModel):
    content_hrefs: list[str]


@router.get("/repositories", dependencies=[Depends(require_admin)])
async def list_repositories() -> list[dict[str, Any]]:
    return await FileAdapter().list_repositories(ecosystem="uv-python")


@router.post("/repositories/init", dependencies=[Depends(require_admin)])
async def init_repository(body: InitUvRepoRequest) -> dict[str, Any]:
    return await FileAdapter().init_repository(
        name=body.name.strip(),
        base_path=(body.base_path or body.name).strip(),
        description=body.description,
        labels={"ecosystem": "uv-python"},
    )


@router.delete("/repositories/{repo_name}", dependencies=[Depends(require_admin)])
async def delete_repository(repo_name: str) -> dict[str, bool]:
    await FileAdapter().delete_repository(repo_name)
    return {"ok": True}


@router.get("/repositories/{repo_name}/files", dependencies=[Depends(require_admin)])
async def list_files(repo_name: str) -> dict[str, Any]:
    files = await FileAdapter().list_files(repo_name)
    manifest = load_saved_uv_manifest()
    matrix = build_uv_coverage_matrix(files, manifest)
    return {"files": files, "matrix": matrix}


@router.post("/manifest", dependencies=[Depends(require_admin)])
async def upload_manifest(file: UploadFile = File(...)) -> dict[str, Any]:
    content = await file.read()
    parsed = parse_uv_metadata_payload(file.filename or "manifest.json", content)
    return {"source_filename": parsed["source_filename"], "count": len(parsed["entries"])}


@router.post("/inspect", dependencies=[Depends(require_admin)])
async def inspect_tarballs(body: UvInspectRequest) -> dict[str, Any]:
    files = resolve_source_files(
        body.sources,
        allowed_extensions=(".tar.gz", ".tar.zst"),
        extract_zip=body.extract_zip,
        ecosystem="uv",
    )
    items = []
    for f in files:
        info = inspect_uv_tarball(f.disk_path, display_name=f.display_name)
        items.append({**info, "source": f.source, "path": f.rel_path})
    return {"items": items}


@router.post("/repositories/{repo_name}/import", dependencies=[Depends(require_admin)])
async def import_tarballs(repo_name: str, body: UvImportRequest) -> dict[str, Any]:
    if not body.items:
        raise HTTPException(status_code=400, detail="未提供任何待上传解释器包")

    adapter = FileAdapter()
    await adapter.get_repository_by_name(repo_name)
    source_refs = [SourceRef(source=i.source, path=i.path) for i in body.items]
    resolved_list = resolve_source_files(
        source_refs,
        extract_zip=body.extract_zip,
        ecosystem="uv",
    )
    rel_map = {(i.source, i.path): i.relative_path.lstrip("/") for i in body.items}
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        client = get_pulp_client()
        existing_files = await adapter.list_files(repo_name)
        existing_by_rel = {f["relative_path"]: f for f in existing_files}

        add_hrefs: list[str] = []
        remove_hrefs: list[str] = []
        uploaded: list[str] = []
        skipped: list[str] = []
        total = len(resolved_list)

        try:
            for idx, f in enumerate(resolved_list, start=1):
                info = inspect_uv_tarball(f.disk_path, display_name=f.display_name)
                rel_path = rel_map.get((f.source, f.rel_path)) or str(info["suggested_relative_path"])
                sha = str(info["sha256"])

                existing = existing_by_rel.get(rel_path)
                if existing and existing.get("sha256") == sha:
                    skipped.append(rel_path)
                    ctx.log(f"秒传去重跳过: {rel_path}")
                    continue
                if existing:
                    remove_hrefs.append(existing["pulp_href"])

                ctx.update(
                    progress=int((idx - 1) / max(total, 1) * 85),
                    processed_items=idx - 1,
                    current_step=f"上传 uv Python ({idx}/{total}): {rel_path}",
                    log=f"入库 {rel_path}",
                )
                artifact_href = await client.upload_artifact(f.disk_path, sha256=sha)
                content_href = await adapter.create_file_content(
                    artifact_href=artifact_href,
                    relative_path=rel_path,
                )
                add_hrefs.append(content_href)
                uploaded.append(rel_path)

            if add_hrefs or remove_hrefs:
                ctx.update(
                    progress=90,
                    processed_items=total,
                    current_step="生成单版本并发布 uv 镜像索引",
                    log=f"提交版本修改 (+{len(add_hrefs)} / -{len(remove_hrefs)}) 并发布...",
                )
                await adapter.modify_and_publish(
                    repo_name,
                    add_content_units=add_hrefs or None,
                    remove_content_units=remove_hrefs or None,
                )

            return {
                "uploaded_count": len(uploaded),
                "skipped_count": len(skipped),
                "uploaded": uploaded,
                "skipped": skipped,
            }
        finally:
            cleanup_temp_paths(
                [*source_refs, *(SourceRef(source=f.source, path=f.rel_path) for f in resolved_list)]
            )

    return runner.submit(
        kind="uv_import",
        title=f"增量上传 {len(resolved_list)} 个 uv Python 包到 {repo_name}",
        ecosystem="uv",
        total_items=len(resolved_list),
        coro_factory=_run,
        audit_action="uv_import",
        audit_target=repo_name,
    )


@router.post("/repositories/{repo_name}/remove", dependencies=[Depends(require_admin)])
async def remove_files(repo_name: str, body: UvRemoveRequest) -> dict[str, Any]:
    if not body.content_hrefs:
        raise HTTPException(status_code=400, detail="未选择要移除的文件")
    res = await FileAdapter().modify_and_publish(
        repo_name, remove_content_units=body.content_hrefs
    )
    return res
