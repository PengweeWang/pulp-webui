"""Docker / OCI container registry endpoints (pulp_container + skopeo)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.auth import require_admin
from app.inspectors.docker_tar import inspect_docker_archive
from app.pulp.container import ContainerAdapter
from app.services.staging_service import SourceRef, cleanup_temp_paths, resolve_source_files
from app.workers.skopeo_runner import push_archive_images
from app.workers.task_runner import JobContext, get_task_runner

router = APIRouter(prefix="/api/v1/docker", tags=["docker"])


class DockerInspectRequest(BaseModel):
    source: SourceRef


class DockerMapping(BaseModel):
    source_ref: str
    target_ref: str


class DockerImportRequest(BaseModel):
    source: SourceRef
    archive_format: str = "docker-archive"
    mappings: list[DockerMapping]


class DockerPrivacyRequest(BaseModel):
    private: bool


class DockerUntagRequest(BaseModel):
    tag: str


class DockerRemoveImageRequest(BaseModel):
    digest: str


@router.get("/repositories", dependencies=[Depends(require_admin)])
async def list_repositories() -> list[dict[str, Any]]:
    return await ContainerAdapter().list_repositories()


@router.get("/repositories/{repo_name:path}/details", dependencies=[Depends(require_admin)])
async def get_repository_details(repo_name: str) -> dict[str, Any]:
    return await ContainerAdapter().list_tags_and_manifests(repo_name)


@router.patch("/repositories/{repo_name:path}/privacy", dependencies=[Depends(require_admin)])
async def set_privacy(repo_name: str, body: DockerPrivacyRequest) -> dict[str, Any]:
    return await ContainerAdapter().set_privacy(repo_name, body.private)


@router.post("/repositories/{repo_name:path}/untag", dependencies=[Depends(require_admin)])
async def untag_image(repo_name: str, body: DockerUntagRequest) -> dict[str, Any]:
    return await ContainerAdapter().untag(repo_name, body.tag)


@router.post("/repositories/{repo_name:path}/remove-image", dependencies=[Depends(require_admin)])
async def remove_image(repo_name: str, body: DockerRemoveImageRequest) -> dict[str, Any]:
    return await ContainerAdapter().remove_image(repo_name, body.digest)


@router.delete("/repositories/{repo_name:path}", dependencies=[Depends(require_admin)])
async def delete_repository(repo_name: str) -> dict[str, Any]:
    return await ContainerAdapter().delete_repository(repo_name)


@router.post("/inspect", dependencies=[Depends(require_admin)])
async def inspect_tar(body: DockerInspectRequest) -> dict[str, Any]:
    files = resolve_source_files([body.source])
    if len(files) != 1:
        raise HTTPException(status_code=400, detail="请选择单个 .tar 或 .tar.gz 镜像归档文件")
    info = inspect_docker_archive(files[0].disk_path, display_name=files[0].display_name)
    return {**info, "source": files[0].source, "path": files[0].rel_path}


@router.post("/import", dependencies=[Depends(require_admin)])
async def import_tar(body: DockerImportRequest) -> dict[str, Any]:
    files = resolve_source_files([body.source])
    if len(files) != 1:
        raise HTTPException(status_code=400, detail="镜像归档文件不存在")
    if not body.mappings:
        raise HTTPException(status_code=400, detail="请至少指定一个目标镜像映射")

    resolved_file = files[0]
    mappings_dicts = [{"source_ref": m.source_ref, "target_ref": m.target_ref} for m in body.mappings]
    runner = get_task_runner()

    async def _run(ctx: JobContext) -> dict[str, Any]:
        try:
            return await push_archive_images(
                archive_path=resolved_file.disk_path,
                archive_format=body.archive_format,
                mappings=mappings_dicts,
                ctx=ctx,
            )
        finally:
            cleanup_temp_paths([body.source])

    targets_label = ", ".join(m.target_ref for m in body.mappings[:2])
    if len(body.mappings) > 2:
        targets_label += f" 等 {len(body.mappings)} 个"

    return runner.submit(
        kind="docker_import",
        title=f"导入 Docker 镜像: {targets_label}",
        ecosystem="docker",
        total_items=len(body.mappings),
        coro_factory=_run,
        audit_action="docker_import",
        audit_target=targets_label,
    )
