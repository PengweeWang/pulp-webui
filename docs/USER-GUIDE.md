# Pulp Offline WebUI 使用指南

本文档面向内网/离线环境下的运维与开发人员，完整说明 **Pulp Offline WebUI** 的部署接入、五类离线软件源（Ubuntu APT、PyPI、uv Python、Conda 频道、Docker 镜像）的导入维护流程，以及内网客户端的对应配置与故障排查方法。

---

## 目录

1. [系统定位与核心特性](#一-系统定位与核心特性)
2. [环境部署与离线交付](#二-环境部署与离线交付)
3. [控制台基础操作](#三-控制台基础操作)
4. [Ubuntu APT 仓库管理 (pulp_deb)](#四-ubuntu-apt-仓库管理-pulp_deb)
5. [PyPI 源管理 (pulp_python)](#五-pypi-源管理-pulp_python)
6. [uv Python 解释器镜像 (pulp_file)](#六-uv-python-解释器镜像-pulp_file)
7. [Conda 离线频道管理 (pulp_file)](#七-conda-离线频道管理-pulp_file)
8. [Docker 镜像仓库管理 (pulp_container)](#八-docker-镜像仓库管理-pulp_container)
9. [维护、磁盘回收与常见问题排查](#九-维护磁盘回收与常见问题排查)

---

## 一、 系统定位与核心特性

本项目面向内网与离线场景提供两套交付镜像形态：**`pulp-one`（单端口一体化镜像，内置 Pulp 本体、PostgreSQL、Redis、Nginx 与 Web 控制台，支持零环境变量启动并在网页引导设置管理员密码）**，以及 **`pulp-webui`（轻量旁挂 sidecar 管理容器，用于接入已有 Pulp 3 服务）**，提供如下核心能力：

- **五大源统一管理**：覆盖 Ubuntu `.deb`（`pulp_deb`）、Python Wheel/Sdist（`pulp_python`）、uv Python 独立解释器（`pulp_file`）、Conda 离线频道（`pulp_file`）及 Docker 容器镜像（`pulp_container`）。
- **双通道大文件导入**：支持浏览器拖拽/文件夹上传（单文件超过 32 MiB 自动分片续传），也支持将数 GB 归档文件或整目录直接拷贝到宿主机中转目录（`/import`）后在网页端零拷贝扫描导入。
- **内网运维痛点自动化**：
  - **APT**：批量上传 `.deb` 后自动在结尾执行单次 `Publication` 发布，支持包名/架构分页检索与仓库历史版本一键回滚。
  - **PyPI**：默认支持 **Twine Legacy (`/legacy/`)** 兼容通道，即使经过网闸改名或文件名不规范的包也能直接上传；同时提供「自动还原 PEP 标准文件名」选项（从包内 `METADATA` / `WHEEL` / `PKG-INFO` 读取真实名称与版本），确保内网 `pip` / `uv` 正常解析安装，并支持 `.zip` 离线合集解压与 SHA256 去重。
  - **uv Python**：自动解析文件名中的构建 `<tag>` 并归位到 `<tag>/<filename>`（保留字面 `+` 号），支持导入 `uv` 清单展示「版本 × 架构」覆盖矩阵。
  - **Conda**：自动解析包内 `info/index.json` 的 `subdir` 分拣目录，服务端内置 `py-rattler` 在增删包或清空频道时自动重建 `repodata.json` 与 `channeldata.json`，并原子同步至 Pulp。
  - **Docker**：容器内置 `skopeo`，无需宿主机 Docker Daemon 即可解析 `docker save` 归档（支持单包多镜像）流式推送至 Pulp Registry V2，并支持 Tag / Untagged Manifest 治理与匿名/私有拉取权限切换。

---

## 二、 环境部署与离线交付

### 2.1 方式一：单端口一体化镜像 `pulp-one`（推荐新部署）

如果不希望分别维护 Pulp 与 WebUI 两个容器，可直接使用 **`ghcr.io/pengweewang/pulp-one:latest`**（支持 `linux/amd64` 与 `linux/arm64` 双架构）。该镜像在官方 `ghcr.io/pulp/pulp:latest`（自带 PostgreSQL、Redis、Nginx 与 `skopeo`）内通过 `s6-overlay` 集成 `pulp-webui` 独立虚拟环境，并默认配置：

- `WEBUI_PULP_URL=http://127.0.0.1:80`（容器内部直连，**可省略**）
- `WEBUI_PULP_PUBLIC_URL=auto`（自动跟随用户浏览器实际访问的 `origin`，**可省略**）
- `WEBUI_ALLINONE=true`、`WEBUI_IMPORT_DIR=/import`、`WEBUI_DATA_DIR=/data`
- 首次启动若未挂载 `/etc/pulp/settings.py`，会自动生成默认配置与随机 `SECRET_KEY`。

直接使用仓库自带的 [docker-compose.pulp-one.yml](../docker-compose.pulp-one.yml) 启动（仅映射单个 `8086:80` 端口）：

```sh
mkdir -p pulp/settings pulp/pulp_storage pulp/pgsql pulp/containers import webui-data
docker compose -f docker-compose.pulp-one.yml up -d
```

1. **Web 控制台入口**：浏览器打开 `http://<宿主机IP>:8086/webui/`。
2. **首次密码初始化**：若未预设 `WEBUI_PULP_PASSWORD` 或 `PULP_DEFAULT_ADMIN_PASSWORD`，页面会自动展示「首次启动 · 设置管理员密码」引导界面；提交后后端自动在 Pulp 数据库创建 `admin` 超级用户并将密码安全写入 `/data/.pulp_password`（设置完成后初始化接口立即永久锁定）。
3. **客户端源地址**：与控制台共用同一 `8086` 端口（如 `http://<宿主机IP>:8086/pulp/content/...`、`http://<宿主机IP>:8086/pypi/...`）。
4. **生产多机提示**：若面向局域网其他机器拉取 PyPI / Docker 包，建议在 `environment` 中补充 `PULP_CONTENT_ORIGIN: "http://<服务器实际内网IP>:8086"`，避免 Pulp 重定向响应指向 `127.0.0.1`。

---

### 2.2 方式二：旁挂对接已有 Pulp 服务 (`pulp-webui`)

如果内网已部署独立运行的 Pulp 3 服务，使用轻量旁挂镜像 `ghcr.io/pengweewang/pulp-webui:latest`，请确认 Pulp 满足以下条件：

1. 已启用核心插件：`deb`、`python`、`container`、`file`（登录 WebUI 后可在「接入文档 → 底层技术栈与架构」核对版本号）。
2. 在内网 HTTP 直连模式下，Pulp 的 `settings.py` 建议配置：
   ```python
   CONTENT_ORIGIN = "http://<Pulp宿主机IP>:8086"
   TOKEN_AUTH_DISABLED = True
   SECRET_KEY = "<随机强密钥>"
   ```
3. 已初始化 Pulp `admin` 账户密码（若尚未设置，可在 Pulp 容器内执行 `pulpcore-manager reset-admin-password --password <强密码>`）。

### 2.3 联网机导入/导出离线镜像

联网机可直接从 GHCR 拉取所需架构镜像并导出 tar 包，或使用本地构建脚本：

```sh
# 方式 A：直接从 GHCR 拉取并导出单架构离线包（推荐）
docker pull --platform linux/amd64 ghcr.io/pengweewang/pulp-one:latest
docker save -o pulp-one-amd64.tar ghcr.io/pengweewang/pulp-one:latest

# 方式 B：源码本地构建并导出 pulp-webui-offline.tar
bash scripts/export-offline-image.sh
# bash scripts/export-offline-image.sh linux/arm64
```

### 2.4 旁挂版 (`docker-compose.webui.yml`) 环境变量与启动

1. 加载离线镜像并准备持久化目录：

```sh
docker load -i pulp-webui-offline.tar
mkdir -p import webui-data
```

2. 按需调整 `docker-compose.webui.yml` 中的环境变量：

| 变量名 | 说明 | 示例值 |
|---|---|---|
| `WEBUI_PULP_URL` | WebUI 后端连接 Pulp 的内部地址（同 Compose 网络可直接写服务名；`pulp-one` 默认 `http://127.0.0.1:80`） | `http://172.29.154.57:8086` 或 `http://pulp:80` |
| `WEBUI_PULP_PUBLIC_URL` | 页面展示及「客户端配置」生成器使用的外部访问地址（设为 `auto` 自动跟随浏览器当前 `origin`；留空则自动读取 Pulp `CONTENT_ORIGIN`） | `http://172.29.154.57:8086` 或 `auto` |
| `WEBUI_PULP_USERNAME` | Pulp 管理员用户名（默认 `admin`） | `admin` |
| `WEBUI_PULP_PASSWORD` | Pulp 管理员密码（可留空，首次打开网页后自动引导设置或校验绑定并持久化至 `/data/.pulp_password`） | `YourStrongPassword` |
| `WEBUI_ADMIN_PASSWORD` | WebUI 网页登录密码（留空则默认复用 Pulp 管理员密码） | `WebUIAdminPass` |
| `WEBUI_SESSION_SECRET` | 会话签名密钥（可选，留空首次启动自动生成并持久化到 `/data/.session_secret`） | 随机字符串 |
| `WEBUI_IMPORT_DIR` | 容器内中转导入目录路径 | `/import` |
| `WEBUI_DATA_DIR` | 容器内数据目录（存放 SQLite 任务审计库、初始化凭据、Conda 频道缓存、uv 清单） | `/data` |

3. 启动容器：

```sh
docker compose -f docker-compose.webui.yml up -d
```

> 若希望与现有 Pulp 放在同一个 `docker-compose.yml` 中统一启停，只需将 `docker-compose.webui.yml` 的 `pulp-webui` 服务块合并到原有 Compose 文件的 `services:` 下即可。

---

## 三、 控制台基础操作

### 3.1 初始化、登录与工作台概览

1. 浏览器访问控制台地址（`pulp-one` 为 `http://<IP>:8086/webui/`，旁挂版 `pulp-webui` 为 `http://<IP>:8088`）。若首次部署未预设密码，按网页引导完成初始密码设置或绑定后即可自动进入平台；已初始化的实例直接输入管理员密码登录。
2. 登录后默认进入 **「工作台概览」** 页面，可以查看：
   - **服务健康度与各生态仓库统计**：节点连接状态、元数据服务状态，以及五类制品仓库数量与快捷入口。
   - **存储空间占比与垃圾清理**：已用/剩余磁盘容量进度条，以及右上角 **「存储垃圾清理」** 按钮。
   - **最近任务**：点击任意任务查看详情，或点击顶栏 **「后台任务」** 打开实时任务侧滑抽屉；需要核对底层 Pulp URL、插件版本与架构原理时，可进入 **「接入文档 → 底层技术栈与架构」**。

### 3.2 导入向导与双通道离线传输

在各制品仓库页面右上角点击导入按钮，会弹出统一导入向导：

1. **浏览器直接上传**：
   - 支持直接拖拽多个文件、点击「选择文件」或「选择整个文件夹」。
   - **APT / PyPI / uv Python / Conda** 均支持上传 `.zip` 离线包合集并在服务端自动解压、过滤系统垃圾文件、校验并自动导入（PyPI 单包 `.zip` 源码包会被智能识别并保留原样，不误解压）。
   - 单个文件超过 32 MiB 时，页面自动切换为 8 MiB 分片续传并实时反馈上传与解压阶段进度。
2. **服务器导入目录 (`/import`)**：
   - 当离线包体积很大（例如数 GB 的 Docker `.tar` 镜像）或已通过网闸/U盘/`scp` 将整套目录或 `.zip` 合集放入宿主机 `./import` 目录时，无需再通过浏览器传输。
   - 切换到「服务器导入目录」标签页，点击目录名称可逐层浏览、按关键字过滤，勾选文件、目录或 `.zip` 压缩包后直接解析入库。

### 3.3 后台任务、实时通知与客户端接入指南

- **后台任务与任务审计**：提交导入、索引重建或镜像推送后，页面自动打开「后台任务」抽屉（SSE 实时流），任务完成或失败时会弹出通知卡片；也可在左侧 **「任务与审计」** 页面按状态/制品类型筛选历史任务与审计记录。
- **客户端接入指南**：每个仓库工作区均内置 **「客户端接入指南」** 标签页，提供对应客户端配置文件或命令片段，支持一键复制与 **「测试连接」**（实时探测服务端点连通性）。

---

## 四、 Ubuntu APT 仓库管理 (pulp_deb)

### 4.1 离线包收集参考（联网机）

Pulp 会自动识别 `.deb` 包的架构（`amd64` / `arm64` / `all`），因此同一 Ubuntu 发行版下的双架构包可以混传至同一个仓库；**但 `.deb` 文件内部并不包含可靠的发行版归属元数据**，建议按系统版本分别建库与导出打包（例如 `ubuntu-2404` 对应 `noble`、`ubuntu-2204` 对应 `jammy`、`ubuntu-2004` 对应 `focal`、`ubuntu-1804` 对应 `bionic`，WebUI 会根据仓库名称自动预填上述代号）。

在联网机上可通过如下方式收集离线 `.deb`：

```sh
mkdir -p ~/debs-2404 && cd ~/debs-2404
apt-get download nginx curl jq
# 如需连同依赖一起下载，可结合 apt-cache depends 或容器内 apt download 收集
```

### 4.2 WebUI 操作步骤

1. **新建 APT 仓库**：
   - 在左侧导航进入 **「Ubuntu APT」**，点击工作区顶部 **「新建仓库」**。
   - 输入仓库名称（例如 `ubuntu-2404`）与访问路径 `base_path`（默认与仓库名一致），点击创建，后台将一次性创建好 Repository 与 Distribution。
2. **上传并入库 `.deb`**：
   - 在顶部仓库下拉框选中目标仓库，点击右上角 **「导入 .deb 包」** 打开向导弹窗。
   - 确认 **发行版代号 (`Codename`)**（已按仓库名自动推断为 `noble`、`jammy`、`focal`、`bionic`、`bookworm`、`bullseye` 等，也可手改）与 **仓库组件 (`Component`)**（默认 `main`）。
   - 通过「浏览器上传」或「服务器导入目录」选中 `.deb` 文件、目录或 `.zip` 合集包；校验全部通过后默认自动提交入库并触发单次索引发布（若取消勾选自动导入，也可在预览表核对后手动提交）。
3. **日常检索、下架与回滚**：
   - **「软件包清单」标签页**：支持按包名关键字与架构（`amd64`/`arm64`/`all`）检索及分页浏览（每页 50 条），勾选不需要的包点击 **「移除选中」**（移除后自动重新发布索引）。
   - **「版本历史与回滚」标签页**：若某次误传了错误的包，找到出错的递增版本号点击 **「删除此版本并回滚索引」** 即可回退（版本 `0` 为初始空版本不可删除）。

### 4.3 内网 Ubuntu 客户端配置

切换到 **「客户端接入指南」** 标签页，复制生成的配置写入内网机器 `/etc/apt/sources.list.d/offline-apt.list`（也可点击「测试连接」确认 `Release` 文件返回 HTTP 200）：

```text
deb [trusted=yes] http://<Pulp地址>:8086/pulp/content/ubuntu-2404 noble main
```

之后在内网机器执行 `sudo apt update` 即可安装。

---

## 五、 PyPI 源管理 (pulp_python)

### 5.1 离线包收集参考（联网机）

在联网机上使用 `pip download` 下载目标平台与 Python 版本所需的 wheel 或源码包：

```sh
mkdir -p ~/offline_packages
pip download -d ~/offline_packages \
  --python-version 3.12 \
  --platform manylinux2014_aarch64 \
  --only-binary=:all: \
  requests fastapi uvicorn
```

### 5.2 WebUI 操作步骤（Twine Legacy 兼容上传与网闸改名修复）

1. **新建 PyPI 仓库**：
   - 进入 **「PyPI 源」** 页面，点击工作区顶部 **「新建仓库」**，填写仓库名（如 `local`）与 `base_path` 后创建（后台自动开启 `allow_uploads`，原生启用 `/legacy/` 推送端点）。
2. **导入离线包（支持 `.whl` / `.tar.gz` / `.zip` 合集）**：
   - 点击右上角 **「导入 PyPI 包」** 打开向导弹窗，常规场景直接拖入包文件、目录或 `.zip` 离线包合集即可自动解压校验并入库。
   - 如有特殊定制需求，可展开底部的 **「高级导入选项」**：
     - **上传模式（默认 `兼容模式`）**：允许通过上传兼容端点收纳经网闸等工具改名的非规范文件；`严格模式` 则按 SHA256 直接调用内容接口去重入库。
     - **自动规范化文件名（默认开启，强烈推荐）**：从包内 `METADATA` / `WHEEL` / `PKG-INFO` 还原符合 PEP 427/625 规范的标准文件名，确保内网 `pip` / `uv` 正常解析依赖。
     - **自动跳过仓库内已存在包（默认开启）**：按 SHA256 与目标文件名在提交前自动去重。
3. **检索与下架**：在 **「软件包清单」** 标签页中支持按包名或文件名检索及分页浏览，勾选后点击 **「下架选中」** 即可移除。

### 5.3 内网客户端配置

切换到 **「客户端与 Twine 接入」** 标签页获取完整片段：

- **pip**（写入 `~/.config/pip/pip.conf` 或 `/etc/pip.conf`）：
  ```ini
  [global]
  index-url = http://<Pulp地址>:8086/pypi/local/simple/
  trusted-host = <Pulp主机IP>
  timeout = 60
  ```
- **uv 装包**（写入 `~/.bashrc`）：
  ```sh
  export UV_DEFAULT_INDEX="http://<Pulp地址>:8086/pypi/local/simple/"
  export UV_INSECURE_HOST="<Pulp主机IP>"
  ```
- **twine 命令行直接推送**（如需从内网机器 CLI 直接推送至 Pulp）：
  ```sh
  twine upload \
    --repository-url http://<Pulp地址>:8086/pypi/local/legacy/ \
    -u admin -p <Pulp密码> ./offline_packages/*
  ```
  > 注：新版 `twine` 客户端（6.x）对非官方 PyPI URL 传 `--skip-existing` 会报 `UnsupportedConfiguration` 错误，因此 CLI 命令无需加该参数；如需自动跳过已存在包，请直接通过 WebUI 导入。

---

## 六、 uv Python 解释器镜像 (pulp_file)

### 6.1 采集原理与准备工作

`uv` 工具将「Python 版本 → 构建 tag → 压缩包文件名」的映射固化在自身二进制内部。`UV_PYTHON_INSTALL_MIRROR` 只替换下载基地址，具体请求哪个 `<tag>` 目录与文件名由内网机器上的 `uv` 版本决定：

1. 在联网机上按内网目标机相同的 `uv` 版本探测下载链接与路径（假设内网使用 `uv 0.13.9`）：
   ```sh
   uvx uv@0.13.9 python install 3.12 -v 2>&1 | grep -oE "https://\S+" | head -1
   # 示例输出路径规律:
   # .../20261003/cpython-3.12.15%2B20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz
   ```
2. 按需下载各个 Python 版本与架构（如 `aarch64-unknown-linux-gnu`、`x86_64-unknown-linux-gnu`）的 `.tar.gz` 文件到联网机（若 URL 含 `%2B`，保存时本地文件名保留字面 `+` 号，如 `cpython-3.12.15+20261003-...tar.gz`）。
3. （可选）如果手头有对应版本的 `uv-*-download-metadata.json` 或 `manifest.txt`（每行 `<sha256> <tag>/<filename>`），可一并带入内网，用于网页端核对版本覆盖矩阵。

### 6.2 WebUI 操作步骤

1. **新建仓库**：进入 **「uv Python」** 页面，点击工作区顶部 **「新建仓库」**，默认推荐名称与 `base_path` 为 `uv-python`（仓库下拉框会优先置顶标记为 `[uv-python]` 的仓库）。
2. **（可选）导入清单核对矩阵**：点击右上角 **「导入目标清单」**，上传 `download-metadata.json` 或 `manifest.txt`，**「版本覆盖矩阵」** 标签页会逐行标明每个 Python 版本 × 架构处于 **已就绪 / 缺失 / SHA256 不一致**，并支持按状态筛选缺失项。
3. **增量上传解释器包**：
   - 点击右上角 **「增量上传解释器」** 打开向导弹窗，将下载好的 `.tar.gz` / `.tar.zst` 文件（无需手工新建 `<tag>/` 文件夹，也可直接选整个目录）通过浏览器上传或 `/import` 导入。
   - WebUI 会自动从文件名解析出 `<tag>`（并自动将 `%2B` 规范化为 `+`），在预览表中填入 `Pulp relative_path`（格式 `<tag>/<filename>`，允许手动修改）。
   - 点击 **「增量入库并发布」**：后台按 SHA256 对已有文件做秒传去重，仅上传新增/变更文件并生成单次 Publication。
4. **检索与移除文件**：切换到 **「托管文件树」** 标签页，可按路径过滤或勾选对应条目点击 **「移除选中」**，自动重新发布索引。

### 6.3 内网客户端配置

切换到 **「客户端接入」** 标签页，在内网机器设置环境变量（**注意末尾的 `/` 不可省略**）：

```sh
export UV_PYTHON_INSTALL_MIRROR="http://<Pulp地址>:8086/pulp/content/uv-python/"
uv python install 3.12
```

> 提示：若内网机器 `uv python install` 报 404，请对照报错信息中的 URL 路径，检查内网 `uv` 版本是否与采集时一致，并在 WebUI 补传对应 `<tag>/<filename>` 文件即可。

---

## 七、 Conda 离线频道管理 (pulp_file)

### 7.1 离线包收集参考（联网机）

Conda 频道由 `<subdir>/`（如 `linux-aarch64/`、`linux-64/`、`noarch/`）及对应的 `repodata.json` 构成。在联网机可通过 `CONDA_SUBDIR` 强制按目标架构解析并仅下载安装包：

```sh
CONDA_SUBDIR=linux-aarch64 conda create --download-only -n collect-312 python=3.12
CONDA_SUBDIR=linux-aarch64 conda create --download-only -n collect-310 python=3.10
# 离线包将落在 conda 的 pkgs 缓存目录中（如 ~/miniconda3/pkgs/*.conda 或 *.tar.bz2）
```

> 使用 WebUI 后，**无需**在联网机手工编写分拣脚本或预先生成 `repodata.json`，直接把下载下来的 `.conda` / `.tar.bz2` 文件（或整个 `pkgs` 目录）传入内网即可。

### 7.2 WebUI 操作步骤

1. **新建频道**：进入 **「Conda 频道」** 页面，点击工作区顶部 **「新建仓库」**，默认推荐名称与 `base_path` 为 `conda`。
2. **上传/导入并自动分拣建索引**：
   - 点击右上角 **「导入 Conda 包」** 打开向导弹窗，通过浏览器上传 `.conda` / `.tar.bz2` 文件，或将整个 `pkgs` 目录拷贝至宿主机 `./import` 后在「服务端中转目录」选中该目录。
   - 后端解析每个包内的 `info/index.json` 读取 `subdir`（如 `linux-aarch64`、`noarch`），在预览表中展示 **包名、版本、Build、目标 subdir、目标路径**。
   - 点击 **「自动分拣并重建索引发布」**。
   - 后台自动执行完整流水线：同步现有频道文件到本地工作缓存 (`/data/conda-cache`) → 按 `subdir` 归类新包 → 使用内置 `py-rattler` 重算各 `subdir` 的 `repodata.json`、`repodata.json.zst` 与根目录 `channeldata.json` → 与 Pulp 比对差异后提交**单次**仓库版本变更并发布 Publication。
3. **浏览、删包与频道维护**：
   - 在 **「频道包管理」** 标签页可通过顶部 `subdir` 筛选胶囊快速切换架构目录（如 `linux-aarch64` / `noarch`），支持按包名/文件名检索及分页浏览（每页 50 条）。
   - 勾选不需要的包点击 **「移除并重算索引」**，后台会自动从频道移除文件、重算索引并发布新版本。
   - 点击工作区顶部 **「重建索引」** 可强制全量重算 `repodata.json` 并与 Pulp 同步；如需彻底重置某个测试频道内所有软件包，可点击 **「清空频道」**（会清空缓存并发布空仓库版本，保留频道本身与 `.condarc` 地址）。

### 7.3 内网 Conda 客户端配置

切换到 **「客户端接入 (.condarc)」** 标签页，在内网机器写入 `~/.condarc`：

```yaml
channels:
  - http://<Pulp地址>:8086/pulp/content/conda
```

验证可用性：

```sh
conda search --override-channels -c http://<Pulp地址>:8086/pulp/content/conda python
conda create -n py312 --override-channels -c http://<Pulp地址>:8086/pulp/content/conda python=3.12
```

---

## 八、 Docker 镜像仓库管理 (pulp_container)

### 8.1 离线镜像导出（联网机）

`pulp_container` 提供标准 Docker Registry V2 接口。在联网机导出所需镜像归档（支持单包包含多个镜像）：

```sh
docker save -o nginx-1.27.tar nginx:1.27
# 或同时导出多个镜像，也可 gzip 压缩为 .tar.gz：
# docker save app1:v1 app2:v2 | gzip > bundle.tar.gz
```

### 8.2 WebUI 导入与推送步骤

1. 进入左侧 **「容器镜像」** 页面，点击右上角 **「导入镜像归档」** 打开向导弹窗。
2. 选中 `.tar` 或 `.tar.gz` 归档（体积较大时强烈建议先拷贝至宿主机 `./import`，再从「服务器导入目录 (`/import`)」选择）。
3. 解析归档后会列出内部包含的全部源镜像 Tag，并自动生成默认目标路径（例如 `nginx:1.27` 默认映射为 `library/nginx:1.27`）。
4. 按需修改 **目标镜像标签**（格式 `<namespace>/<repo>:<tag>`），点击 **「确认推送入库」** 即可流式写入容器仓库（无需宿主机安装 Docker Daemon，也无需手动建库）。

### 8.3 仓库权限、Tag 与 Manifest 管理

- **公开 / 私有切换**：在左侧仓库列表或右侧仓库标题栏切换 **「公开」/「私有」**，可实时控制匿名拉取权限（设为「私有」后，客户端需先 `docker login` 才可 `docker pull`）。
- **Tag 列表与一键复制 Pull**：在右侧 **「Tag 列表」** 标签页查看架构、Manifest Digest 与推送时间，支持一键复制 `docker pull` 命令与 Digest，或点击 **「移除 Tag」** 解绑标签。
- **Manifest 清单与未打标签治理**：切换到右侧 **「Manifest 清单」** 标签页，可自动识别多架构索引的「多架构子层」与真正悬空的「未打标签」层，支持移除悬空旧清单，随后可在「工作台概览」执行「存储垃圾清理」回收底层存储。
- **销毁仓库**：在右上角 **更多（`...`）** 菜单中选择删除仓库即可清理对应容器仓库。

### 8.4 内网 Docker 客户端配置

因为内网 Pulp 通常以 HTTP 协议提供服务，**所有需要拉取或推送镜像的内网节点**都需先配置 Docker 白名单：

1. 切换到具体仓库右侧 **「客户端接入」** 标签页，复制配置写入 `/etc/docker/daemon.json`（并可点击「连通性验证」探测 `/v2/` 接口；若仓库为「私有」，该页会自动附带 `docker login` 命令）：
   ```json
   {
     "insecure-registries": ["<Pulp地址>:8086"]
   }
   ```
2. 重载 Docker 并验证：
   ```sh
   sudo systemctl reload docker
   docker info | grep -A 3 "Insecure Registries"
   ```
3. 拉取镜像（如需兼容已有 `docker-compose.yml` 中的短镜像名，可补一条 `docker tag`）：
   ```sh
   docker pull <Pulp地址>:8086/library/nginx:1.27
   docker tag <Pulp地址>:8086/library/nginx:1.27 nginx:1.27
   ```

---

## 九、 维护、磁盘回收与常见问题排查

### 9.1 释放已删除包占用的磁盘空间

在 Pulp 中删除包、移除 Docker Tag 或回滚 APT 仓库版本时，仅是解除与最新仓库版本的绑定关系，底层 Blob/Artifact 文件不会立即从磁盘删除。

请定期进入 **「工作台概览」** 页面，点击右上角 **「存储垃圾清理」**，确认后即可物理回收所有不再被引用的残留文件与镜像层。

### 9.2 常见故障排查

| 现象 | 常见原因与解决办法 |
|---|---|
| 点击客户端接入片段「复制」提示失败 | 部分浏览器在非 HTTPS 的内网 IP 地址下会禁用 `navigator.clipboard`。WebUI 已内置降级复制方案，如仍被浏览器策略拦截，可直接在黑色代码块内选中文本按 `Ctrl+C` 复制。 |
| `.deb` 上传成功，但客户端 `apt update` 找不到新包 | 确认上传时填写的 `Codename`（如 `noble` / `jammy` / `focal` / `bionic`）与客户端 `offline-apt.list` 一致；若中间出现过失败任务，点击页面右上角 **「刷新索引」** 并用「客户端接入指南 → 测试连接」确认 `Release` 返回 200。 |
| 非规范命名的 PyPI `.whl` 上传后如何被 `pip` / `uv` 识别 | 导入 PyPI 包时在「高级导入选项」中默认开启了 `兼容模式` 与「自动规范化文件名」；如取消勾选并按原始非规范文件名入库，`pip` / `uv` 解析时会忽略不符合 PEP 427/625 命名规范的文件。下架该包并重新开启「自动规范化文件名」入库即可。 |
| 命令行执行 `twine upload --skip-existing` 报错 `UnsupportedConfiguration` | 新版 `twine` 不支持对非官方 PyPI URL 使用 `--skip-existing`。请改用不带该参数的 `twine upload` 命令，或在控制台导入弹窗保持开启「自动跳过仓库内已存在包」。 |
| `pip install` 报错提示 untrusted / HTTPS 错误 | 在 `pip.conf` 中补充 `trusted-host = <PulpIP>`；使用 `uv` 装包时需同时设置 `UV_INSECURE_HOST="<PulpIP>"`。 |
| `uv python install` 报 404 | 检查内网机器的 `uv` 版本是否与下载离线包时一致；确认环境变量 `UV_PYTHON_INSTALL_MIRROR` 末尾包含 `/`；确认上传到 `uv-python` 的文件名中保留了字面 `+` 号而非 `%2B`。 |
| `docker pull` 报 `server gave HTTP response to HTTPS client` | 客户端 `/etc/docker/daemon.json` 尚未添加 `"insecure-registries": ["<PulpIP>:8086"]` 或修改后未执行 `systemctl reload docker`。 |
| 大体积 `.tar` 或离线合集浏览器上传缓慢或超时 | 直接将文件拷贝到宿主机挂载的 `./import` 目录，在导入弹窗切换到 **「服务器导入目录」** 直接选中并解压导入，完全绕过浏览器传输。 |
