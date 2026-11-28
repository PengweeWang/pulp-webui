"""Background task execution engine with SQLite persistence and SSE broadcasting."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
import json
from typing import Any
import uuid

from app.db import Database, get_db


class JobContext:
    """Passed to background task coroutines so they can report progress and logs."""

    def __init__(self, runner: "TaskRunner", job_id: str) -> None:
        self._runner = runner
        self.job_id = job_id

    def update(
        self,
        *,
        progress: int | None = None,
        current_step: str | None = None,
        total_items: int | None = None,
        processed_items: int | None = None,
        pulp_task_href: str | None = None,
        log: str | None = None,
    ) -> None:
        self._runner._update_and_notify(
            self.job_id,
            status="running",
            progress=progress,
            current_step=current_step,
            total_items=total_items,
            processed_items=processed_items,
            pulp_task_href=pulp_task_href,
            append_log=log,
        )

    def log(self, message: str) -> None:
        self._runner._update_and_notify(self.job_id, append_log=message)


class TaskRunner:
    """Manages async background jobs and fans out updates to SSE subscribers."""

    def __init__(self, db: Database | None = None) -> None:
        self.db = db or get_db()
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._running: dict[str, asyncio.Task[Any]] = {}

    def _broadcast(self, job: dict[str, Any]) -> None:
        dead: list[asyncio.Queue[dict[str, Any]]] = []
        for q in self._subscribers:
            try:
                q.put_nowait(job)
            except asyncio.QueueFull:
                dead.append(q)
        for q in dead:
            self._subscribers.discard(q)

    def _update_and_notify(self, job_id: str, **kwargs: Any) -> dict[str, Any] | None:
        job = self.db.update_job(job_id, **kwargs)
        if job:
            self._broadcast(job)
        return job

    def submit(
        self,
        *,
        kind: str,
        title: str,
        ecosystem: str,
        total_items: int,
        coro_factory: Callable[[JobContext], Awaitable[Any]],
        audit_action: str | None = None,
        audit_target: str = "",
    ) -> dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        job = self.db.create_job(
            job_id=job_id,
            kind=kind,
            title=title,
            ecosystem=ecosystem,
            total_items=total_items,
        )
        self._broadcast(job)

        async def _run() -> None:
            ctx = JobContext(self, job_id)
            self._update_and_notify(
                job_id,
                status="running",
                current_step="任务开始执行",
                append_log=f"开始任务: {title}",
            )
            try:
                result = await coro_factory(ctx)
                self._update_and_notify(
                    job_id,
                    status="completed",
                    progress=100,
                    current_step="已完成",
                    result=result if result is not None else {},
                    append_log="任务执行成功",
                )
                if audit_action:
                    self.db.add_audit_log(
                        action=audit_action,
                        ecosystem=ecosystem,
                        target=audit_target or title,
                        status="success",
                        details=result if isinstance(result, dict) else {"result": result},
                    )
            except Exception as exc:
                err_msg = str(exc)
                self._update_and_notify(
                    job_id,
                    status="failed",
                    current_step="执行失败",
                    error=err_msg,
                    append_log=f"错误: {err_msg}",
                )
                if audit_action:
                    self.db.add_audit_log(
                        action=audit_action,
                        ecosystem=ecosystem,
                        target=audit_target or title,
                        status="failed",
                        details={"error": err_msg},
                    )
            finally:
                self._running.pop(job_id, None)

        task = asyncio.create_task(_run(), name=f"job-{job_id}")
        self._running[job_id] = task
        return job

    async def subscribe(self, job_id: str | None = None) -> AsyncIterator[str]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=200)
        self._subscribers.add(q)
        try:
            # Send initial snapshot
            if job_id:
                current = self.db.get_job(job_id)
                if current:
                    yield f"data: {json.dumps(current, ensure_ascii=False)}\n\n"
            else:
                recent = self.db.list_jobs(limit=25)
                yield f"event: snapshot\ndata: {json.dumps(recent, ensure_ascii=False)}\n\n"

            while True:
                try:
                    job = await asyncio.wait_for(q.get(), timeout=20.0)
                    if job_id and job["id"] != job_id:
                        continue
                    yield f"data: {json.dumps(job, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            self._subscribers.discard(q)


_runner: TaskRunner | None = None


def get_task_runner() -> TaskRunner:
    global _runner
    if _runner is None:
        _runner = TaskRunner()
    return _runner
