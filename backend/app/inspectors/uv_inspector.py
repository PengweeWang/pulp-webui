"""Inspector and download-metadata matrix builder for uv Python standalone builds."""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any
from urllib.parse import unquote

from app.config import get_settings
from app.pulp.client import compute_sha256

# Matches e.g. cpython-3.12.15+20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz
_UV_FILENAME_RE = re.compile(
    r"^(?P<impl>[a-zA-Z]+)-(?P<version>\d+\.\d+\.\d+[a-zA-Z0-9.]*)\+(?P<tag>\d+)-(?P<triple>[a-zA-Z0-9_]+-[a-zA-Z0-9_-]+?)-(?P<variant>install_only(?:_stripped)?|full)\.(?P<ext>tar\.gz|tar\.zst)$"
)


def inspect_uv_tarball(file_path: Path, display_name: str | None = None) -> dict[str, Any]:
    """Parse uv python-build-standalone archive filename and suggest <tag>/<filename> path."""
    raw_name = display_name or file_path.name
    canonical_name = unquote(Path(raw_name).name)
    sha256 = compute_sha256(file_path)
    size = file_path.stat().st_size

    match = _UV_FILENAME_RE.match(canonical_name)
    if match:
        info = match.groupdict()
        rel_path = f"{info['tag']}/{canonical_name}"
        return {
            "filename": canonical_name,
            "valid": True,
            "error": None,
            "impl": info["impl"],
            "python_version": info["version"],
            "build_tag": info["tag"],
            "triple": info["triple"],
            "variant": info["variant"],
            "suggested_relative_path": rel_path,
            "sha256": sha256,
            "size": size,
        }

    # Fallback: check if filename still contains "+<digits>-"
    tag_match = re.search(r"\+(\d{8})-", canonical_name)
    if tag_match:
        tag = tag_match.group(1)
        return {
            "filename": canonical_name,
            "valid": True,
            "error": None,
            "impl": "cpython",
            "python_version": "",
            "build_tag": tag,
            "triple": "",
            "variant": "",
            "suggested_relative_path": f"{tag}/{canonical_name}",
            "sha256": sha256,
            "size": size,
        }

    return {
        "filename": canonical_name,
        "valid": False,
        "error": "文件名未匹配 python-build-standalone 格式 (缺少 +<tag>-，需手动指定 relative_path)",
        "impl": "",
        "python_version": "",
        "build_tag": "",
        "triple": "",
        "variant": "",
        "suggested_relative_path": canonical_name,
        "sha256": sha256,
        "size": size,
    }


def _manifest_store_path() -> Path:
    return get_settings().uv_manifest_dir / "manifest.json"


def parse_uv_metadata_payload(filename: str, content: bytes) -> dict[str, Any]:
    """Parse either uv download-metadata.json or a sha256/relative_path manifest.txt."""
    entries: list[dict[str, str]] = []
    text = content.decode("utf-8", errors="replace").strip()

    if filename.endswith(".json") or text.startswith("{") or text.startswith("["):
        data = json.loads(text)
        values = data.values() if isinstance(data, dict) else data
        for item in values:
            if not isinstance(item, dict):
                continue
            url = str(item.get("url", ""))
            if not url:
                continue
            parts = url.rstrip("/").split("/")
            if len(parts) >= 2:
                rel = f"{unquote(parts[-2])}/{unquote(parts[-1])}"
            else:
                rel = unquote(parts[-1])
            major = item.get("major")
            minor = item.get("minor")
            patch = item.get("patch")
            ver = f"{major}.{minor}.{patch}" if major is not None and minor is not None else ""
            arch = str(item.get("arch", ""))
            os_name = str(item.get("os", ""))
            libc = str(item.get("libc", ""))
            triple = "-".join(p for p in (arch, "unknown" if os_name == "linux" else "", os_name, libc) if p)
            entries.append(
                {
                    "key": str(item.get("name", rel)),
                    "python_version": ver,
                    "minor_version": f"{major}.{minor}" if major is not None and minor is not None else "",
                    "triple": triple or str(item.get("arch", "")),
                    "relative_path": rel,
                    "sha256": str(item.get("sha256") or ""),
                    "url": url,
                }
            )
    else:
        for line in text.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split()
            if len(parts) >= 2 and re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]):
                sha, rel = parts[0].lower(), unquote(parts[1].lstrip("./"))
            else:
                sha, rel = "", unquote(parts[0].lstrip("./"))
            m = _UV_FILENAME_RE.match(Path(rel).name)
            ver = m.group("version") if m else ""
            minor = ".".join(ver.split(".")[:2]) if ver else ""
            triple = m.group("triple") if m else ""
            entries.append(
                {
                    "key": Path(rel).name,
                    "python_version": ver,
                    "minor_version": minor,
                    "triple": triple,
                    "relative_path": rel,
                    "sha256": sha,
                    "url": "",
                }
            )

    payload = {"source_filename": filename, "entries": entries}
    _manifest_store_path().write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return payload


def load_saved_uv_manifest() -> dict[str, Any] | None:
    path = _manifest_store_path()
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def build_uv_coverage_matrix(
    pulp_files: list[dict[str, Any]], manifest: dict[str, Any] | None
) -> dict[str, Any]:
    """Compare Pulp stored uv files against uploaded manifest (or built from existing files)."""
    by_rel = {f["relative_path"]: f for f in pulp_files}
    by_sha = {f["sha256"]: f for f in pulp_files if f.get("sha256")}

    # If a manifest is configured, evaluate coverage against it
    if manifest and manifest.get("entries"):
        rows: list[dict[str, Any]] = []
        for entry in manifest["entries"]:
            rel = entry["relative_path"]
            expected_sha = entry.get("sha256", "")
            matched = by_rel.get(rel) or (by_sha.get(expected_sha) if expected_sha else None)
            if matched:
                sha_ok = not expected_sha or matched.get("sha256") == expected_sha
                state = "present" if sha_ok else "checksum_mismatch"
            else:
                state = "missing"
            rows.append({**entry, "state": state, "pulp_file": matched})
        return {
            "has_manifest": True,
            "source_filename": manifest.get("source_filename", ""),
            "items": rows,
        }

    # Otherwise summarize parsed Pulp files directly
    rows = []
    for f in pulp_files:
        rel = f["relative_path"]
        m = _UV_FILENAME_RE.match(Path(rel).name)
        ver = m.group("version") if m else ""
        minor = ".".join(ver.split(".")[:2]) if ver else ""
        triple = m.group("triple") if m else ""
        rows.append(
            {
                "key": Path(rel).name,
                "python_version": ver,
                "minor_version": minor,
                "triple": triple,
                "relative_path": rel,
                "sha256": f.get("sha256", ""),
                "url": "",
                "state": "present",
                "pulp_file": f,
            }
        )
    return {"has_manifest": False, "source_filename": "", "items": rows}
