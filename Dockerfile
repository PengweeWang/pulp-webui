# Stage 1: Build offline frontend bundle (no external runtime dependencies)
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS frontend-builder
ARG TARGETARCH
WORKDIR /build/frontend
RUN apt-get update && apt-get install -y --no-install-recommends curl xz-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && ARCH="$(uname -m)" \
    && case "$ARCH" in x86_64) NODE_ARCH=x64 ;; aarch64|arm64) NODE_ARCH=arm64 ;; *) NODE_ARCH="${TARGETARCH:-x64}" ;; esac \
    && curl -fsSL "https://nodejs.org/dist/v22.14.0/node-v22.14.0-linux-${NODE_ARCH}.tar.xz" | tar -xJ -C /usr/local --strip-components=1 \
    && npm install -g pnpm@12.5.1
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

# Stage 2: Runtime Python + FastAPI + skopeo + py-rattler + static UI
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    skopeo \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

COPY backend/pyproject.toml backend/uv.lock ./
RUN UV_HTTP_TIMEOUT=300 uv sync --frozen --no-dev --no-install-project

COPY backend/app ./app
COPY --from=frontend-builder /build/frontend/dist ./static

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    WEBUI_IMPORT_DIR=/import \
    WEBUI_DATA_DIR=/data \
    WEBUI_STATIC_DIR=/app/static

RUN mkdir -p /import /data

EXPOSE 8088

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8088"]
