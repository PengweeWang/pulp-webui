"""Pure-Python .deb package control metadata parser."""

from __future__ import annotations

from email.parser import Parser
import io
import lzma
from pathlib import Path
import tarfile

import zstandard as zstd

from app.pulp.client import compute_sha256


def _iter_ar_members(data: bytes) -> list[tuple[str, bytes]]:
    if not data.startswith(b"!<arch>\n"):
        raise ValueError("不是有效的 ar (.deb) 归档文件")
    pos = 8
    members: list[tuple[str, bytes]] = []
    length = len(data)
    while pos + 60 <= length:
        header = data[pos : pos + 60]
        pos += 60
        if header[58:60] != b"`\n":
            raise ValueError("ar 成员头格式无效")
        raw_name = header[0:16].decode("ascii", errors="replace").strip()
        if raw_name.endswith("/"):
            raw_name = raw_name[:-1]
        size = int(header[48:58].decode("ascii", errors="replace").strip())
        member_data = data[pos : pos + size]
        pos += size
        if size % 2 == 1:
            pos += 1
        members.append((raw_name, member_data))
    return members


def _extract_control_text(member_name: str, payload: bytes) -> str:
    if member_name == "control.tar.zst":
        dctx = zstd.ZstdDecompressor()
        with dctx.stream_reader(io.BytesIO(payload)) as reader:
            tar_bytes = reader.read()
        tf_stream: io.BytesIO = io.BytesIO(tar_bytes)
        mode = "r:"
    elif member_name == "control.tar.xz":
        tf_stream = io.BytesIO(lzma.decompress(payload))
        mode = "r:"
    elif member_name in ("control.tar.gz", "control.tar.bz2", "control.tar"):
        tf_stream = io.BytesIO(payload)
        mode = "r:*"
    else:
        raise ValueError(f"不支持的 control 压缩格式: {member_name}")

    with tarfile.open(fileobj=tf_stream, mode=mode) as tf:
        for m in tf.getmembers():
            clean = m.name.lstrip("./")
            if clean == "control" and m.isfile():
                extracted = tf.extractfile(m)
                if extracted:
                    return extracted.read().decode("utf-8", errors="replace")
    raise ValueError("control.tar 中未找到 control 文件")


def inspect_deb_package(file_path: Path, display_name: str | None = None) -> dict[str, object]:
    """Parse control fields from a .deb file without external dpkg-deb."""
    filename = display_name or file_path.name
    sha256 = compute_sha256(file_path)
    size = file_path.stat().st_size

    try:
        raw = file_path.read_bytes()
        members = _iter_ar_members(raw)
        control_member = next(
            ((name, data) for name, data in members if name.startswith("control.tar")),
            None,
        )
        if not control_member:
            raise ValueError(".deb 包内缺少 control.tar*")
        control_text = _extract_control_text(*control_member)
        msg = Parser().parsestr(control_text)
        package = (msg.get("Package") or "").strip()
        version = (msg.get("Version") or "").strip()
        architecture = (msg.get("Architecture") or "").strip()
        if not package or not version:
            raise ValueError("control 文件缺少 Package 或 Version 字段")

        desc_raw = (msg.get("Description") or "").strip()
        summary = desc_raw.splitlines()[0].strip() if desc_raw else ""

        return {
            "filename": filename,
            "valid": True,
            "error": None,
            "package": package,
            "version": version,
            "architecture": architecture or "all",
            "maintainer": (msg.get("Maintainer") or "").strip(),
            "section": (msg.get("Section") or "").strip(),
            "depends": (msg.get("Depends") or "").strip(),
            "summary": summary,
            "sha256": sha256,
            "size": size,
        }
    except Exception as exc:
        return {
            "filename": filename,
            "valid": False,
            "error": str(exc),
            "package": "",
            "version": "",
            "architecture": "",
            "maintainer": "",
            "section": "",
            "depends": "",
            "summary": "",
            "sha256": sha256,
            "size": size,
        }
