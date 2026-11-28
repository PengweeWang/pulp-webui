"""Staging directory, file upload, chunked upload, and ZIP extraction routes."""

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import BaseModel

from app.auth import require_admin
from app.services.staging_service import (
    SourceRef,
    cleanup_temp_paths,
    complete_chunked_upload,
    init_chunked_upload,
    list_import_directory,
    save_uploaded_batch,
    write_chunk,
)

router = APIRouter(prefix="/api/v1/staging", tags=["staging"])


class ChunkInitRequest(BaseModel):
    filename: str
    size: int


class ChunkCompleteRequest(BaseModel):
    extract_zip: bool = False
    ecosystem: str = ""
    allowed_extensions: str = ""


class CleanupSourcesRequest(BaseModel):
    sources: list[SourceRef]


@router.get("/import-dir", dependencies=[Depends(require_admin)])
async def browse_import_dir(path: str = "") -> dict[str, object]:
    return list_import_directory(path)


@router.post("/uploads/batch", dependencies=[Depends(require_admin)])
async def upload_batch(
    files: list[UploadFile] = File(...),
    extract_zip: bool = Form(default=False),
    ecosystem: str = Form(default=""),
    allowed_extensions: str = Form(default=""),
) -> dict[str, object]:
    return await save_uploaded_batch(
        files,
        extract_zip=extract_zip,
        ecosystem=ecosystem or None,
        allowed_extensions=allowed_extensions or None,
    )


@router.post("/uploads/init", dependencies=[Depends(require_admin)])
async def chunked_init(body: ChunkInitRequest) -> dict[str, object]:
    return init_chunked_upload(body.filename, body.size)


@router.put("/uploads/{upload_id}/chunk", dependencies=[Depends(require_admin)])
async def chunked_put(upload_id: str, request: Request, offset: int = 0) -> dict[str, object]:
    data = await request.body()
    return write_chunk(upload_id, offset, data)


@router.post("/uploads/{upload_id}/complete", dependencies=[Depends(require_admin)])
async def chunked_complete(upload_id: str, body: ChunkCompleteRequest) -> dict[str, object]:
    return complete_chunked_upload(
        upload_id,
        extract_zip=body.extract_zip,
        ecosystem=body.ecosystem or None,
        allowed_extensions=body.allowed_extensions or None,
    )


@router.post("/cleanup", dependencies=[Depends(require_admin)])
async def cleanup_staging_uploads(body: CleanupSourcesRequest) -> dict[str, bool]:
    cleanup_temp_paths(body.sources)
    return {"ok": True}
