"""Pulp File (pulp_file) REST API adapter shared by uv Python and Conda managers."""

from __future__ import annotations

from typing import Any

from app.pulp.client import PulpAPIError, PulpClient, get_pulp_client


def classify_file_repo_ecosystem(repo: dict[str, Any]) -> str:
    """Classify a pulp_file repository into uv-python, conda, or generic file."""
    labels = repo.get("pulp_labels") or {}
    eco = labels.get("ecosystem")
    if eco in ("uv-python", "conda", "file"):
        return str(eco)
    lname = str(repo.get("name", "")).lower()
    if "conda" in lname:
        return "conda"
    if "uv" in lname or "python" in lname:
        return "uv-python"
    return "file"


class FileAdapter:
    def __init__(self, client: PulpClient | None = None) -> None:
        self.client = client or get_pulp_client()

    async def list_repositories(self, ecosystem: str | None = None) -> list[dict[str, Any]]:
        repos = await self.client.paginate("/pulp/api/v3/repositories/file/file/")
        dists = await self.client.paginate("/pulp/api/v3/distributions/file/file/")
        pubs = await self.client.paginate("/pulp/api/v3/publications/file/file/")

        dist_by_repo: dict[str, list[dict[str, Any]]] = {}
        for d in dists:
            repo_href = d.get("repository")
            if repo_href:
                dist_by_repo.setdefault(repo_href, []).append(d)

        pub_by_repo: dict[str, dict[str, Any]] = {}
        for p in pubs:
            repo_href = p.get("repository")
            if repo_href and repo_href not in pub_by_repo:
                pub_by_repo[repo_href] = p

        public_url = await self.client.resolved_public_url()
        enriched: list[dict[str, Any]] = []
        for r in repos:
            eco = classify_file_repo_ecosystem(r)
            if ecosystem == "uv-python" and eco == "conda":
                continue
            if ecosystem == "conda" and eco == "uv-python":
                continue
            if ecosystem and ecosystem not in ("uv-python", "conda") and eco != ecosystem:
                continue

            href = r["pulp_href"]
            repo_dists = dist_by_repo.get(href, [])
            base_path = repo_dists[0]["base_path"] if repo_dists else None
            enriched.append(
                {
                    **r,
                    "ecosystem": eco,
                    "distributions": repo_dists,
                    "base_path": base_path,
                    "content_url": (
                        f"{public_url}/pulp/content/{base_path}/" if base_path else None
                    ),
                    "latest_publication": pub_by_repo.get(href),
                }
            )
        return enriched

    async def get_repository_by_name(self, name: str) -> dict[str, Any]:
        resp = await self.client.get(
            "/pulp/api/v3/repositories/file/file/", params={"name": name, "limit": 1}
        )
        results = resp.get("results", [])
        if not results:
            raise PulpAPIError(f"未找到 File 仓库: {name}", status_code=404)
        return results[0]

    async def init_repository(
        self,
        *,
        name: str,
        base_path: str | None = None,
        description: str = "",
        labels: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"name": name}
        if description:
            body["description"] = description
        if labels:
            body["pulp_labels"] = labels
        repo = await self.client.post("/pulp/api/v3/repositories/file/file/", json=body)
        bp = (base_path or name).strip("/")
        dist_task = await self.client.post(
            "/pulp/api/v3/distributions/file/file/",
            json={"name": name, "base_path": bp, "repository": repo["pulp_href"]},
        )
        await self.client.maybe_wait_task(dist_task)
        return repo

    async def delete_repository(self, name: str) -> None:
        repo = await self.get_repository_by_name(name)
        dists = await self.client.paginate(
            "/pulp/api/v3/distributions/file/file/", params={"repository": repo["pulp_href"]}
        )
        for d in dists:
            task = await self.client.delete(d["pulp_href"])
            await self.client.maybe_wait_task(task)
        task = await self.client.delete(repo["pulp_href"])
        await self.client.maybe_wait_task(task)

    async def list_files(self, repo_name: str) -> list[dict[str, Any]]:
        repo = await self.get_repository_by_name(repo_name)
        latest_ver = repo.get("latest_version_href")
        if not latest_ver:
            return []
        return await self.client.paginate(
            "/pulp/api/v3/content/file/files/",
            params={"repository_version": latest_ver},
        )

    async def create_file_content(
        self, *, artifact_href: str, relative_path: str
    ) -> str:
        resp = await self.client.post(
            "/pulp/api/v3/content/file/files/",
            data={"artifact": artifact_href, "relative_path": relative_path},
        )
        task = await self.client.wait_for_task(resp)
        created = task.get("created_resources") or []
        if created:
            return str(created[0])
        existing = await self.client.get(
            "/pulp/api/v3/content/file/files/",
            params={"relative_path": relative_path, "limit": 1},
        )
        results = existing.get("results", [])
        if results:
            return str(results[0]["pulp_href"])
        raise PulpAPIError(f"创建 File 内容单元失败: {relative_path}", detail=task)

    async def modify_and_publish(
        self,
        repo_name: str,
        *,
        add_content_units: list[str] | None = None,
        remove_content_units: list[str] | None = None,
    ) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        modify_task = None
        if add_content_units or remove_content_units:
            payload: dict[str, Any] = {}
            if add_content_units:
                payload["add_content_units"] = add_content_units
            if remove_content_units:
                payload["remove_content_units"] = remove_content_units
            resp = await self.client.post(f"{repo['pulp_href']}modify/", json=payload)
            modify_task = await self.client.wait_for_task(resp)

        pub_resp = await self.client.post(
            "/pulp/api/v3/publications/file/file/",
            json={"repository": repo["pulp_href"]},
        )
        pub_task = await self.client.wait_for_task(pub_resp)
        return {"modify_task": modify_task, "publication_task": pub_task}
