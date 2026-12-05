# Pulp Offline WebUI (`pulp-webui` & `pulp-one`)

面向内网/离线环境的 [Pulp](https://pulpproject.org/) 网页管理控制台，统一覆盖 **Ubuntu APT**、**PyPI**、**uv Python 镜像**、**Conda 频道** 与 **OCI / Docker 容器镜像** 五类离线制品源的导入（含 `.zip` 自动解压）、校验、发布、版本回滚与客户端配置生成。

提供两种开箱即用的双架构（`linux/amd64` / `linux/arm64`）容器镜像：
- **`ghcr.io/pengweewang/pulp-one:latest`**：单端口一体化镜像（内置 Pulp 本体 + Web 控制台），零配置启动并在网页端首次引导设置管理员密码。
- **`ghcr.io/pengweewang/pulp-webui:latest`**：轻量旁挂管理容器，用于对接内网已运行的独立 Pulp 服务。

完整部署与各软件源操作手册请阅读 **[docs/USER-GUIDE.md](docs/USER-GUIDE.md)**。

---

## 快速开始

### 方式一：单端口一体化镜像 `pulp-one`（推荐新部署）

无需预先配置 `WEBUI_PULP_URL`、`WEBUI_PULP_PUBLIC_URL` 或密码，直接启动即可（参考 [docker-compose.pulp-one.yml](docker-compose.pulp-one.yml)）：

```sh
docker compose -f docker-compose.pulp-one.yml up -d
```

1. 浏览器访问 **`http://<宿主机IP>:8086/webui/`**，首次打开会自动提示设置 `admin` 管理员密码。
2. 客户端使用同一 `8086` 端口访问各软件源（如 `/pulp/content/...`、`/pypi/...`、`docker pull <IP>:8086/...`）。
3. 正式多机内网环境建议设置 `-e PULP_CONTENT_ORIGIN=http://<服务器IP>:8086`，确保 `pip`/`docker` 重定向地址指向客户端可达地址。

### 方式二：旁挂已有 Pulp 服务 `pulp-webui`

按需修改 [docker-compose.webui.yml](docker-compose.webui.yml) 中的 `WEBUI_PULP_URL` 与账号配置后启动：

```sh
mkdir -p import webui-data
docker compose -f docker-compose.webui.yml up -d --build
```

浏览器访问 `http://<宿主机IP>:8088`。若未预设 `WEBUI_PULP_PASSWORD`，首次打开网页会提示输入已有 Pulp `admin` 密码完成校验绑定。

### 离线打包导出（断网环境交付）

```sh
bash scripts/export-offline-image.sh              # 构建并导出当前主机架构 tar
# bash scripts/export-offline-image.sh linux/arm64  # 指定 arm64 交叉导出
```

生成 `.tar` 后在内网执行 `docker load -i <tar文件>` 导入即可（也可在联网机直接 `docker pull --platform linux/arm64 ghcr.io/pengweewang/pulp-one:latest` 后 `docker save`）。

---

## 本地开发与测试

```sh
# 后端单元测试（8 项核心检验与鉴权初始化测试）
cd backend && uv sync && uv run pytest tests/test_inspectors.py -v

# 后端 live Pulp 集成测试（需本地运行 Pulp，默认探测 http://127.0.0.1:18086）
cd backend && uv run pytest tests/test_e2e_pulp.py -v

# 前端类型检查与离线构建
cd frontend && pnpm install && npx tsc --noEmit && pnpm build
```
