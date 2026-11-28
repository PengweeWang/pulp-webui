# 用 Pulp File 搭建 uv / conda 离线 Python 源

## 原理：为什么 pulp_file 能承接

uv 的 Python 解释器下载和 conda 的频道都是**纯静态目录树**，没有任何动态 API：

- **uv**：从 python-build-standalone 的 GitHub Release 按固定路径下载 tar.gz，
  可用 `UV_PYTHON_INSTALL_MIRROR` 环境变量替换下载基地址。
- **conda**：频道 = `linux-aarch64/`、`noarch/` 等子目录 + 每个子目录一份 `repodata.json` 索引，
  conda 客户端只做静态 HTTP GET。

pulp_file 的每个文件单元由 `relative_path` 决定其在 `/pulp/content/<base-path>/` 下的 URL，
**支持嵌套子目录**（发布时自动创建目录层级），所以整棵目录树原样入仓即可。
顶层还会自动生成 `PULP_MANIFEST`（sha256/大小/路径清单）。

> 范围说明：uv 装包（`uv pip install`）的 wheel 源走已有的 pulp_python `local` 仓库
> （见主 README 的 pypi 章节），本文只解决 **Python 解释器** 与 **conda 频道**。

前置：目标机已按 `offline-pkgs/` 装好 uv/pulp-cli，且 `pulp config` 已配置。
通用上传脚本 `upload-tree.sh`（两阶段：逐文件 sha256 去重登记 → 单版本一次发布）。

---

## 一、uv Python 解释器镜像

### 1. 确定要镜像哪些文件（最关键的一步）

uv 把「Python 版本 → 构建 tag → 文件名」的映射**固化在自身二进制里**，
不同版本的 uv 对同一 `3.12` 可能指向不同的构建 tag / 补丁版本。
`UV_PYTHON_INSTALL_MIRROR` 只替换基地址，tag 和文件名仍由目标机的 uv 自己决定，
所以采集清单**必须按目标机的 uv 版本抓取**（本项目目标机是 uv 0.13.9）。
采集机不必换装 uv，用 `uvx` 按目标版本跑：

```sh
uvx uv@0.13.9 python install 3.12 -v 2>&1 | grep -oE "https://\S+" | head -1
# → .../releases/download/20261003/cpython-3.12.15%2B20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz
```

若镜像缺少目标机请求的文件，目标机会报 404 —— 按报错里的路径补传对应文件即可修复，无需重做。

路径规律：`<tag>/cpython-<版本>+<tag>-<triple>-install_only[-stripped].tar.gz`

- Ubuntu 24.04 **arm64** 的 triple 是 `aarch64-unknown-linux-gnu`，**x64** 是 `x86_64-unknown-linux-gnu`
- 新版 uv 请求的是 `install_only_stripped` 变体，文件名别抄错
- URL 里的 `%2B` 是 `+` 的转义，**本地文件名保留字面 `+`** 即可

本仓库已按 **uv 0.13.9** 的官方映射表（`uv-mirror/uv-0.13.9-download-metadata.json`）
采集好 3.8–3.13 双架构共 12 个文件（见 `offline-pkgs/uv-mirror/`，`uv-0.13.9-manifest.txt` 为清单，
sha256 均已对官方值校验），无需再手工抓取。**注意：镜像只覆盖 uv 0.13.9 所请求的构建，
内网机器请统一使用该版本 uv**（升级 uv 后需按新映射表补文件）。

对每个要提供的版本（3.10/3.11/3.12/3.13...）重复抓取，记下 `<tag>` 和完整文件名。

### 2. 下载到本地目录（保留 `<tag>` 子目录结构）

```sh
mkdir -p uv-mirror/20261003
curl -L -o "uv-mirror/20261003/cpython-3.12.15+20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz" \
  "https://github.com/astral-sh/python-build-standalone/releases/download/20261003/cpython-3.12.15+20261003-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz"
# GitHub 慢时可用公共镜像, 如 https://python-standalone.org/mirror/astral-sh/python-build-standalone/
```

### 3. 上传到 Pulp

```sh
bash upload-tree.sh uv-python uv-python ./uv-mirror
# 增量追加新版本时同样执行(不用 --fresh, 已有文件秒传去重)
```

### 4. 内网客户端配置

```sh
export UV_PYTHON_INSTALL_MIRROR="http://172.29.154.57:8086/pulp/content/uv-python/"   # 注意结尾的 /
uv python install 3.12        # 从内网镜像拉取, 不再访问 GitHub
```

验证：`curl -sI "http://172.29.154.57:8086/pulp/content/uv-python/20261003/"` 返回目录索引 200 即通。

---

## 二、conda 频道

### 1. 采集（联网机，装有 conda/mamba/miniforge）

用 `CONDA_SUBDIR` 强制按目标架构求解，即使采集机是 x86/Windows 也能下载 arm64 包：

```sh
CONDA_SUBDIR=linux-aarch64 conda create --download-only -n collect-312 python=3.12
CONDA_SUBDIR=linux-aarch64 conda create --download-only -n collect-310 python=3.10
# ...每个需要的版本各跑一次, 包落在 pkgs 缓存(如 ~/miniconda3/pkgs)
```

### 2. 分拣到频道目录结构

包文件名不含平台信息，读包内 `info/index.json` 的 `subdir` 字段分拣：

```sh
python sort_conda_pkgs.py ~/miniconda3/pkgs mychannel
# 生成: mychannel/linux-aarch64/*.conda  和  mychannel/noarch/*.conda
```

### 3. 生成频道索引（repodata.json）

```sh
pip install conda-index        # 轻量工具, 不需要完整 conda-build
conda-index mychannel          # 必须在频道根目录执行, 不能在子目录里
# 生成 mychannel/<subdir>/repodata.json + mychannel/channeldata.json
```

> 注意：每次向频道增删包后都要重新 `conda-index`，再整树重传（`--fresh`）。

### 4. 上传到 Pulp

```sh
bash upload-tree.sh conda conda ./mychannel --fresh   # repodata 重建后整树替换
```

### 5. 内网客户端配置（~/.condarc）

```yaml
channels:
  - http://172.29.154.57:8086/pulp/content/conda
```

验证：

```sh
conda search --override-channels -c http://172.29.154.57:8086/pulp/content/conda python
conda create -n py312 --override-channels -c http://172.29.154.57:8086/pulp/content/conda python=3.12
```

---

## 三、维护

| 场景 | 操作 |
|---|---|
| uv 增加新 Python 版本 | 追加 `<tag>/` 文件后重跑 `upload-tree.sh uv-python uv-python ./uv-mirror`（增量） |
| conda 增删包 | 重新采集 + `conda-index` + `upload-tree.sh ... --fresh` |
| 清理磁盘 | 删除旧仓库版本后 `pulp orphan cleanup --protection-time 0`（同主 README） |

两个源的本质区别：uv 镜像是**只追加**的静态 tar.gz 树；conda 频道因 repodata 需重建，走**整树替换**。
