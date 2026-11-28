"""FastAPI application entry point with static SPA serving."""

from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.db import get_db
from app.pulp.client import PulpAPIError
from app.routers import auth, conda, deb, docker, pypi, staging, system, tasks, uv


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    get_settings()
    get_db().mark_interrupted_jobs_failed()
    yield


app = FastAPI(title="Pulp Offline WebUI", version="0.1.0", lifespan=lifespan)


@app.exception_handler(PulpAPIError)
async def pulp_error_handler(_: Request, exc: PulpAPIError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})


@app.get("/api/v1/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


app.include_router(auth.router)
app.include_router(system.router)
app.include_router(staging.router)
app.include_router(tasks.router)
app.include_router(deb.router)
app.include_router(pypi.router)
app.include_router(uv.router)
app.include_router(conda.router)
app.include_router(docker.router)


def _mount_static_frontend() -> None:
    settings = get_settings()
    candidates = [
        settings.static_dir,
        Path(__file__).resolve().parent.parent / "static",
        Path(__file__).resolve().parent.parent.parent / "frontend" / "dist",
    ]
    static_root = next((p for p in candidates if p and p.exists() and (p / "index.html").exists()), None)
    if not static_root:
        return

    assets_dir = static_root / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        target = (static_root / full_path).resolve()
        if full_path and target.is_relative_to(static_root.resolve()) and target.is_file():
            return FileResponse(target)
        return FileResponse(static_root / "index.html")


_mount_static_frontend()
