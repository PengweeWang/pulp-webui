# Pulp Offline WebUI

面向内网/离线环境的 [Pulp](https://pulpproject.org/) 网页管理控制台，统一覆盖 **Ubuntu APT (`pulp_deb`)**、**PyPI (`pulp_python`)**、**uv Python (`pulp_file`)**、**Conda 频道 (`pulp_file`)** 与 **Docker 镜像 (`pulp_container`)** 五类离线制品源的导入、校验、发布、版本回滚与客户端配置生成。

完整部署与各软件源操作手册请直接阅读：**[docs/USER-GUIDE.md](docs/USER-GUIDE.md)**。

## 快速开始

1. 准备目录并按需修改 [docker-compose.webui.yml](docker-compose.webui.yml) 中的 `WEBUI_PULP_URL`、`WEBUI_PULP_PUBLIC_URL` 与 `WEBUI_PULP_PASSWORD`：

```sh
mkdir -p import webui-data
docker compose -f docker-compose.webui.yml up -d --build
```

2. 浏览器访问 `http://<宿主机IP>:8088`，使用管理员密码登录（未单独设置 `WEBUI_ADMIN_PASSWORD` 时默认复用 `WEBUI_PULP_PASSWORD`）。
3. 如需在联网机打包好离线镜像后导入内网部署，执行：

```sh
bash scripts/export-offline-image.sh              # 当前主机架构
# bash scripts/export-offline-image.sh linux/arm64  # 指定 arm64
```

生成 `pulp-webui-offline.tar` 后在内网机器执行 `docker load -i pulp-webui-offline.tar` 启动即可。

## 本地开发与测试

```sh
# 后端单元测试
cd backend && uv sync && uv run pytest tests/test_inspectors.py -v

# 后端集成测试（需本地运行 Pulp 实例，默认探测 http://127.0.0.1:18086）
cd backend && uv run pytest tests/test_e2e_pulp.py -v

# 前端构建
cd frontend && pnpm install && pnpm build
```
