"""Staging directory browsing, browser batch uploads, chunked uploads, and ZIP extraction."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
import shutil
import stat
import time
import uuid
import zipfile

from fastapi import HTTPException, UploadFile
from pydantic import BaseModel

from app.config import get_settings


class SourceRef(BaseModel):
    """Reference to a file either in the server /import dir or in temp browser uploads."""

    source: str = "upload"  # "upload" | "import"
    path: str
    relative_path: str | None = None


@dataclass
class ResolvedFile:
    disk_path: Path
    display_name: str
    source: str
    rel_path: str
    size: int


_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._+\-@%]+")
_MAX_ZIP_MEMBERS = 20_000
_MAX_ZIP_EXTRACT_BYTES = 64 * 1024 * 1024 * 1024  # 64 GiB

ECOSYSTEM_EXTENSIONS: dict[str, tuple[str, ...]] = {
    "deb": (".deb",),
    "pypi": (".whl", ".tar.gz", ".tgz", ".zip", ".egg", ".tar.bz2", ".exe"),
    "uv": (".tar.gz", ".tar.zst"),
    "conda": (".conda", ".tar.bz2"),
}

_PYPI_BUNDLE_INNER_EXTENSIONS: tuple[str, ...] = (
    ".whl",
    ".tar.gz",
    ".tgz",
    ".tar.bz2",
    ".egg",
    ".exe",
    ".bin",
)


def parse_allowed_extensions(
    *,
    ecosystem: str | None = None,
    allowed_extensions: tuple[str, ...] | str | None = None,
) -> tuple[str, ...] | None:
    if isinstance(allowed_extensions, tuple) and allowed_extensions:
        return tuple(ext.lower() for ext in allowed_extensions if ext)
    if isinstance(allowed_extensions, str) and allowed_extensions.strip():
        parts = tuple(ext.strip().lower() for ext in allowed_extensions.split(",") if ext.strip())
        if parts:
            return parts
    if ecosystem and ecosystem.strip():
        return ECOSYSTEM_EXTENSIONS.get(ecosystem.strip().lower())
    return None


def sanitize_filename(name: str) -> str:
    base = Path(name).name
    if not base or base in (".", ".."):
        raise HTTPException(status_code=400, detail=f"非法文件名: {name}")
    return _SAFE_NAME_RE.sub("_", base)


def resolve_under(root: Path, rel_path: str) -> Path:
    root_resolved = root.resolve()
    clean_rel = rel_path.replace("\\", "/").lstrip("/")
    target = (root_resolved / clean_rel).resolve()
    if target != root_resolved and not target.is_relative_to(root_resolved):
        raise HTTPException(status_code=400, detail="非法路径越界访问")
    return target


def _has_hidden_or_junk_segment(raw_parts: tuple[str, ...]) -> bool:
    for part in raw_parts:
        if not part or part in (".", "..", "/"):
            continue
        if part == "__MACOSX" or part.startswith("."):
            return True
    return False


def _sanitize_rel_parts(raw_path: str) -> list[str]:
    normalized = raw_path.replace("\\", "/")
    parts = Path(normalized).parts
    if _has_hidden_or_junk_segment(parts):
        return []
    return [sanitize_filename(p) for p in parts if p not in ("", ".", "..", "/")]


def _purge_stale_temp_uploads(ttl_seconds: int = 6 * 3600) -> None:
    try:
        root = get_settings().temp_upload_dir.resolve()
        if not root.exists():
            return
        cutoff = time.time() - ttl_seconds
        for child in root.iterdir():
            try:
                if child.is_dir() and child.stat().st_mtime < cutoff:
                    shutil.rmtree(child, ignore_errors=True)
            except OSError:
                pass
    except Exception:
        pass


def _should_extract_zip(zip_path: Path, ecosystem: str | None) -> bool:
    if ecosystem != "pypi":
        return True
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            has_pkg_info = False
            for member in zf.infolist():
                if member.is_dir():
                    continue
                norm = member.filename.replace("\\", "/").lstrip("./")
                if _has_hidden_or_junk_segment(Path(norm).parts):
                    continue
                lower = norm.lower()
                if lower.endswith(_PYPI_BUNDLE_INNER_EXTENSIONS) or lower.endswith(".zip"):
                    return True
                if norm.endswith("/PKG-INFO") and norm.count("/") == 1:
                    has_pkg_info = True
            return not has_pkg_info
    except zipfile.BadZipFile:
        return True


def _extract_zip_to_resolved(
    zip_path: Path,
    extract_dir: Path,
    *,
    temp_root: Path,
    allowed_extensions: tuple[str, ...] | None = None,
    ecosystem: str | None = None,
    depth: int = 0,
) -> tuple[list[ResolvedFile], int]:
    """Safely extract packages inside a .zip archive into extract_dir."""
    extract_dir.mkdir(parents=True, exist_ok=True)
    extracted: list[ResolvedFile] = []
    ignored_count = 0
    total_extracted_bytes = 0

    inner_allowed = (
        _PYPI_BUNDLE_INNER_EXTENSIONS if ecosystem == "pypi" else allowed_extensions
    )

    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            infos = zf.infolist()
            if len(infos) > _MAX_ZIP_MEMBERS:
                raise HTTPException(
                    status_code=400,
                    detail=f"{zip_path.name} 包含过多文件条目（超过 {_MAX_ZIP_MEMBERS} 个），请拆分后上传",
                )

            for idx, member in enumerate(infos):
                if member.is_dir():
                    continue
                if stat.S_ISLNK(member.external_attr >> 16):
                    ignored_count += 1
                    continue

                parts = _sanitize_rel_parts(member.filename)
                if not parts:
                    ignored_count += 1
                    continue

                out_path = resolve_under(extract_dir, "/".join(parts))
                lower_name = out_path.name.lower()

                if lower_name.endswith(".zip") and depth < 2:
                    total_extracted_bytes += member.file_size
                    if total_extracted_bytes > _MAX_ZIP_EXTRACT_BYTES:
                        raise HTTPException(status_code=400, detail=f"{zip_path.name} 解压体积超出限制")
                    nested_tmp = extract_dir / f".nested-{idx}-{out_path.name}"
                    nested_tmp.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(member) as src, nested_tmp.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
                    if _should_extract_zip(nested_tmp, ecosystem):
                        nested_dir = extract_dir / f"{out_path.stem}-{idx}-extracted"
                        sub_files, sub_ignored = _extract_zip_to_resolved(
                            nested_tmp,
                            nested_dir,
                            temp_root=temp_root,
                            allowed_extensions=allowed_extensions,
                            ecosystem=ecosystem,
                            depth=depth + 1,
                        )
                        nested_tmp.unlink(missing_ok=True)
                        extracted.extend(sub_files)
                        ignored_count += sub_ignored
                        continue
                    out_path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(nested_tmp), str(out_path))
                    rel_in_root = str(out_path.resolve().relative_to(temp_root))
                    extracted.append(
                        ResolvedFile(
                            disk_path=out_path,
                            display_name=out_path.name,
                            source="upload",
                            rel_path=rel_in_root,
                            size=out_path.stat().st_size,
                        )
                    )
                    continue

                if inner_allowed and not lower_name.endswith(inner_allowed):
                    ignored_count += 1
                    continue

                total_extracted_bytes += member.file_size
                if total_extracted_bytes > _MAX_ZIP_EXTRACT_BYTES:
                    raise HTTPException(status_code=400, detail=f"{zip_path.name} 解压体积超出限制")

                out_path.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member) as src, out_path.open("wb") as dst:
                    shutil.copyfileobj(src, dst)

                rel_in_root = str(out_path.resolve().relative_to(temp_root))
                extracted.append(
                    ResolvedFile(
                        disk_path=out_path,
                        display_name=out_path.name,
                        source="upload",
                        rel_path=rel_in_root,
                        size=out_path.stat().st_size,
                    )
                )
    except HTTPException:
        raise
    except zipfile.BadZipFile as exc:
        raise HTTPException(
            status_code=400, detail=f"{zip_path.name} 不是有效的 .zip 压缩包或文件已损坏"
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=400, detail=f"{zip_path.name} 解压失败（可能包含加密口令）: {exc}"
        ) from exc

    return extracted, ignored_count


def _to_upload_dicts(files: list[ResolvedFile]) -> list[dict[str, object]]:
    return [
        {
            "source": f.source,
            "path": f.rel_path,
            "name": f.display_name,
            "size": f.size,
        }
        for f in files
    ]


def list_import_directory(rel_path: str = "") -> dict[str, object]:
    settings = get_settings()
    root = settings.import_dir.resolve()
    root.mkdir(parents=True, exist_ok=True)
    target = resolve_under(root, rel_path) if rel_path else root
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=404, detail="中转目录不存在")

    entries: list[dict[str, object]] = []
    for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        if item.name.startswith("."):
            continue
        stat_res = item.stat()
        item_rel = str(item.resolve().relative_to(root))
        entries.append(
            {
                "name": item.name,
                "path": item_rel,
                "is_dir": item.is_dir(),
                "size": 0 if item.is_dir() else stat_res.st_size,
                "mtime": stat_res.st_mtime,
            }
        )

    current_rel = "" if target == root else str(target.relative_to(root))
    return {
        "root": str(root),
        "current_path": current_rel,
        "entries": entries,
    }


def resolve_source_files(
    sources: list[SourceRef],
    *,
    allowed_extensions: tuple[str, ...] | None = None,
    extract_zip: bool = False,
    ecosystem: str | None = None,
) -> list[ResolvedFile]:
    settings = get_settings()
    temp_root = settings.temp_upload_dir.resolve()
    # For non-zip source files, only filter when allowed_extensions is explicitly specified
    # (so e.g. PyPI air-gap renamed .bin files still pass through for inspection).
    eff_extensions = parse_allowed_extensions(allowed_extensions=allowed_extensions)
    zip_extensions = parse_allowed_extensions(
        ecosystem=ecosystem, allowed_extensions=allowed_extensions
    )
    resolved: list[ResolvedFile] = []
    seen_paths: set[Path] = set()
    extract_session_dir: Path | None = None

    for idx, ref in enumerate(sources):
        if ref.source == "import":
            base_root = settings.import_dir.resolve()
        elif ref.source == "upload":
            base_root = temp_root
        else:
            raise HTTPException(status_code=400, detail=f"未知文件来源: {ref.source}")

        target = resolve_under(base_root, ref.path)
        if not target.exists():
            raise HTTPException(status_code=404, detail=f"文件不存在: {ref.path}")

        candidates: list[Path]
        if target.is_dir():
            candidates = sorted(p for p in target.rglob("*") if p.is_file())
        else:
            candidates = [target]

        for fp in candidates:
            if fp.name.startswith(".") or _has_hidden_or_junk_segment(fp.parts):
                continue

            if extract_zip and fp.name.lower().endswith(".zip") and _should_extract_zip(fp, ecosystem):
                if extract_session_dir is None:
                    extract_session_dir = temp_root / f"zip-{uuid.uuid4().hex[:12]}"
                target_extract_dir = extract_session_dir / f"{idx}-{fp.stem}"
                extracted_files, _ = _extract_zip_to_resolved(
                    fp,
                    target_extract_dir,
                    temp_root=temp_root,
                    allowed_extensions=zip_extensions,
                    ecosystem=ecosystem,
                )
                for ef in extracted_files:
                    if ef.disk_path not in seen_paths:
                        seen_paths.add(ef.disk_path)
                        resolved.append(ef)
                continue

            if eff_extensions and not fp.name.lower().endswith(eff_extensions):
                continue
            if fp in seen_paths:
                continue
            seen_paths.add(fp)
            rel_in_root = str(fp.relative_to(base_root))
            display = ref.relative_path or (
                str(fp.relative_to(target)) if target.is_dir() else fp.name
            )
            resolved.append(
                ResolvedFile(
                    disk_path=fp,
                    display_name=display,
                    source=ref.source,
                    rel_path=rel_in_root,
                    size=fp.stat().st_size,
                )
            )
    return resolved


async def save_uploaded_batch(
    files: list[UploadFile],
    *,
    extract_zip: bool = False,
    ecosystem: str | None = None,
    allowed_extensions: tuple[str, ...] | str | None = None,
) -> dict[str, object]:
    _purge_stale_temp_uploads()
    settings = get_settings()
    temp_root = settings.temp_upload_dir.resolve()
    batch_id = uuid.uuid4().hex[:12]
    batch_dir = temp_root / f"batch-{batch_id}"
    batch_dir.mkdir(parents=True, exist_ok=True)
    # For non-zip source files, only filter when allowed_extensions is explicitly specified
    zip_extensions = parse_allowed_extensions(
        ecosystem=ecosystem, allowed_extensions=allowed_extensions
    )

    saved: list[dict[str, object]] = []
    archives_extracted = 0
    extracted_files = 0
    ignored_files = 0

    for idx, uf in enumerate(files):
        raw_name = uf.filename or f"upload-{uuid.uuid4().hex[:8]}"
        parts = _sanitize_rel_parts(raw_name)
        if not parts:
            parts = [f"upload-{uuid.uuid4().hex[:8]}"]
        dest = resolve_under(batch_dir, "/".join(parts))
        dest.parent.mkdir(parents=True, exist_ok=True)

        with dest.open("wb") as out:
            while chunk := await uf.read(1024 * 1024):
                out.write(chunk)
        await uf.close()

        if extract_zip and dest.name.lower().endswith(".zip") and _should_extract_zip(dest, ecosystem):
            extract_dir = batch_dir / f"{idx}-{dest.stem}-extracted"
            items, ignored = _extract_zip_to_resolved(
                dest,
                extract_dir,
                temp_root=temp_root,
                allowed_extensions=zip_extensions,
                ecosystem=ecosystem,
            )
            dest.unlink(missing_ok=True)
            archives_extracted += 1
            extracted_files += len(items)
            ignored_files += ignored
            saved.extend(_to_upload_dicts(items))
        else:
            saved.append(
                {
                    "source": "upload",
                    "path": str(dest.relative_to(temp_root)),
                    "name": dest.name,
                    "size": dest.stat().st_size,
                }
            )

    return {
        "files": saved,
        "zip_stats": {
            "archives_extracted": archives_extracted,
            "extracted_files": extracted_files,
            "ignored_files": ignored_files,
        },
    }


def init_chunked_upload(filename: str, size: int) -> dict[str, object]:
    _purge_stale_temp_uploads()
    settings = get_settings()
    temp_root = settings.temp_upload_dir.resolve()
    upload_id = uuid.uuid4().hex[:12]
    safe_name = sanitize_filename(filename)
    up_dir = temp_root / f"chunked-{upload_id}"
    up_dir.mkdir(parents=True, exist_ok=True)
    target = up_dir / safe_name
    target.touch()
    meta_file = up_dir / ".meta"
    meta_file.write_text(f"{safe_name}\n{size}", encoding="utf-8")
    return {
        "upload_id": upload_id,
        "filename": safe_name,
        "path": str(target.relative_to(temp_root)),
    }


def write_chunk(upload_id: str, offset: int, data: bytes) -> dict[str, object]:
    if not re.fullmatch(r"[0-9a-f]{12}", upload_id):
        raise HTTPException(status_code=400, detail="非法 upload_id")
    settings = get_settings()
    temp_root = settings.temp_upload_dir.resolve()
    up_dir = temp_root / f"chunked-{upload_id}"
    meta_file = up_dir / ".meta"
    if not meta_file.exists():
        raise HTTPException(status_code=404, detail="分片上传会话不存在")
    safe_name, expected_size_str = meta_file.read_text(encoding="utf-8").splitlines()
    target = up_dir / safe_name
    with target.open("r+b") as f:
        f.seek(offset)
        f.write(data)
    return {
        "upload_id": upload_id,
        "received_size": target.stat().st_size,
        "expected_size": int(expected_size_str),
        "path": str(target.relative_to(temp_root)),
    }


def complete_chunked_upload(
    upload_id: str,
    *,
    extract_zip: bool = False,
    ecosystem: str | None = None,
    allowed_extensions: tuple[str, ...] | str | None = None,
) -> dict[str, object]:
    if not re.fullmatch(r"[0-9a-f]{12}", upload_id):
        raise HTTPException(status_code=400, detail="非法 upload_id")
    settings = get_settings()
    temp_root = settings.temp_upload_dir.resolve()
    up_dir = temp_root / f"chunked-{upload_id}"
    meta_file = up_dir / ".meta"
    if not meta_file.exists():
        raise HTTPException(status_code=404, detail="分片上传会话不存在")

    safe_name, expected_size_str = meta_file.read_text(encoding="utf-8").splitlines()
    target = up_dir / safe_name
    if not target.exists():
        raise HTTPException(status_code=404, detail="分片目标文件不存在")

    expected_size = int(expected_size_str)
    actual_size = target.stat().st_size
    if actual_size != expected_size:
        raise HTTPException(
            status_code=400,
            detail=f"分片传输不完整 ({actual_size}/{expected_size} 字节)",
        )
    meta_file.unlink(missing_ok=True)

    zip_extensions = parse_allowed_extensions(
        ecosystem=ecosystem, allowed_extensions=allowed_extensions
    )
    if extract_zip and target.name.lower().endswith(".zip") and _should_extract_zip(target, ecosystem):
        extract_dir = up_dir / "extracted"
        items, ignored = _extract_zip_to_resolved(
            target,
            extract_dir,
            temp_root=temp_root,
            allowed_extensions=zip_extensions,
            ecosystem=ecosystem,
        )
        target.unlink(missing_ok=True)
        return {
            "files": _to_upload_dicts(items),
            "zip_stats": {
                "archives_extracted": 1,
                "extracted_files": len(items),
                "ignored_files": ignored,
            },
        }

    return {
        "files": [
            {
                "source": "upload",
                "path": str(target.relative_to(temp_root)),
                "name": target.name,
                "size": actual_size,
            }
        ],
        "zip_stats": {
            "archives_extracted": 0,
            "extracted_files": 0,
            "ignored_files": 0,
        },
    }


def cleanup_temp_paths(sources: list[SourceRef]) -> None:
    """Clean up temporary uploaded/extracted files and empty parent dirs after import finishes."""
    settings = get_settings()
    root = settings.temp_upload_dir.resolve()
    for ref in sources:
        if ref.source != "upload":
            continue
        try:
            target = resolve_under(root, ref.path)
            if target.exists() and target.is_file():
                target.unlink(missing_ok=True)
            parent = target.parent
            while parent != root and root in parent.parents and parent.exists():
                if any(parent.iterdir()):
                    break
                parent.rmdir()
                parent = parent.parent
        except Exception:
            pass
