"""Pulp PyPI (pulp_python) REST API + Twine Legacy upload adapter."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.pulp.client import PulpAPIError, PulpClient, compute_sha256, get_pulp_client


class PythonAdapter:
    def __init__(self, client: PulpClient | None = None) -> None:
        self.client = client or get_pulp_client()

    async def list_repositories(self) -> list[dict[str, Any]]:
        repos = await self.client.paginate("/pulp/api/v3/repositories/python/python/")
        dists = await self.client.paginate("/pulp/api/v3/distributions/python/pypi/")
        dist_by_repo: dict[str, list[dict[str, Any]]] = {}
        for d in dists:
            repo_href = d.get("repository")
            if repo_href:
                dist_by_repo.setdefault(repo_href, []).append(d)

        public_url = await self.client.resolved_public_url()
        enriched: list[dict[str, Any]] = []
        for r in repos:
            href = r["pulp_href"]
            repo_dists = dist_by_repo.get(href, [])
            base_path = repo_dists[0]["base_path"] if repo_dists else None
            enriched.append(
                {
                    **r,
                    "distributions": repo_dists,
                    "base_path": base_path,
                    "simple_url": f"{public_url}/pypi/{base_path}/simple/" if base_path else None,
                    "legacy_url": f"{public_url}/pypi/{base_path}/legacy/" if base_path else None,
                    "allow_uploads": (
                        bool(repo_dists[0].get("allow_uploads")) if repo_dists else False
                    ),
                }
            )
        return enriched

    async def get_repository_by_name(self, name: str) -> dict[str, Any]:
        resp = await self.client.get(
            "/pulp/api/v3/repositories/python/python/", params={"name": name, "limit": 1}
        )
        results = resp.get("results", [])
        if not results:
            raise PulpAPIError(f"未找到 PyPI 仓库: {name}", status_code=404)
        return results[0]

    async def get_distribution_for_repo(self, repo_href: str) -> dict[str, Any] | None:
        dists = await self.client.paginate(
            "/pulp/api/v3/distributions/python/pypi/", params={"repository": repo_href}
        )
        return dists[0] if dists else None

    async def ensure_uploads_enabled(self, repo_href: str) -> str:
        dist = await self.get_distribution_for_repo(repo_href)
        if not dist:
            raise PulpAPIError("该 PyPI 仓库尚未绑定 Distribution，无法通过 Twine Legacy 端点上传", status_code=400)
        if not dist.get("allow_uploads"):
            task = await self.client.patch(dist["pulp_href"], json={"allow_uploads": True})
            await self.client.maybe_wait_task(task)
        return str(dist["base_path"])

    async def init_repository(
        self,
        *,
        name: str,
        base_path: str | None = None,
        allow_uploads: bool = True,
        description: str = "",
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"name": name}
        if description:
            body["description"] = description
        repo = await self.client.post("/pulp/api/v3/repositories/python/python/", json=body)
        bp = (base_path or name).strip("/")
        dist_task = await self.client.post(
            "/pulp/api/v3/distributions/python/pypi/",
            json={
                "name": name,
                "base_path": bp,
                "repository": repo["pulp_href"],
                "allow_uploads": allow_uploads,
            },
        )
        await self.client.maybe_wait_task(dist_task)
        return repo

    async def delete_repository(self, name: str) -> None:
        repo = await self.get_repository_by_name(name)
        dists = await self.client.paginate(
            "/pulp/api/v3/distributions/python/pypi/", params={"repository": repo["pulp_href"]}
        )
        for d in dists:
            task = await self.client.delete(d["pulp_href"])
            await self.client.maybe_wait_task(task)
        task = await self.client.delete(repo["pulp_href"])
        await self.client.maybe_wait_task(task)

    async def list_packages(
        self,
        repo_name: str,
        *,
        name: str = "",
        filename: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        latest_ver = repo.get("latest_version_href")
        if not latest_ver:
            return {"count": 0, "results": []}
        params: dict[str, Any] = {
            "repository_version": latest_ver,
            "limit": limit,
            "offset": offset,
        }
        if name:
            params["name__contains"] = name
        if filename:
            params["filename__contains"] = filename
        return await self.client.get("/pulp/api/v3/content/python/packages/", params=params)

    async def list_all_repo_packages(self, repo_name: str) -> list[dict[str, Any]]:
        repo = await self.get_repository_by_name(repo_name)
        latest_ver = repo.get("latest_version_href")
        if not latest_ver:
            return []
        return await self.client.paginate(
            "/pulp/api/v3/content/python/packages/",
            params={"repository_version": latest_ver},
        )

    async def legacy_upload(
        self,
        *,
        base_path: str,
        file_path: Path,
        target_filename: str,
        sha256: str | None = None,
    ) -> dict[str, Any]:
        """Upload a Python package via Pulp's Twine-compatible /pypi/<base_path>/legacy/ endpoint."""
        digest = sha256 or compute_sha256(file_path)
        endpoint = f"/pypi/{base_path.strip('/')}/legacy/"
        with file_path.open("rb") as f:
            resp = await self.client.post(
                endpoint,
                data={
                    ":action": "file_upload",
                    "protocol_version": "1",
                    "sha256_digest": digest,
                },
                files={"content": (target_filename, f, "application/octet-stream")},
                timeout=300.0,
            )
        if isinstance(resp, dict) and isinstance(resp.get("task"), str):
            task_ref = resp["task"]
            if "/tasks/" in task_ref:
                return await self.client.wait_for_task(task_ref)
        return resp if isinstance(resp, dict) else {"result": resp}

    async def create_package_content(
        self,
        *,
        artifact_href: str,
        relative_path: str,
    ) -> str:
        resp = await self.client.post(
            "/pulp/api/v3/content/python/packages/",
            data={"artifact": artifact_href, "relative_path": relative_path},
        )
        task = await self.client.wait_for_task(resp)
        created = task.get("created_resources") or []
        if created:
            return str(created[0])
        existing = await self.client.get(
            "/pulp/api/v3/content/python/packages/",
            params={"filename": relative_path, "limit": 1},
        )
        results = existing.get("results", [])
        if results:
            return str(results[0]["pulp_href"])
        raise PulpAPIError(f"创建 Python 包内容单元失败: {relative_path}", detail=task)

    async def add_packages(self, repo_href: str, content_hrefs: list[str]) -> dict[str, Any]:
        resp = await self.client.post(
            f"{repo_href}modify/",
            json={"add_content_units": content_hrefs},
        )
        return await self.client.wait_for_task(resp)

    async def remove_packages(self, repo_name: str, content_hrefs: list[str]) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        resp = await self.client.post(
            f"{repo['pulp_href']}modify/",
            json={"remove_content_units": content_hrefs},
        )
        return await self.client.wait_for_task(resp)
