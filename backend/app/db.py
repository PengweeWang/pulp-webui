"""SQLite storage for background jobs, audit logs, and cached settings/manifests."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any, Iterator

from app.config import get_settings


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    """Thread-safe SQLite wrapper using WAL mode."""

    def __init__(self, db_path: Path | None = None) -> None:
        self._path = db_path or get_settings().db_path
        self._lock = threading.Lock()
        self._init_schema()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = sqlite3.connect(self._path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()

    def _init_schema(self) -> None:
        with self.connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    ecosystem TEXT NOT NULL,
                    status TEXT NOT NULL,
                    progress INTEGER NOT NULL DEFAULT 0,
                    current_step TEXT NOT NULL DEFAULT '',
                    total_items INTEGER NOT NULL DEFAULT 0,
                    processed_items INTEGER NOT NULL DEFAULT 0,
                    pulp_task_href TEXT,
                    result_json TEXT,
                    error TEXT,
                    logs_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS audit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    action TEXT NOT NULL,
                    ecosystem TEXT NOT NULL,
                    target TEXT NOT NULL,
                    status TEXT NOT NULL,
                    details_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                )
                """
            )

    def create_job(
        self,
        job_id: str,
        kind: str,
        title: str,
        ecosystem: str,
        total_items: int = 0,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, kind, title, ecosystem, status, progress,
                    current_step, total_items, processed_items,
                    logs_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'queued', 0, '等待执行', ?, 0, '[]', ?, ?)
                """,
                (job_id, kind, title, ecosystem, total_items, now, now),
            )
        return self.get_job(job_id)  # type: ignore[return-value]

    def update_job(
        self,
        job_id: str,
        *,
        status: str | None = None,
        progress: int | None = None,
        current_step: str | None = None,
        total_items: int | None = None,
        processed_items: int | None = None,
        pulp_task_href: str | None = None,
        result: Any | None = None,
        error: str | None = None,
        append_log: str | None = None,
    ) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                return None

            logs: list[str] = json.loads(row["logs_json"] or "[]")
            if append_log:
                ts = datetime.now(timezone.utc).strftime("%H:%M:%S")
                logs.append(f"[{ts}] {append_log}")
                if len(logs) > 500:
                    logs = logs[-500:]

            fields: dict[str, Any] = {
                "updated_at": utc_now_iso(),
                "logs_json": json.dumps(logs, ensure_ascii=False),
            }
            if status is not None:
                fields["status"] = status
            if progress is not None:
                fields["progress"] = max(0, min(100, progress))
            if current_step is not None:
                fields["current_step"] = current_step
            if total_items is not None:
                fields["total_items"] = total_items
            if processed_items is not None:
                fields["processed_items"] = processed_items
            if pulp_task_href is not None:
                fields["pulp_task_href"] = pulp_task_href
            if result is not None:
                fields["result_json"] = json.dumps(result, ensure_ascii=False)
            if error is not None:
                fields["error"] = error

            assignments = ", ".join(f"{k} = ?" for k in fields)
            values = list(fields.values()) + [job_id]
            conn.execute(f"UPDATE jobs SET {assignments} WHERE id = ?", values)

        return self.get_job(job_id)

    def _row_to_job(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "kind": row["kind"],
            "title": row["title"],
            "ecosystem": row["ecosystem"],
            "status": row["status"],
            "progress": row["progress"],
            "current_step": row["current_step"],
            "total_items": row["total_items"],
            "processed_items": row["processed_items"],
            "pulp_task_href": row["pulp_task_href"],
            "result": json.loads(row["result_json"]) if row["result_json"] else None,
            "error": row["error"],
            "logs": json.loads(row["logs_json"] or "[]"),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            return self._row_to_job(row) if row else None

    def list_jobs(self, limit: int = 50, ecosystem: str | None = None) -> list[dict[str, Any]]:
        with self.connect() as conn:
            if ecosystem:
                rows = conn.execute(
                    "SELECT * FROM jobs WHERE ecosystem = ? ORDER BY created_at DESC LIMIT ?",
                    (ecosystem, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [self._row_to_job(r) for r in rows]

    def mark_interrupted_jobs_failed(self) -> None:
        """Mark any leftover running/queued jobs as failed after process restart."""
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE jobs
                SET status = 'failed',
                    error = COALESCE(error, '服务重启，后台任务中断'),
                    updated_at = ?
                WHERE status IN ('queued', 'running')
                """,
                (now,),
            )

    def add_audit_log(
        self,
        action: str,
        ecosystem: str,
        target: str,
        status: str = "success",
        details: dict[str, Any] | None = None,
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO audit_logs (action, ecosystem, target, status, details_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    action,
                    ecosystem,
                    target,
                    status,
                    json.dumps(details or {}, ensure_ascii=False),
                    utc_now_iso(),
                ),
            )

    def list_audit_logs(
        self, limit: int = 100, ecosystem: str | None = None
    ) -> list[dict[str, Any]]:
        with self.connect() as conn:
            if ecosystem:
                rows = conn.execute(
                    "SELECT * FROM audit_logs WHERE ecosystem = ? ORDER BY id DESC LIMIT ?",
                    (ecosystem, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [
                {
                    "id": r["id"],
                    "action": r["action"],
                    "ecosystem": r["ecosystem"],
                    "target": r["target"],
                    "status": r["status"],
                    "details": json.loads(r["details_json"] or "{}"),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]


_db: Database | None = None


def get_db() -> Database:
    global _db
    if _db is None:
        _db = Database()
    return _db
