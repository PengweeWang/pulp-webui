"""Async Pulp REST API v3 client with task polling, pagination, and chunked uploads."""

from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx

from app.config import Settings, get_settings


class PulpAPIError(Exception):
    """Raised when Pulp API returns an error or task fails."""

    def __init__(self, message: str, status_code: int = 500, detail: Any = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.detail = detail


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(4 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


class PulpClient:
    """Thin async wrapper around Pulp 3 REST API."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self.base_url = self.settings.pulp_url.rstrip("/")

    def _client(self, timeout: float = 120.0) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self.base_url,
            auth=(self.settings.pulp_username, self.settings.resolved_pulp_password()),
            verify=not self.settings.pulp_insecure_ssl,
            timeout=httpx.Timeout(timeout, connect=10.0),
        )

    def _normalize_path(self, path_or_href: str) -> str:
        if path_or_href.startswith("http://") or path_or_href.startswith("https://"):
            return path_or_href
        if path_or_href.startswith("/"):
            return path_or_href
        return f"/pulp/api/v3/{path_or_href}"

    @staticmethod
    def _extract_error(resp: httpx.Response) -> str:
        try:
            data = resp.json()
            if isinstance(data, dict):
                if "detail" in data:
                    return str(data["detail"])
                return "; ".join(f"{k}: {v}" for k, v in data.items())
            return str(data)
        except Exception:
            return resp.text or f"HTTP {resp.status_code}"

    async def request(
        self,
        method: str,
        path_or_href: str,
        *,
        params: dict[str, Any] | None = None,
        json: Any = None,
        data: Any = None,
        files: Any = None,
        headers: dict[str, str] | None = None,
        timeout: float = 120.0,
    ) -> Any:
        url = self._normalize_path(path_or_href)
        async with self._client(timeout=timeout) as client:
            resp = await client.request(
                method,
                url,
                params=params,
                json=json,
                data=data,
                files=files,
                headers=headers,
            )
        if resp.status_code >= 400:
            raise PulpAPIError(
                f"Pulp API {method} {url} 失败 ({resp.status_code}): {self._extract_error(resp)}",
                status_code=resp.status_code,
                detail=resp.text,
            )
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json()

    async def get(self, path_or_href: str, params: dict[str, Any] | None = None) -> Any:
        return await self.request("GET", path_or_href, params=params)

    async def post(
        self,
        path_or_href: str,
        json: Any = None,
        data: Any = None,
        files: Any = None,
        timeout: float = 180.0,
    ) -> Any:
        return await self.request(
            "POST", path_or_href, json=json, data=data, files=files, timeout=timeout
        )

    async def patch(self, path_or_href: str, json: Any = None) -> Any:
        return await self.request("PATCH", path_or_href, json=json)

    async def put(
        self,
        path_or_href: str,
        *,
        data: Any = None,
        files: Any = None,
        headers: dict[str, str] | None = None,
        timeout: float = 300.0,
    ) -> Any:
        return await self.request(
            "PUT", path_or_href, data=data, files=files, headers=headers, timeout=timeout
        )

    async def delete(self, path_or_href: str) -> Any:
        return await self.request("DELETE", path_or_href)

    async def paginate(
        self, path_or_href: str, params: dict[str, Any] | None = None, page_size: int = 200
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        offset = 0
        query = dict(params or {})
        query["limit"] = page_size
        while True:
            query["offset"] = offset
            page = await self.get(path_or_href, params=query)
            if not isinstance(page, dict) or "results" not in page:
                break
            batch = page["results"]
            results.extend(batch)
            if not page.get("next") or len(batch) < page_size:
                break
            offset += page_size
        return results

    async def status(self) -> dict[str, Any]:
        return await self.get("/pulp/api/v3/status/")

    async def resolved_public_url(self) -> str:
        if self.settings.pulp_public_url:
            val = self.settings.pulp_public_url.strip()
            if val.lower() == "auto":
                return "auto"
            return val.rstrip("/")
        try:
            st = await self.status()
            origin = st.get("content_settings", {}).get("content_origin")
            if origin:
                return str(origin).rstrip("/")
        except Exception:
            pass
        return self.base_url

    async def wait_for_task(
        self,
        task_or_response: str | dict[str, Any],
        *,
        poll_interval: float = 0.5,
        timeout: float = 1800.0,
        on_poll: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ) -> dict[str, Any]:
        if isinstance(task_or_response, dict):
            if "task" in task_or_response:
                task_href = str(task_or_response["task"])
            elif "pulp_href" in task_or_response and "/tasks/" in str(
                task_or_response["pulp_href"]
            ):
                task_href = str(task_or_response["pulp_href"])
            else:
                return task_or_response
        else:
            task_href = task_or_response

        deadline = asyncio.get_running_loop().time() + timeout
        while True:
            task = await self.get(task_href)
            if on_poll:
                await on_poll(task)
            state = task.get("state")
            if state == "completed":
                return task
            if state in ("failed", "canceled", "skipped"):
                err = task.get("error") or {}
                desc = (
                    err.get("description")
                    or err.get("reason")
                    or str(err)
                    or f"Pulp task {state}"
                )
                raise PulpAPIError(f"Pulp 任务失败 ({state}): {desc}", detail=task)
            if asyncio.get_running_loop().time() > deadline:
                raise PulpAPIError(f"等待 Pulp 任务超时: {task_href}")
            await asyncio.sleep(poll_interval)

    async def maybe_wait_task(self, resp: Any) -> Any:
        if isinstance(resp, dict) and "task" in resp:
            return await self.wait_for_task(resp["task"])
        return resp

    async def find_artifact_by_sha256(self, sha256: str) -> str | None:
        resp = await self.get("/pulp/api/v3/artifacts/", params={"sha256": sha256, "limit": 1})
        results = resp.get("results", []) if isinstance(resp, dict) else []
        if results:
            return str(results[0]["pulp_href"])
        return None

    async def upload_artifact(
        self,
        file_path: Path,
        sha256: str | None = None,
        on_chunk: Callable[[int, int], Awaitable[None]] | None = None,
    ) -> str:
        """Deduplicate by sha256 or upload via Pulp chunked upload API, returning artifact_href."""
        digest = sha256 or compute_sha256(file_path)
        existing = await self.find_artifact_by_sha256(digest)
        if existing:
            return existing

        size = file_path.stat().st_size
        chunk_size = self.settings.upload_chunk_size
        if size <= chunk_size:
            with file_path.open("rb") as f:
                artifact = await self.post(
                    "/pulp/api/v3/artifacts/",
                    data={"sha256": digest},
                    files={"file": (file_path.name, f, "application/octet-stream")},
                    timeout=300.0,
                )
            if on_chunk:
                await on_chunk(size, size)
            return str(artifact["pulp_href"])

        upload = await self.post("/pulp/api/v3/uploads/", json={"size": size})
        upload_href = str(upload["pulp_href"])
        try:
            start = 0
            with file_path.open("rb") as f:
                while start < size:
                    chunk = f.read(chunk_size)
                    if not chunk:
                        break
                    end = start + len(chunk) - 1
                    chunk_sha = hashlib.sha256(chunk).hexdigest()
                    await self.put(
                        upload_href,
                        data={"sha256": chunk_sha},
                        files={"file": (file_path.name, chunk, "application/octet-stream")},
                        headers={"Content-Range": f"bytes {start}-{end}/{size}"},
                        timeout=300.0,
                    )
                    start += len(chunk)
                    if on_chunk:
                        await on_chunk(start, size)
            commit_resp = await self.post(f"{upload_href}commit/", json={"sha256": digest})
            task = await self.wait_for_task(commit_resp)
            created = task.get("created_resources") or []
            if not created:
                raise PulpAPIError("分片上传提交后未生成 Artifact", detail=task)
            return str(created[0])
        except Exception:
            try:
                await self.delete(upload_href)
            except Exception:
                pass
            raise

    async def orphan_cleanup(self, protection_time: int = 0) -> dict[str, Any]:
        resp = await self.post(
            "/pulp/api/v3/orphans/cleanup/",
            json={"orphan_protection_time": protection_time},
        )
        return await self.wait_for_task(resp)

    async def probe_url(self, relative_or_full_url: str) -> dict[str, Any]:
        url = (
            relative_or_full_url
            if relative_or_full_url.startswith("http")
            else f"{self.base_url}{relative_or_full_url}"
        )
        async with httpx.AsyncClient(
            verify=not self.settings.pulp_insecure_ssl,
            follow_redirects=True,
            timeout=10.0,
        ) as client:
            try:
                resp = await client.head(url)
                if resp.status_code == 405:
                    resp = await client.get(url)
                return {"url": url, "status_code": resp.status_code, "ok": 200 <= resp.status_code < 400}
            except Exception as exc:
                return {"url": url, "status_code": 0, "ok": False, "error": str(exc)}


def get_pulp_client() -> PulpClient:
    return PulpClient()
