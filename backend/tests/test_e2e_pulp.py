"""End-to-end integration tests against a live Pulp container (127.0.0.1:18086)."""

from __future__ import annotations

import asyncio
import io
import os
from pathlib import Path
import time
import uuid
import zipfile

from fastapi.testclient import TestClient
import httpx
import pytest

from tests.test_inspectors import _make_conda_pkg, _make_deb, _make_wheel

PULP_URL = os.environ.get("WEBUI_PULP_URL", "http://127.0.0.1:18086")
PULP_PASS = os.environ.get("WEBUI_PULP_PASSWORD", "TestPassword123!")


def _pulp_available() -> bool:
    try:
        r = httpx.get(f"{PULP_URL}/pulp/api/v3/status/", timeout=3.0)
        return r.status_code == 200
    except Exception:
        return False


pytestmark = pytest.mark.skipif(
    not _pulp_available(),
    reason=f"Live Pulp container not reachable at {PULP_URL}",
)


def _wait_job(client: TestClient, job_id: str, timeout: float = 60.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"/api/v1/tasks/{job_id}")
        assert r.status_code == 200
        job = r.json()
        if job["status"] in ("completed", "failed"):
            assert job["status"] == "completed", f"Job failed: {job}"
            return job
        time.sleep(0.5)
    raise TimeoutError(f"Job {job_id} did not complete in {timeout}s")


def test_full_pulp_ecosystems_e2e(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import_dir = tmp_path / "import"
    data_dir = tmp_path / "data"
    import_dir.mkdir()
    data_dir.mkdir()

    monkeypatch.setenv("WEBUI_PULP_URL", PULP_URL)
    monkeypatch.setenv("WEBUI_PULP_PUBLIC_URL", PULP_URL)
    monkeypatch.setenv("WEBUI_PULP_USERNAME", "admin")
    monkeypatch.setenv("WEBUI_PULP_PASSWORD", PULP_PASS)
    monkeypatch.setenv("WEBUI_IMPORT_DIR", str(import_dir))
    monkeypatch.setenv("WEBUI_DATA_DIR", str(data_dir))

    from app.config import get_settings
    from app.db import Database
    import app.db as db_mod
    import app.workers.task_runner as tr_mod
    from app.main import app

    get_settings.cache_clear()
    db_mod._db = Database(data_dir / "webui.db")
    tr_mod._runner = tr_mod.TaskRunner(db_mod._db)

    suffix = uuid.uuid4().hex[:6]

    with TestClient(app) as client:
        # 1. Auth guard + login
        assert client.get("/api/v1/system/overview").status_code == 401
        login_res = client.post("/api/v1/auth/login", json={"password": PULP_PASS})
        assert login_res.status_code == 200

        overview = client.get("/api/v1/system/overview").json()
        assert "deb" in overview["plugins"]
        assert "python" in overview["plugins"]
        assert "container" in overview["plugins"]
        assert "file" in overview["plugins"]

        pypi_repo = f"e2e-pypi-{suffix}"
        deb_repo = f"e2e-deb-{suffix}"
        uv_repo = f"e2e-uv-{suffix}"
        conda_repo = f"e2e-conda-{suffix}"

        try:
            # 2. PyPI: upload mangled wheel -> repair -> verify simple index -> remove
            assert (
                client.post("/api/v1/pypi/repositories/init", json={"name": pypi_repo}).status_code
                == 200
            )
            mangled_whl = import_dir / "gate_corrupted_name.bin"
            _make_wheel(mangled_whl, name="E2E-Demo", version="2.0.1")

            insp = client.post(
                "/api/v1/pypi/inspect",
                json={
                    "repo_name": pypi_repo,
                    "sources": [{"source": "import", "path": "gate_corrupted_name.bin"}],
                },
            )
            assert insp.status_code == 200
            item = insp.json()["items"][0]
            assert item["needs_rename"] is True
            assert item["canonical_filename"] == "e2e_demo-2.0.1-py3-none-any.whl"

            job_res = client.post(
                f"/api/v1/pypi/repositories/{pypi_repo}/import",
                json={
                    "skip_existing": True,
                    "upload_mode": "twine_legacy",
                    "items": [
                        {
                            "source": "import",
                            "path": "gate_corrupted_name.bin",
                            "target_filename": item["canonical_filename"],
                        }
                    ],
                },
            )
            assert job_res.status_code == 200
            _wait_job(client, job_res.json()["id"])

            # Also test Twine legacy upload keeping non-standard wheel filename directly
            nonstd_whl = import_dir / "custom_nonstandard_pkg.whl"
            _make_wheel(nonstd_whl, name="Legacy-Keep", version="0.1.0")
            job_res2 = client.post(
                f"/api/v1/pypi/repositories/{pypi_repo}/import",
                json={
                    "skip_existing": True,
                    "upload_mode": "twine_legacy",
                    "items": [
                        {
                            "source": "import",
                            "path": "custom_nonstandard_pkg.whl",
                            "target_filename": "custom_nonstandard_pkg.whl",
                        }
                    ],
                },
            )
            assert job_res2.status_code == 200
            _wait_job(client, job_res2.json()["id"])

            pkgs = client.get(f"/api/v1/pypi/repositories/{pypi_repo}/packages").json()
            assert pkgs["count"] == 2
            filenames = {p["filename"] for p in pkgs["results"]}
            assert "e2e_demo-2.0.1-py3-none-any.whl" in filenames
            assert "custom_nonstandard_pkg.whl" in filenames
            simple_resp = httpx.get(
                f"{PULP_URL}/pypi/{pypi_repo}/simple/e2e-demo/", follow_redirects=True
            )
            assert simple_resp.status_code == 200
            assert "e2e_demo-2.0.1-py3-none-any.whl" in simple_resp.text

            # 3. APT (deb): init -> batch upload -> auto publish -> Release 200 OK
            assert (
                client.post("/api/v1/deb/repositories/init", json={"name": deb_repo}).status_code
                == 200
            )
            deb_file = tmp_path / "hello-e2e_1.0.0_arm64.deb"
            _make_deb(deb_file, package="hello-e2e", version="1.0.0", arch="arm64", use_zstd=False)

            with deb_file.open("rb") as f:
                up_res = client.post(
                    "/api/v1/staging/uploads/batch",
                    files=[("files", (deb_file.name, f, "application/octet-stream"))],
                )
            assert up_res.status_code == 200
            up_ref = up_res.json()["files"][0]

            deb_insp = client.post("/api/v1/deb/inspect", json={"sources": [up_ref]}).json()
            assert deb_insp["items"][0]["package"] == "hello-e2e"

            deb_job = client.post(
                f"/api/v1/deb/repositories/{deb_repo}/import",
                json={"sources": [up_ref], "distribution": "noble", "component": "main"},
            ).json()
            _wait_job(client, deb_job["id"])

            rel_resp = httpx.get(
                f"{PULP_URL}/pulp/content/{deb_repo}/dists/noble/Release", follow_redirects=True
            )
            assert rel_resp.status_code == 200
            deb_pkgs = client.get(f"/api/v1/deb/repositories/{deb_repo}/packages").json()
            assert deb_pkgs["count"] == 1

            # 4. uv Python (file): init -> upload -> auto <tag>/ path -> HTTP 200
            assert (
                client.post("/api/v1/uv/repositories/init", json={"name": uv_repo}).status_code
                == 200
            )
            uv_tar = import_dir / "cpython-3.12.15+20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz"
            uv_tar.write_bytes(b"fake-cpython-archive-payload")
            uv_insp = client.post(
                "/api/v1/uv/inspect",
                json={"sources": [{"source": "import", "path": uv_tar.name}]},
            ).json()
            uv_rel = uv_insp["items"][0]["suggested_relative_path"]
            assert uv_rel.startswith("20261003/cpython-3.12.15+20261003-")

            uv_job = client.post(
                f"/api/v1/uv/repositories/{uv_repo}/import",
                json={"items": [{"source": "import", "path": uv_tar.name, "relative_path": uv_rel}]},
            ).json()
            _wait_job(client, uv_job["id"])

            uv_fetch = httpx.get(
                f"{PULP_URL}/pulp/content/{uv_repo}/{uv_rel}", follow_redirects=True
            )
            assert uv_fetch.status_code == 200

            # 5. Conda (file + py-rattler): init -> check uv/conda isolation -> upload .conda -> remove
            assert (
                client.post("/api/v1/conda/repositories/init", json={"name": conda_repo}).status_code
                == 200
            )
            uv_list = [r["name"] for r in client.get("/api/v1/uv/repositories").json()]
            conda_list = [r["name"] for r in client.get("/api/v1/conda/repositories").json()]
            assert uv_repo in uv_list
            assert conda_repo not in uv_list
            assert conda_repo in conda_list
            assert uv_repo not in conda_list

            conda_pkg = import_dir / "demo-conda-1.0.0-py312h000_0.conda"
            _make_conda_pkg(conda_pkg, name="demo-conda", version="1.0.0", subdir="linux-aarch64")

            conda_job = client.post(
                f"/api/v1/conda/repositories/{conda_repo}/import",
                json={"sources": [{"source": "import", "path": conda_pkg.name}]},
            ).json()
            _wait_job(client, conda_job["id"])

            repodata_resp = httpx.get(
                f"{PULP_URL}/pulp/content/{conda_repo}/linux-aarch64/repodata.json",
                follow_redirects=True,
            )
            assert repodata_resp.status_code == 200
            assert "demo-conda-1.0.0-py312h000_0.conda" in repodata_resp.text

            # Remove package and verify repodata updates cleanly
            rm_job = client.post(
                f"/api/v1/conda/repositories/{conda_repo}/remove",
                json={"relative_paths": ["linux-aarch64/demo-conda-1.0.0-py312h000_0.conda"]},
            ).json()
            _wait_job(client, rm_job["id"])
            repodata_after = httpx.get(
                f"{PULP_URL}/pulp/content/{conda_repo}/linux-aarch64/repodata.json",
                follow_redirects=True,
            )
            assert repodata_after.status_code == 200
            assert "demo-conda-1.0.0-py312h000_0.conda" not in repodata_after.text
        finally:
            for endpoint in (
                f"/api/v1/pypi/repositories/{pypi_repo}",
                f"/api/v1/deb/repositories/{deb_repo}",
                f"/api/v1/uv/repositories/{uv_repo}",
                f"/api/v1/conda/repositories/{conda_repo}",
            ):
                try:
                    client.delete(endpoint)
                except Exception:
                    pass


def test_zip_upload_and_auto_import_e2e(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import_dir = tmp_path / "import"
    data_dir = tmp_path / "data"
    import_dir.mkdir()
    data_dir.mkdir()

    monkeypatch.setenv("WEBUI_PULP_URL", PULP_URL)
    monkeypatch.setenv("WEBUI_PULP_PUBLIC_URL", PULP_URL)
    monkeypatch.setenv("WEBUI_PULP_USERNAME", "admin")
    monkeypatch.setenv("WEBUI_PULP_PASSWORD", PULP_PASS)
    monkeypatch.setenv("WEBUI_IMPORT_DIR", str(import_dir))
    monkeypatch.setenv("WEBUI_DATA_DIR", str(data_dir))

    from app.config import get_settings
    from app.db import Database
    import app.db as db_mod
    import app.workers.task_runner as tr_mod
    from app.main import app

    get_settings.cache_clear()
    db_mod._db = Database(data_dir / "webui.db")
    tr_mod._runner = tr_mod.TaskRunner(db_mod._db)

    suffix = uuid.uuid4().hex[:6]
    deb_repo = f"zip-deb-{suffix}"
    pypi_repo = f"zip-pypi-{suffix}"
    uv_repo = f"zip-uv-{suffix}"
    conda_repo = f"zip-conda-{suffix}"

    with TestClient(app) as client:
        assert client.post("/api/v1/auth/login", json={"password": PULP_PASS}).status_code == 200
        try:
            for ep, name in (
                ("/api/v1/deb/repositories/init", deb_repo),
                ("/api/v1/pypi/repositories/init", pypi_repo),
                ("/api/v1/uv/repositories/init", uv_repo),
                ("/api/v1/conda/repositories/init", conda_repo),
            ):
                assert client.post(ep, json={"name": name}).status_code == 200

            # 1. Chunked .zip upload -> extract -> inspect -> import for DEB
            deb_pkg = tmp_path / "zipdeb_1.0.0_amd64.deb"
            _make_deb(deb_pkg, package="zipdeb", version="1.0.0", arch="amd64", use_zstd=False)
            deb_zip = io.BytesIO()
            with zipfile.ZipFile(deb_zip, "w") as zf:
                zf.write(deb_pkg, arcname="pool/zipdeb_1.0.0_amd64.deb")
                zf.writestr("notes.txt", "skip-me")
            deb_zip_bytes = deb_zip.getvalue()
            init = client.post(
                "/api/v1/staging/uploads/init",
                json={"filename": "deb-bundle.zip", "size": len(deb_zip_bytes)},
            ).json()
            assert (
                client.put(
                    f"/api/v1/staging/uploads/{init['upload_id']}/chunk?offset=0",
                    content=deb_zip_bytes,
                ).status_code
                == 200
            )
            done = client.post(
                f"/api/v1/staging/uploads/{init['upload_id']}/complete",
                json={"extract_zip": True, "ecosystem": "deb"},
            ).json()
            assert done["zip_stats"]["extracted_files"] == 1
            deb_insp = client.post(
                "/api/v1/deb/inspect",
                json={"sources": done["files"], "extract_zip": False},
            ).json()["items"]
            assert len(deb_insp) == 1 and deb_insp[0]["valid"]
            deb_job = client.post(
                f"/api/v1/deb/repositories/{deb_repo}/import",
                json={"sources": done["files"], "distribution": "noble", "component": "main"},
            ).json()
            _wait_job(client, deb_job["id"])
            assert client.get(f"/api/v1/deb/repositories/{deb_repo}/packages").json()["count"] == 1

            # 2. Batch .zip upload -> extract -> inspect -> import for PyPI
            whl = tmp_path / "zip_demo-1.0.0-py3-none-any.whl"
            _make_wheel(whl, name="Zip-Demo", version="1.0.0")
            pypi_zip = io.BytesIO()
            with zipfile.ZipFile(pypi_zip, "w") as zf:
                zf.write(whl, arcname="sub/zip_demo-1.0.0-py3-none-any.whl")
            up_pypi = client.post(
                "/api/v1/staging/uploads/batch",
                data={"extract_zip": "true", "ecosystem": "pypi"},
                files=[("files", ("pypi-bundle.zip", pypi_zip.getvalue(), "application/zip"))],
            ).json()
            assert up_pypi["zip_stats"]["extracted_files"] == 1
            pypi_insp = client.post(
                "/api/v1/pypi/inspect",
                json={"repo_name": pypi_repo, "sources": up_pypi["files"], "extract_zip": False},
            ).json()["items"]
            assert len(pypi_insp) == 1 and pypi_insp[0]["valid"]
            pypi_job = client.post(
                f"/api/v1/pypi/repositories/{pypi_repo}/import",
                json={
                    "skip_existing": True,
                    "upload_mode": "twine_legacy",
                    "items": [
                        {
                            "source": pypi_insp[0]["source"],
                            "path": pypi_insp[0]["path"],
                            "target_filename": pypi_insp[0]["canonical_filename"],
                        }
                    ],
                },
            ).json()
            _wait_job(client, pypi_job["id"])
            assert client.get(f"/api/v1/pypi/repositories/{pypi_repo}/packages").json()["count"] == 1

            # 3. Batch .zip upload -> extract -> inspect -> import for uv Python
            uv_zip = io.BytesIO()
            with zipfile.ZipFile(uv_zip, "w") as zf:
                zf.writestr(
                    "cpython-3.12.15+20261003-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
                    b"fake-uv-zip-payload",
                )
            up_uv = client.post(
                "/api/v1/staging/uploads/batch",
                data={"extract_zip": "true", "ecosystem": "uv"},
                files=[("files", ("uv-bundle.zip", uv_zip.getvalue(), "application/zip"))],
            ).json()
            assert up_uv["zip_stats"]["extracted_files"] == 1
            uv_insp = client.post(
                "/api/v1/uv/inspect",
                json={"sources": up_uv["files"], "extract_zip": False},
            ).json()["items"]
            assert len(uv_insp) == 1 and uv_insp[0]["valid"]
            uv_job = client.post(
                f"/api/v1/uv/repositories/{uv_repo}/import",
                json={
                    "extract_zip": False,
                    "items": [
                        {
                            "source": uv_insp[0]["source"],
                            "path": uv_insp[0]["path"],
                            "relative_path": uv_insp[0]["suggested_relative_path"],
                        }
                    ],
                },
            ).json()
            _wait_job(client, uv_job["id"])
            uv_files = client.get(f"/api/v1/uv/repositories/{uv_repo}/files").json()["files"]
            assert len(uv_files) == 1

            # 4. Batch .zip upload -> extract -> inspect -> import for Conda
            conda_pkg = tmp_path / "zip-conda-2.0.0-py312_0.conda"
            _make_conda_pkg(conda_pkg, name="zip-conda", version="2.0.0", subdir="linux-64")
            conda_zip = io.BytesIO()
            with zipfile.ZipFile(conda_zip, "w") as zf:
                zf.write(conda_pkg, arcname="linux-64/zip-conda-2.0.0-py312_0.conda")
            up_conda = client.post(
                "/api/v1/staging/uploads/batch",
                data={"extract_zip": "true", "ecosystem": "conda"},
                files=[("files", ("conda-bundle.zip", conda_zip.getvalue(), "application/zip"))],
            ).json()
            assert up_conda["zip_stats"]["extracted_files"] == 1
            conda_insp = client.post(
                "/api/v1/conda/inspect",
                json={"sources": up_conda["files"], "extract_zip": False},
            ).json()["items"]
            assert len(conda_insp) == 1 and conda_insp[0]["valid"]
            conda_job = client.post(
                f"/api/v1/conda/repositories/{conda_repo}/import",
                json={"sources": up_conda["files"], "extract_zip": False},
            ).json()
            _wait_job(client, conda_job["id"])
            conda_pkgs = client.get(f"/api/v1/conda/repositories/{conda_repo}/packages").json()
            assert "zip-conda-2.0.0-py312_0.conda" in [
                p["filename"] for p in conda_pkgs["repodata"].get("linux-64", [])
            ]
        finally:
            for endpoint in (
                f"/api/v1/deb/repositories/{deb_repo}",
                f"/api/v1/pypi/repositories/{pypi_repo}",
                f"/api/v1/uv/repositories/{uv_repo}",
                f"/api/v1/conda/repositories/{conda_repo}",
            ):
                try:
                    client.delete(endpoint)
                except Exception:
                    pass
