"""Pulp APT (pulp_deb) REST API adapter."""

from __future__ import annotations

from typing import Any

from app.pulp.client import PulpAPIError, PulpClient, get_pulp_client


class DebAdapter:
    def __init__(self, client: PulpClient | None = None) -> None:
        self.client = client or get_pulp_client()

    async def list_repositories(self) -> list[dict[str, Any]]:
        repos = await self.client.paginate("/pulp/api/v3/repositories/deb/apt/")
        dists = await self.client.paginate("/pulp/api/v3/distributions/deb/apt/")
        pubs = await self.client.paginate("/pulp/api/v3/publications/deb/apt/")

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
            href = r["pulp_href"]
            repo_dists = dist_by_repo.get(href, [])
            latest_pub = pub_by_repo.get(href)
            base_path = repo_dists[0]["base_path"] if repo_dists else None
            enriched.append(
                {
                    **r,
                    "distributions": repo_dists,
                    "base_path": base_path,
                    "content_url": (
                        f"{public_url}/pulp/content/{base_path}/" if base_path else None
                    ),
                    "latest_publication": latest_pub,
                }
            )
        return enriched

    async def get_repository_by_name(self, name: str) -> dict[str, Any]:
        resp = await self.client.get(
            "/pulp/api/v3/repositories/deb/apt/", params={"name": name, "limit": 1}
        )
        results = resp.get("results", [])
        if not results:
            raise PulpAPIError(f"未找到 APT 仓库: {name}", status_code=404)
        return results[0]

    async def init_repository(
        self,
        *,
        name: str,
        base_path: str | None = None,
        description: str = "",
        labels: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        repo_body: dict[str, Any] = {"name": name}
        if description:
            repo_body["description"] = description
        if labels:
            repo_body["pulp_labels"] = labels

        repo = await self.client.post("/pulp/api/v3/repositories/deb/apt/", json=repo_body)
        bp = (base_path or name).strip("/")
        dist_task = await self.client.post(
            "/pulp/api/v3/distributions/deb/apt/",
            json={"name": name, "base_path": bp, "repository": repo["pulp_href"]},
        )
        await self.client.maybe_wait_task(dist_task)
        return repo

    async def delete_repository(self, name: str) -> None:
        repo = await self.get_repository_by_name(name)
        dists = await self.client.paginate(
            "/pulp/api/v3/distributions/deb/apt/", params={"repository": repo["pulp_href"]}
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
        package: str = "",
        architecture: str = "",
        limit: int = 200,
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
        if package:
            params["package__icontains"] = package
        if architecture:
            params["architecture"] = architecture
        return await self.client.get("/pulp/api/v3/content/deb/packages/", params=params)

    async def list_versions(self, repo_name: str) -> list[dict[str, Any]]:
        repo = await self.get_repository_by_name(repo_name)
        return await self.client.paginate(f"{repo['pulp_href']}versions/")

    async def delete_version(self, repo_name: str, version_num: int, republish: bool = True) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        version_href = f"{repo['pulp_href']}versions/{version_num}/"
        task = await self.client.delete(version_href)
        await self.client.maybe_wait_task(task)
        pub_result = None
        if republish:
            pub_result = await self.publish(repo_name)
        return {"deleted_version": version_num, "publication": pub_result}

    async def upload_package(
        self,
        *,
        repo_href: str,
        artifact_href: str,
        distribution: str,
        component: str,
    ) -> dict[str, Any]:
        resp = await self.client.post(
            "/pulp/api/v3/content/deb/packages/",
            data={
                "artifact": artifact_href,
                "repository": repo_href,
                "distribution": distribution,
                "component": component,
            },
        )
        return await self.client.wait_for_task(resp)

    async def remove_packages(self, repo_name: str, content_hrefs: list[str]) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        resp = await self.client.post(
            f"{repo['pulp_href']}modify/",
            json={"remove_content_units": content_hrefs},
        )
        return await self.client.wait_for_task(resp)

    async def publish(self, repo_name: str) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        resp = await self.client.post(
            "/pulp/api/v3/publications/deb/apt/",
            json={"repository": repo["pulp_href"]},
        )
        return await self.client.wait_for_task(resp)
