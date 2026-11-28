"""Inspect Docker / OCI archive tarballs (docker save / skopeo oci-archive)."""

from __future__ import annotations

import json
from pathlib import Path
import tarfile
from typing import Any


def _suggest_target_repo_tag(source_ref: str, fallback_stem: str) -> str:
    ref = source_ref.strip()
    if not ref or ref == "<none>:<none>":
        return f"library/{fallback_stem}:latest"
    # Strip existing registry host prefix if present (e.g. docker.io/library/nginx:1.27 or ghcr.io/org/app:v1)
    if "/" in ref:
        first, rest = ref.split("/", 1)
        if "." in first or ":" in first or first == "localhost":
            ref = rest
    if "/" not in ref:
        ref = f"library/{ref}"
    return ref


def inspect_docker_archive(file_path: Path, display_name: str | None = None) -> dict[str, Any]:
    """Parse manifest.json / oci-layout from a docker save .tar or .tar.gz archive."""
    filename = display_name or file_path.name
    size = file_path.stat().st_size
    fallback_stem = Path(filename).stem
    if fallback_stem.endswith(".tar"):
        fallback_stem = fallback_stem[:-4]

    try:
        with tarfile.open(file_path, "r:*") as tf:
            names = {m.name.lstrip("./"): m for m in tf.getmembers() if m.isfile()}

            if "manifest.json" in names:
                fobj = tf.extractfile(names["manifest.json"])
                manifest = json.load(fobj) if fobj else []
                images: list[dict[str, Any]] = []
                for idx, entry in enumerate(manifest):
                    repo_tags = entry.get("RepoTags") or []
                    layers = entry.get("Layers") or []
                    config = str(entry.get("Config", ""))
                    if not repo_tags:
                        source_ref = "<none>:<none>"
                        images.append(
                            {
                                "index": idx,
                                "source_ref": source_ref,
                                "suggested_target": _suggest_target_repo_tag(
                                    source_ref, fallback_stem
                                ),
                                "config": config,
                                "layers_count": len(layers),
                                "archive_format": "docker-archive",
                            }
                        )
                    else:
                        for tag in repo_tags:
                            images.append(
                                {
                                    "index": idx,
                                    "source_ref": tag,
                                    "suggested_target": _suggest_target_repo_tag(
                                        tag, fallback_stem
                                    ),
                                    "config": config,
                                    "layers_count": len(layers),
                                    "archive_format": "docker-archive",
                                }
                            )
                if not images:
                    raise ValueError("manifest.json 中未包含镜像条目")
                return {
                    "filename": filename,
                    "size": size,
                    "valid": True,
                    "archive_format": "docker-archive",
                    "error": None,
                    "images": images,
                }

            if "index.json" in names and "oci-layout" in names:
                fobj = tf.extractfile(names["index.json"])
                index_json = json.load(fobj) if fobj else {}
                manifests = index_json.get("manifests") or []
                images = []
                for idx, m in enumerate(manifests):
                    ann = m.get("annotations") or {}
                    ref = ann.get("org.opencontainers.image.ref.name") or "<none>:<none>"
                    images.append(
                        {
                            "index": idx,
                            "source_ref": ref,
                            "suggested_target": _suggest_target_repo_tag(ref, fallback_stem),
                            "config": str(m.get("digest", "")),
                            "layers_count": 0,
                            "archive_format": "oci-archive",
                        }
                    )
                if not images:
                    raise ValueError("OCI index.json 中未包含 manifest 条目")
                return {
                    "filename": filename,
                    "size": size,
                    "valid": True,
                    "archive_format": "oci-archive",
                    "error": None,
                    "images": images,
                }

            raise ValueError("未找到 docker save manifest.json 或 oci-layout/index.json")
    except Exception as exc:
        return {
            "filename": filename,
            "size": size,
            "valid": False,
            "archive_format": "unknown",
            "error": str(exc),
            "images": [],
        }
