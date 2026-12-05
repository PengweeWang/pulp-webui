"""Unit tests for offline package inspectors, auth tokens, and staging path security."""

from __future__ import annotations

import io
import json
from pathlib import Path
import tarfile
import zipfile

from fastapi import HTTPException
import pytest
import zstandard as zstd

from app.auth import create_session_token, verify_session_token
from app.inspectors.conda_inspector import inspect_conda_package
from app.inspectors.deb_inspector import inspect_deb_package
from app.inspectors.docker_tar import inspect_docker_archive
from app.inspectors.pypi_inspector import inspect_pypi_package
from app.inspectors.uv_inspector import build_uv_coverage_matrix, inspect_uv_tarball, parse_uv_metadata_payload
from app.services.staging_service import (
    SourceRef,
    cleanup_temp_paths,
    complete_chunked_upload,
    init_chunked_upload,
    resolve_source_files,
    resolve_under,
    write_chunk,
)


def _make_wheel(path: Path, name: str = "Demo-Pkg", version: str = "1.2.3", tag: str = "py3-none-any") -> None:
    dist_info = f"{name.replace('-', '_')}-{version}.dist-info"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(f"{dist_info}/METADATA", f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\nSummary: test\n")
        zf.writestr(f"{dist_info}/WHEEL", f"Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: {tag}\n")
        zf.writestr("demo_pkg/__init__.py", "__version__ = '1.2.3'\n")


def _make_sdist(path: Path, name: str = "my-sdist", version: str = "0.5.0") -> None:
    top = f"{name}-{version}"
    pkg_info = f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n".encode("utf-8")
    with tarfile.open(path, "w:gz") as tf:
        ti = tarfile.TarInfo(f"{top}/PKG-INFO")
        ti.size = len(pkg_info)
        tf.addfile(ti, io.BytesIO(pkg_info))


def _ar_entry(name: str, payload: bytes) -> bytes:
    header = (
        f"{name:<16}"
        f"{'0':<12}"
        f"{'0':<6}"
        f"{'0':<6}"
        f"{'100644':<8}"
        f"{len(payload):<10}"
        "`\n"
    ).encode("ascii")
    assert len(header) == 60
    pad = b"\n" if len(payload) % 2 == 1 else b""
    return header + payload + pad


def _make_deb(path: Path, *, package: str = "hello-offline", version: str = "1.0.0-1", arch: str = "arm64", use_zstd: bool = True) -> None:
    control_text = (
        f"Package: {package}\n"
        f"Version: {version}\n"
        f"Architecture: {arch}\n"
        f"Maintainer: Test <test@example.com>\n"
        f"Description: Test offline deb\n"
    ).encode("utf-8")
    tar_buf = io.BytesIO()
    with tarfile.open(fileobj=tar_buf, mode="w" if use_zstd else "w:gz") as tf:
        ti = tarfile.TarInfo("./control")
        ti.size = len(control_text)
        tf.addfile(ti, io.BytesIO(control_text))

    if use_zstd:
        ctrl_bytes = zstd.ZstdCompressor().compress(tar_buf.getvalue())
        ctrl_name = "control.tar.zst"
    else:
        ctrl_bytes = tar_buf.getvalue()
        ctrl_name = "control.tar.gz"

    data_buf = io.BytesIO()
    with tarfile.open(fileobj=data_buf, mode="w:gz") as tf:
        content = b"ok\n"
        ti = tarfile.TarInfo("./usr/share/doc/hello/README")
        ti.size = len(content)
        tf.addfile(ti, io.BytesIO(content))

    deb_bytes = (
        b"!<arch>\n"
        + _ar_entry("debian-binary", b"2.0\n")
        + _ar_entry(ctrl_name, ctrl_bytes)
        + _ar_entry("data.tar.gz", data_buf.getvalue())
    )
    path.write_bytes(deb_bytes)


def _make_conda_pkg(path: Path, *, name: str = "numpy", version: str = "2.1.0", subdir: str = "linux-aarch64") -> None:
    idx_bytes = json.dumps(
        {
            "name": name,
            "version": version,
            "build": "py312h000_0",
            "build_number": 0,
            "subdir": subdir,
            "depends": ["python >=3.12,<3.13.0a0"],
        }
    ).encode("utf-8")

    info_tar = io.BytesIO()
    with tarfile.open(fileobj=info_tar, mode="w") as tf:
        ti = tarfile.TarInfo("info/index.json")
        ti.size = len(idx_bytes)
        tf.addfile(ti, io.BytesIO(idx_bytes))
    info_zst = zstd.ZstdCompressor().compress(info_tar.getvalue())

    pkg_tar = io.BytesIO()
    with tarfile.open(fileobj=pkg_tar, mode="w") as tf:
        pass
    pkg_zst = zstd.ZstdCompressor().compress(pkg_tar.getvalue())

    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("metadata.json", json.dumps({"conda_pkg_format_version": 2}))
        zf.writestr(f"info-{name}-{version}-py312h000_0.tar.zst", info_zst)
        zf.writestr(f"pkg-{name}-{version}-py312h000_0.tar.zst", pkg_zst)


def test_pypi_inspector_canonical_and_airgap_repair(tmp_path: Path) -> None:
    good = tmp_path / "demo_pkg-1.2.3-py3-none-any.whl"
    _make_wheel(good)
    res_good = inspect_pypi_package(good)
    assert res_good["valid"] is True
    assert res_good["needs_rename"] is False
    assert res_good["canonical_filename"] == "demo_pkg-1.2.3-py3-none-any.whl"

    mangled = tmp_path / "20261126_gate_demo-pkg_1.2.3.bin"
    _make_wheel(mangled)
    res_bad = inspect_pypi_package(mangled)
    assert res_bad["valid"] is True
    assert res_bad["needs_rename"] is True
    assert res_bad["canonical_filename"] == "demo_pkg-1.2.3-py3-none-any.whl"

    mangled_sdist = tmp_path / "gate_renamed_sdist.bin"
    _make_sdist(mangled_sdist)
    res_sdist = inspect_pypi_package(mangled_sdist)
    assert res_sdist["valid"] is True
    assert res_sdist["needs_rename"] is True
    assert res_sdist["canonical_filename"] == "my_sdist-0.5.0.tar.gz"


def test_deb_inspector_zst_and_gz(tmp_path: Path) -> None:
    deb_zst = tmp_path / "hello-offline_1.0.0-1_arm64.deb"
    _make_deb(deb_zst, use_zstd=True)
    res = inspect_deb_package(deb_zst)
    assert res["valid"] is True
    assert res["package"] == "hello-offline"
    assert res["version"] == "1.0.0-1"
    assert res["architecture"] == "arm64"

    deb_gz = tmp_path / "hello_amd64.deb"
    _make_deb(deb_gz, arch="amd64", use_zstd=False)
    res2 = inspect_deb_package(deb_gz)
    assert res2["valid"] is True
    assert res2["architecture"] == "amd64"


def test_uv_inspector_and_matrix(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("WEBUI_DATA_DIR", str(tmp_path / "data"))
    from app.config import get_settings

    get_settings.cache_clear()

    tarball = tmp_path / "cpython-3.12.15%2B20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz"
    tarball.write_bytes(b"dummy-tar-content")
    res = inspect_uv_tarball(tarball)
    assert res["valid"] is True
    assert res["python_version"] == "3.12.15"
    assert res["build_tag"] == "20261003"
    assert res["triple"] == "aarch64-unknown-linux-gnu"
    assert (
        res["suggested_relative_path"]
        == "20261003/cpython-3.12.15+20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz"
    )

    manifest_json = json.dumps(
        {
            "cpython-3.12.15-linux-aarch64-gnu": {
                "name": "cpython",
                "arch": "aarch64",
                "os": "linux",
                "libc": "gnu",
                "major": 3,
                "minor": 12,
                "patch": 15,
                "url": "https://github.com/astral-sh/python-build-standalone/releases/download/20261003/cpython-3.12.15%2B20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz",
                "sha256": res["sha256"],
            }
        }
    ).encode("utf-8")
    parsed = parse_uv_metadata_payload("uv-0.13.9-download-metadata.json", manifest_json)
    matrix = build_uv_coverage_matrix(
        [{"relative_path": res["suggested_relative_path"], "sha256": res["sha256"]}],
        parsed,
    )
    assert matrix["items"][0]["state"] == "present"


def test_conda_inspector(tmp_path: Path) -> None:
    pkg = tmp_path / "numpy-2.1.0-py312h000_0.conda"
    _make_conda_pkg(pkg, subdir="linux-aarch64")
    res = inspect_conda_package(pkg)
    assert res["valid"] is True
    assert res["subdir"] == "linux-aarch64"
    assert res["suggested_relative_path"] == "linux-aarch64/numpy-2.1.0-py312h000_0.conda"


def test_docker_tar_inspector(tmp_path: Path) -> None:
    tar_path = tmp_path / "bundle.tar"
    manifest = json.dumps(
        [
            {"Config": "cfg1.json", "RepoTags": ["nginx:1.27"], "Layers": ["l1/layer.tar"]},
            {"Config": "cfg2.json", "RepoTags": ["ghcr.io/myorg/tool:v2"], "Layers": ["l2/layer.tar"]},
        ]
    ).encode("utf-8")
    with tarfile.open(tar_path, "w") as tf:
        ti = tarfile.TarInfo("manifest.json")
        ti.size = len(manifest)
        tf.addfile(ti, io.BytesIO(manifest))

    res = inspect_docker_archive(tar_path)
    assert res["valid"] is True
    assert len(res["images"]) == 2
    assert res["images"][0]["suggested_target"] == "library/nginx:1.27"
    assert res["images"][1]["suggested_target"] == "myorg/tool:v2"


def test_auth_and_path_traversal_guard(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("WEBUI_DATA_DIR", str(tmp_path))
    from app.config import get_settings

    get_settings.cache_clear()
    token = create_session_token("admin")
    payload = verify_session_token(token)
    assert payload is not None and payload["sub"] == "admin"
    assert verify_session_token(token + "tamper") is None

    with pytest.raises(HTTPException):
        resolve_under(tmp_path, "../escape")


def test_zip_auto_extract_for_all_ecosystems(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import_dir = tmp_path / "import"
    data_dir = tmp_path / "data"
    import_dir.mkdir()
    data_dir.mkdir()
    monkeypatch.setenv("WEBUI_IMPORT_DIR", str(import_dir))
    monkeypatch.setenv("WEBUI_DATA_DIR", str(data_dir))
    from app.config import get_settings

    get_settings.cache_clear()

    # 1. Chunked upload + extract_zip for deb bundle containing Windows paths + __MACOSX junk
    deb_file = tmp_path / "pkg_1.0_amd64.deb"
    _make_deb(deb_file, package="pkg-from-zip", version="1.0", arch="amd64", use_zstd=True)
    deb_zip_bytes = io.BytesIO()
    with zipfile.ZipFile(deb_zip_bytes, "w") as zf:
        zf.writestr("ubuntu-2404\\pool\\pkg_1.0_amd64.deb", deb_file.read_bytes())
        zf.writestr("__MACOSX/._pkg_1.0_amd64.deb", b"junk")
        zf.writestr("README.txt", b"ignored")

    payload = deb_zip_bytes.getvalue()
    init = init_chunked_upload("debs-bundle.zip", len(payload))
    write_chunk(str(init["upload_id"]), 0, payload)
    done = complete_chunked_upload(
        str(init["upload_id"]),
        extract_zip=True,
        ecosystem="deb",
    )
    assert done["zip_stats"] == {"archives_extracted": 1, "extracted_files": 1, "ignored_files": 2}
    deb_ref = SourceRef(source="upload", path=done["files"][0]["path"])
    resolved_debs = resolve_source_files([deb_ref], allowed_extensions=(".deb",), extract_zip=True, ecosystem="deb")
    assert len(resolved_debs) == 1
    assert inspect_deb_package(resolved_debs[0].disk_path)["package"] == "pkg-from-zip"
    cleanup_temp_paths([deb_ref])
    assert not any(get_settings().temp_upload_dir.iterdir())

    # 2. PyPI: bundle .zip vs single .zip sdist preserved
    whl_path = tmp_path / "demo_pkg-1.2.3-py3-none-any.whl"
    _make_wheel(whl_path)
    pypi_bundle = import_dir / "pypi-bundle.zip"
    with zipfile.ZipFile(pypi_bundle, "w") as zf:
        zf.write(whl_path, arcname="wheels/demo_pkg-1.2.3-py3-none-any.whl")
        zf.writestr("requirements.txt", "demo-pkg==1.2.3\n")
    res_bundle = resolve_source_files(
        [SourceRef(source="import", path="pypi-bundle.zip")],
        extract_zip=True,
        ecosystem="pypi",
    )
    assert [f.display_name for f in res_bundle] == ["demo_pkg-1.2.3-py3-none-any.whl"]
    assert res_bundle[0].source == "upload"
    cleanup_temp_paths([SourceRef(source=f.source, path=f.rel_path) for f in res_bundle])

    sdist_zip = import_dir / "legacy-zip-sdist.zip"
    with zipfile.ZipFile(sdist_zip, "w") as zf:
        zf.writestr("foo-bar-1.0.0/PKG-INFO", "Metadata-Version: 2.1\nName: foo-bar\nVersion: 1.0.0\n")
        zf.writestr("foo-bar-1.0.0/setup.py", "")
    res_sdist = resolve_source_files(
        [SourceRef(source="import", path="legacy-zip-sdist.zip")],
        extract_zip=True,
        ecosystem="pypi",
    )
    assert len(res_sdist) == 1
    assert res_sdist[0].source == "import"
    assert inspect_pypi_package(res_sdist[0].disk_path)["canonical_filename"] == "foo_bar-1.0.0.zip"

    # 3. uv Python & Conda bundles inside /import .zip (preserving %2B and conda subdir metadata)
    uv_zip = import_dir / "uv-bundle.zip"
    with zipfile.ZipFile(uv_zip, "w") as zf:
        zf.writestr(
            "cpython-3.12.15%2B20261003-x86_64-unknown-linux-gnu-install_only_stripped.tar.zst",
            b"fake-uv",
        )
        zf.writestr("SHA256SUMS", b"ignored")
    res_uv = resolve_source_files(
        [SourceRef(source="import", path="uv-bundle.zip")],
        allowed_extensions=(".tar.gz", ".tar.zst"),
        extract_zip=True,
        ecosystem="uv",
    )
    assert len(res_uv) == 1
    uv_info = inspect_uv_tarball(res_uv[0].disk_path, display_name=res_uv[0].display_name)
    assert uv_info["valid"] is True
    assert uv_info["suggested_relative_path"].startswith("20261003/")
    cleanup_temp_paths([SourceRef(source=f.source, path=f.rel_path) for f in res_uv])

    conda_pkg = tmp_path / "scipy-1.14.0-py312_0.conda"
    _make_conda_pkg(conda_pkg, name="scipy", version="1.14.0", subdir="linux-64")
    conda_zip = import_dir / "conda-bundle.zip"
    with zipfile.ZipFile(conda_zip, "w") as zf:
        zf.write(conda_pkg, arcname="linux-64/scipy-1.14.0-py312_0.conda")
    res_conda = resolve_source_files(
        [SourceRef(source="import", path="conda-bundle.zip")],
        allowed_extensions=(".conda", ".tar.bz2"),
        extract_zip=True,
        ecosystem="conda",
    )
    assert len(res_conda) == 1
    assert inspect_conda_package(res_conda[0].disk_path)["subdir"] == "linux-64"
    cleanup_temp_paths([SourceRef(source=f.source, path=f.rel_path) for f in res_conda])


def test_initial_password_setup_and_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "data").mkdir(parents=True, exist_ok=True)
    (tmp_path / "import").mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("WEBUI_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("WEBUI_IMPORT_DIR", str(tmp_path / "import"))
    monkeypatch.delenv("WEBUI_PULP_PASSWORD", raising=False)
    monkeypatch.delenv("WEBUI_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("PULP_DEFAULT_ADMIN_PASSWORD", raising=False)
    monkeypatch.setenv("WEBUI_ALLINONE", "true")

    from fastapi.testclient import TestClient

    from app.config import get_settings
    import app.db as db_mod
    from app.main import app
    from app.routers import auth as auth_router
    import app.workers.task_runner as tr_mod

    get_settings.cache_clear()
    db_mod._db = db_mod.Database(tmp_path / "data" / "webui.db")
    tr_mod._runner = tr_mod.TaskRunner(db_mod._db)

    admin_exists = {"value": False}
    saved_pw = {"value": ""}

    def fake_check(_settings):
        return admin_exists["value"]

    def fake_set(_settings, pw: str):
        admin_exists["value"] = True
        saved_pw["value"] = pw

    async def fake_verify(_settings, pw: str) -> bool:
        return admin_exists["value"] and pw == saved_pw["value"]

    monkeypatch.setattr(auth_router, "_check_pulp_admin_exists", fake_check)
    monkeypatch.setattr(auth_router, "_set_pulp_admin_password", fake_set)
    monkeypatch.setattr(auth_router, "_verify_pulp_credentials", fake_verify)

    with TestClient(app) as client:
        st = client.get("/api/v1/auth/status").json()
        assert st["setup_required"] is True
        assert st["authenticated"] is False
        assert st["allinone"] is True
        assert st["pulp_admin_exists"] is False

        # Empty password login must always be rejected
        assert client.post("/api/v1/auth/login", json={"password": ""}).status_code in (400, 401)
        assert client.get("/api/v1/auth/me").status_code == 401

        # Too-short password rejected
        assert client.post("/api/v1/auth/setup", json={"password": "123"}).status_code == 400

        # Valid initial setup creates password, persists .pulp_password, and sets session cookie
        res = client.post("/api/v1/auth/setup", json={"password": "StrongPass123!"}).json()
        assert res["authenticated"] is True
        assert res["setup_required"] is False
        assert saved_pw["value"] == "StrongPass123!"
        assert (tmp_path / "data" / ".pulp_password").read_text(encoding="utf-8") == "StrongPass123!"

        # Setup endpoint must lock permanently once initialized
        assert client.post("/api/v1/auth/setup", json={"password": "AnotherPass123!"}).status_code == 403

        # Authenticated endpoints now work, and re-login works with initialized password
        assert client.get("/api/v1/auth/me").status_code == 200
        client.post("/api/v1/auth/logout")
        assert client.get("/api/v1/auth/me").status_code == 401
        assert client.post("/api/v1/auth/login", json={"password": "StrongPass123!"}).status_code == 200
        assert client.get("/api/v1/auth/me").status_code == 200

