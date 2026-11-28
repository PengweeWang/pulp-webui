"""PyPI (.whl / .tar.gz / .zip) package inspector and air-gap filename repairer."""

from __future__ import annotations

from email.parser import Parser
import io
from pathlib import Path
import re
import tarfile
import zipfile

from packaging.utils import (
    InvalidSdistFilename,
    InvalidWheelFilename,
    canonicalize_name,
    parse_sdist_filename,
    parse_wheel_filename,
)
from packaging.version import InvalidVersion, Version

from app.pulp.client import compute_sha256


def _normalize_wheel_dist_name(name: str) -> str:
    return re.sub(r"[-_.]+", "_", name.strip()).lower()


def _normalize_sdist_name(name: str) -> str:
    return re.sub(r"[-_.]+", "_", canonicalize_name(name))


def _parse_kv_metadata(text: str) -> dict[str, str]:
    msg = Parser().parsestr(text)
    return {
        "name": (msg.get("Name") or "").strip(),
        "version": (msg.get("Version") or "").strip(),
        "summary": (msg.get("Summary") or "").strip(),
        "requires_python": (msg.get("Requires-Python") or "").strip(),
    }


def _build_wheel_filename(name: str, version: str, wheel_text: str) -> str:
    dist_norm = _normalize_wheel_dist_name(name)
    try:
        ver_norm = str(Version(version))
    except InvalidVersion:
        ver_norm = version.strip()

    py_tags: list[str] = []
    abi_tags: list[str] = []
    plat_tags: list[str] = []
    build_tag = ""

    for line in wheel_text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        key = k.strip().lower()
        val = v.strip()
        if key == "tag":
            parts = val.split("-")
            if len(parts) == 3:
                py, abi, plat = parts
                if py not in py_tags:
                    py_tags.append(py)
                if abi not in abi_tags:
                    abi_tags.append(abi)
                if plat not in plat_tags:
                    plat_tags.append(plat)
        elif key == "build" and val:
            build_tag = val

    if not py_tags:
        py_tags, abi_tags, plat_tags = ["py3"], ["none"], ["any"]

    tag_str = f"{'.'.join(py_tags)}-{'.'.join(abi_tags)}-{'.'.join(plat_tags)}"
    if build_tag:
        return f"{dist_norm}-{ver_norm}-{build_tag}-{tag_str}.whl"
    return f"{dist_norm}-{ver_norm}-{tag_str}.whl"


def inspect_pypi_package(file_path: Path, display_name: str | None = None) -> dict[str, object]:
    """Inspect a Python package (.whl or sdist) and detect/restore canonical filename."""
    actual_name = display_name or file_path.name
    sha256 = compute_sha256(file_path)
    size = file_path.stat().st_size

    meta: dict[str, str] = {}
    wheel_text = ""
    pkg_type = "unknown"

    # Try ZIP first (covers .whl and .zip sdist, even if renamed by air-gap gate)
    if zipfile.is_zipfile(file_path):
        with zipfile.ZipFile(file_path, "r") as zf:
            names = zf.namelist()
            dist_meta = [n for n in names if n.endswith(".dist-info/METADATA") and n.count("/") == 1]
            dist_wheel = [n for n in names if n.endswith(".dist-info/WHEEL") and n.count("/") == 1]
            if dist_meta:
                pkg_type = "bdist_wheel"
                meta = _parse_kv_metadata(zf.read(dist_meta[0]).decode("utf-8", errors="replace"))
                if dist_wheel:
                    wheel_text = zf.read(dist_wheel[0]).decode("utf-8", errors="replace")
            else:
                pkg_info = [n for n in names if n.endswith("/PKG-INFO") and n.count("/") == 1]
                if pkg_info:
                    pkg_type = "sdist"
                    meta = _parse_kv_metadata(
                        zf.read(pkg_info[0]).decode("utf-8", errors="replace")
                    )

    # Try tar archive (.tar.gz / .tgz / renamed tarball)
    if pkg_type == "unknown":
        try:
            with tarfile.open(file_path, "r:*") as tf:
                for member in tf.getmembers():
                    if member.isfile() and member.name.endswith("/PKG-INFO") and member.name.count("/") == 1:
                        fobj = tf.extractfile(member)
                        if fobj:
                            pkg_type = "sdist"
                            meta = _parse_kv_metadata(
                                io.TextIOWrapper(fobj, encoding="utf-8", errors="replace").read()
                            )
                            break
        except tarfile.TarError:
            pass

    pkg_ext_valid = actual_name.lower().endswith(
        (".whl", ".tar.gz", ".tgz", ".zip", ".egg", ".exe", ".tar.bz2")
    )

    if pkg_type == "unknown" or not meta.get("name") or not meta.get("version"):
        return {
            "actual_filename": actual_name,
            "canonical_filename": actual_name,
            "needs_rename": False,
            "valid": False,
            "can_upload_legacy": pkg_ext_valid,
            "error": "未能从包内解析出完整的 METADATA/PKG-INFO" + ("（可使用 Twine Legacy 保留原名直传）" if pkg_ext_valid else "，且非支持的 Python 包后缀"),
            "packagetype": "unknown",
            "name": "",
            "version": "",
            "summary": "",
            "requires_python": "",
            "sha256": sha256,
            "size": size,
        }

    pkg_name = meta["name"]
    pkg_version = meta["version"]
    canonical_filename = actual_name
    needs_rename = False

    if pkg_type == "bdist_wheel":
        expected = _build_wheel_filename(pkg_name, pkg_version, wheel_text)
        valid_existing = False
        try:
            parsed_name, parsed_ver, _, _ = parse_wheel_filename(actual_name)
            if canonicalize_name(parsed_name) == canonicalize_name(pkg_name) and parsed_ver == Version(
                pkg_version
            ):
                valid_existing = True
        except (InvalidWheelFilename, InvalidVersion):
            valid_existing = False

        if not valid_existing:
            canonical_filename = expected
            needs_rename = True
    else:
        ext = ".zip" if zipfile.is_zipfile(file_path) else ".tar.gz"
        expected = f"{_normalize_sdist_name(pkg_name)}-{pkg_version}{ext}"
        try:
            expected = f"{_normalize_sdist_name(pkg_name)}-{Version(pkg_version)}{ext}"
        except InvalidVersion:
            pass

        valid_existing = False
        try:
            parsed_name, parsed_ver = parse_sdist_filename(actual_name)
            if canonicalize_name(parsed_name) == canonicalize_name(pkg_name) and parsed_ver == Version(
                pkg_version
            ):
                valid_existing = True
        except (InvalidSdistFilename, InvalidVersion):
            valid_existing = False

        if not valid_existing:
            canonical_filename = expected
            needs_rename = True

    return {
        "actual_filename": actual_name,
        "canonical_filename": canonical_filename,
        "needs_rename": needs_rename,
        "valid": True,
        "can_upload_legacy": True,
        "error": None,
        "packagetype": pkg_type,
        "name": pkg_name,
        "version": pkg_version,
        "summary": meta.get("summary", ""),
        "requires_python": meta.get("requires_python", ""),
        "sha256": sha256,
        "size": size,
    }
