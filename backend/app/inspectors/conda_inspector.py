"""Pure-Python Conda (.conda / .tar.bz2) package metadata inspector."""

from __future__ import annotations

import io
import json
from pathlib import Path
import tarfile
from typing import Any
import zipfile

import zstandard as zstd

from app.pulp.client import compute_sha256


def inspect_conda_package(file_path: Path, display_name: str | None = None) -> dict[str, Any]:
    """Read info/index.json from .conda or .tar.bz2 package to extract subdir & metadata."""
    filename = display_name or file_path.name
    sha256 = compute_sha256(file_path)
    size = file_path.stat().st_size

    try:
        index_data: dict[str, Any] | None = None
        if filename.endswith(".conda") or zipfile.is_zipfile(file_path):
            with zipfile.ZipFile(file_path, "r") as zf:
                info_members = [n for n in zf.namelist() if Path(n).name.startswith("info-")]
                for mname in info_members:
                    raw = zf.read(mname)
                    if mname.endswith(".tar.zst"):
                        dctx = zstd.ZstdDecompressor()
                        with dctx.stream_reader(io.BytesIO(raw)) as reader:
                            tar_bytes = reader.read()
                        tf_stream = io.BytesIO(tar_bytes)
                        mode = "r:"
                    else:
                        tf_stream = io.BytesIO(raw)
                        mode = "r:*"
                    with tarfile.open(fileobj=tf_stream, mode=mode) as tf:
                        for member in tf.getmembers():
                            if member.name.lstrip("./") == "info/index.json" and member.isfile():
                                fobj = tf.extractfile(member)
                                if fobj:
                                    index_data = json.load(fobj)
                                    break
                    if index_data is not None:
                        break
        else:
            with tarfile.open(file_path, "r:*") as tf:
                for member in tf.getmembers():
                    if member.name.lstrip("./") == "info/index.json" and member.isfile():
                        fobj = tf.extractfile(member)
                        if fobj:
                            index_data = json.load(fobj)
                            break

        if not index_data or not index_data.get("name") or not index_data.get("subdir"):
            raise ValueError("包内缺少有效的 info/index.json (name/subdir)")

        subdir = str(index_data["subdir"])
        return {
            "filename": Path(filename).name,
            "valid": True,
            "error": None,
            "name": str(index_data["name"]),
            "version": str(index_data.get("version", "")),
            "build": str(index_data.get("build", "")),
            "build_number": index_data.get("build_number", 0),
            "subdir": subdir,
            "depends": index_data.get("depends", []),
            "suggested_relative_path": f"{subdir}/{Path(filename).name}",
            "sha256": sha256,
            "size": size,
        }
    except Exception as exc:
        return {
            "filename": Path(filename).name,
            "valid": False,
            "error": str(exc),
            "name": "",
            "version": "",
            "build": "",
            "build_number": 0,
            "subdir": "",
            "depends": [],
            "suggested_relative_path": Path(filename).name,
            "sha256": sha256,
            "size": size,
        }
