"""Skopeo runner for pushing docker-archive / oci-archive tarballs to Pulp Registry V2."""

from __future__ import annotations

import asyncio
import base64
import gzip
import json
from pathlib import Path
import shutil
import tempfile
from typing import Any
from urllib.parse import urlparse

from app.config import get_settings
from app.workers.task_runner import JobContext


def build_skopeo_source_spec(archive_path: Path, archive_format: str, source_ref: str) -> str:
    if archive_format == "oci-archive":
        if source_ref and source_ref != "<none>:<none>":
            return f"oci-archive:{archive_path}:{source_ref}"
        return f"oci-archive:{archive_path}"
    if source_ref and source_ref != "<none>:<none>":
        return f"docker-archive:{archive_path}:{source_ref}"
    return f"docker-archive:{archive_path}"


async def push_archive_images(
    *,
    archive_path: Path,
    archive_format: str,
    mappings: list[dict[str, str]],
    ctx: JobContext,
) -> dict[str, Any]:
    """Stream image(s) from a .tar or .tar.gz archive into Pulp Registry V2 via skopeo."""
    settings = get_settings()
    parsed = urlparse(settings.pulp_url)
    registry_host = parsed.netloc
    tls_verify = parsed.scheme == "https"

    # Prepare temporary uncompressed tar if input is gzipped
    work_tar = archive_path
    temp_dir = Path(tempfile.mkdtemp(prefix="skopeo-push-"))
    try:
        if archive_path.name.endswith((".tar.gz", ".tgz")):
            ctx.update(progress=5, current_step="正在解压 .tar.gz 镜像归档", log=f"解压 {archive_path.name}...")
            work_tar = temp_dir / "image.tar"
            await asyncio.to_thread(_gunzip_file, archive_path, work_tar)

        # Write temporary authfile so password does not appear in process argv
        auth_file = temp_dir / "auth.json"
        creds_b64 = base64.b64encode(
            f"{settings.pulp_username}:{settings.resolved_pulp_password()}".encode("utf-8")
        ).decode("ascii")
        auth_file.write_text(
            json.dumps({"auths": {registry_host: {"auth": creds_b64}}}),
            encoding="utf-8",
        )
        auth_file.chmod(0o600)

        pushed: list[str] = []
        total = len(mappings)
        for idx, m in enumerate(mappings, start=1):
            source_ref = m["source_ref"]
            target_ref = m["target_ref"].lstrip("/")
            src_spec = build_skopeo_source_spec(work_tar, archive_format, source_ref)
            dest_spec = f"docker://{registry_host}/{target_ref}"

            ctx.update(
                progress=10 + int((idx - 1) / max(total, 1) * 85),
                processed_items=idx - 1,
                current_step=f"推送镜像 ({idx}/{total}): {target_ref}",
                log=f"skopeo copy {src_spec} -> {dest_spec}",
            )

            cmd = [
                settings.skopeo_bin,
                "copy",
                f"--dest-tls-verify={'true' if tls_verify else 'false'}",
                f"--dest-authfile={auth_file}",
                src_spec,
                dest_spec,
            ]
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            assert proc.stdout is not None
            output_lines: list[str] = []
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").rstrip()
                if text:
                    output_lines.append(text)
                    ctx.log(text)
            rc = await proc.wait()
            if rc != 0:
                tail = "\n".join(output_lines[-10:])
                raise RuntimeError(f"skopeo 推送 {target_ref} 失败 (exit={rc}): {tail}")
            pushed.append(target_ref)

        ctx.update(progress=100, processed_items=total, current_step="镜像推送完成")
        return {"pushed": pushed, "count": len(pushed)}
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def _gunzip_file(src: Path, dst: Path) -> None:
    with gzip.open(src, "rb") as fin, dst.open("wb") as fout:
        shutil.copyfileobj(fin, fout, length=4 * 1024 * 1024)
