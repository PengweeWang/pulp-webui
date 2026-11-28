"""Pulp Container (pulp_container) REST API adapter."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

from app.pulp.client import PulpAPIError, PulpClient, get_pulp_client


class ContainerAdapter:
    def __init__(self, client: PulpClient | None = None) -> None:
        self.client = client or get_pulp_client()

    async def list_repositories(self) -> list[dict[str, Any]]:
        push_repos = await self.client.paginate("/pulp/api/v3/repositories/container/container-push/")
        std_repos = await self.client.paginate("/pulp/api/v3/repositories/container/container/")
        dists = await self.client.paginate("/pulp/api/v3/distributions/container/container/")

        dist_by_repo: dict[str, list[dict[str, Any]]] = {}
        for d in dists:
            repo_href = d.get("repository")
            if repo_href:
                dist_by_repo.setdefault(repo_href, []).append(d)

        public_url = await self.client.resolved_public_url()
        public_host = urlparse(public_url).netloc

        combined: list[dict[str, Any]] = []
        for repo_type, items in (("push", push_repos), ("container", std_repos)):
            for r in items:
                href = r["pulp_href"]
                repo_dists = dist_by_repo.get(href, [])
                # Skip orphaned push repos with no active distribution unless needed
                base_path = repo_dists[0]["base_path"] if repo_dists else r.get("name")
                private = bool(repo_dists[0].get("private")) if repo_dists else False
                dist_href = repo_dists[0]["pulp_href"] if repo_dists else None
                combined.append(
                    {
                        **r,
                        "repo_type": repo_type,
                        "distributions": repo_dists,
                        "distribution_href": dist_href,
                        "base_path": base_path,
                        "private": private,
                        "registry_host": public_host,
                        "pull_ref": f"{public_host}/{base_path}" if base_path else None,
                    }
                )
        combined.sort(key=lambda x: str(x.get("name", "")))
        return combined

    async def get_repository_by_name(self, name: str) -> dict[str, Any]:
        repos = await self.list_repositories()
        match = next((r for r in repos if r["name"] == name or r.get("base_path") == name), None)
        if not match:
            raise PulpAPIError(f"未找到容器镜像仓库: {name}", status_code=404)
        return match

    async def list_tags_and_manifests(self, repo_name: str) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        latest_ver = repo.get("latest_version_href")
        if not latest_ver:
            return {"repository": repo, "tags": [], "manifests": []}

        tags = await self.client.paginate(
            "/pulp/api/v3/content/container/tags/",
            params={"repository_version": latest_ver},
        )
        manifests = await self.client.paginate(
            "/pulp/api/v3/content/container/manifests/",
            params={"repository_version": latest_ver},
        )
        manifest_by_href = {m["pulp_href"]: m for m in manifests}

        enriched_tags = []
        for t in tags:
            m = manifest_by_href.get(t.get("tagged_manifest", ""), {})
            enriched_tags.append(
                {
                    **t,
                    "digest": m.get("digest", ""),
                    "media_type": m.get("media_type", ""),
                    "schema_version": m.get("schema_version"),
                    "architecture": m.get("architecture", ""),
                    "os": m.get("os", ""),
                    "is_manifest_list": bool(m.get("listed_manifests")),
                }
            )
        return {"repository": repo, "tags": enriched_tags, "manifests": manifests}

    async def set_privacy(self, repo_name: str, private: bool) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        dists = repo.get("distributions") or []
        if not dists:
            raise PulpAPIError(f"仓库 {repo_name} 没有关联的 Distribution", status_code=404)
        results = []
        for d in dists:
            task = await self.client.patch(d["pulp_href"], json={"private": private})
            res = await self.client.maybe_wait_task(task)
            results.append(res)
        return {"private": private, "updated": len(results)}

    async def untag(self, repo_name: str, tag: str) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        resp = await self.client.post(f"{repo['pulp_href']}untag/", json={"tag": tag})
        return await self.client.wait_for_task(resp)

    async def remove_image(self, repo_name: str, digest: str) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        if repo["repo_type"] != "push":
            raise PulpAPIError("仅 push 类型镜像仓库支持 remove_image 操作", status_code=400)
        resp = await self.client.post(
            f"{repo['pulp_href']}remove_image/",
            json={"digest": digest},
        )
        return await self.client.wait_for_task(resp)

    async def delete_repository(self, repo_name: str) -> dict[str, Any]:
        repo = await self.get_repository_by_name(repo_name)
        for d in repo.get("distributions") or []:
            task = await self.client.delete(d["pulp_href"])
            await self.client.maybe_wait_task(task)
        if repo["repo_type"] == "container":
            task = await self.client.delete(repo["pulp_href"])
            await self.client.maybe_wait_task(task)
        return {"deleted": repo_name, "repo_type": repo["repo_type"]}
