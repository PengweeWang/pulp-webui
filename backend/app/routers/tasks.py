"""Background task status and SSE streaming endpoints."""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from app.auth import require_admin
from app.db import get_db
from app.workers.task_runner import get_task_runner

router = APIRouter(prefix="/api/v1/tasks", tags=["tasks"])


@router.get("", dependencies=[Depends(require_admin)])
async def list_tasks(limit: int = 50, ecosystem: str | None = None) -> list[dict[str, Any]]:
    return get_db().list_jobs(limit=limit, ecosystem=ecosystem)


@router.get("/stream", dependencies=[Depends(require_admin)])
async def stream_tasks() -> StreamingResponse:
    runner = get_task_runner()
    return StreamingResponse(
        runner.subscribe(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/{job_id}", dependencies=[Depends(require_admin)])
async def get_task(job_id: str) -> dict[str, Any]:
    job = get_db().get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    return job


@router.get("/{job_id}/stream", dependencies=[Depends(require_admin)])
async def stream_single_task(job_id: str) -> StreamingResponse:
    runner = get_task_runner()
    return StreamingResponse(
        runner.subscribe(job_id=job_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
