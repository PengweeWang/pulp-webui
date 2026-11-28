## 启动

把整个目录复制到目标机器后，一条命令完成初始化（创建持久化子目录 + settings.py 归位到 settings/ + 自动探测本机 IP 写入 `_HOST`）：

```sh
bash setup.sh        # 自动探测失败或想指定时: bash setup.sh 192.168.10.100
docker compose up -d
```

初始化 admin 密码并配置 CLI（后续 apt/pypi/docker 章节都依赖它）：

```sh
docker exec -it pulp pulpcore-manager reset-admin-password --password YourStrongPassword

pip install "pulp-cli[pygments]"   # 需要 deb 子命令时: uv tool install --with pulp-cli-deb pulp-cli (file/python/rpm/container 命令已内置, 无 pulp-cli-container 包)
pulp config create --base-url http://172.29.154.57:8086 --username admin --password YourStrongPassword --overwrite
pulp status   # 输出包含 deb、python、container 插件版本即就绪
```

## apt（pulp_deb）

流程：建仓库（Repository）→ 绑定路径（Distribution）→ 上传 .deb（Content）→ 刷新索引（Publication）。
Pulp 自动识别 .deb 的架构（amd64/arm64），但**不能识别 Ubuntu 版本**，按系统版本分库即可，双架构包混传同一仓库。

```sh
# 1. 建仓库（按系统版本，例：24.04=noble、22.04=jammy）
pulp deb repository create --name ubuntu-2404

# 2. 绑定访问路径（一次性，暴露为 /pulp/content/ubuntu-2404/）
pulp deb distribution create --name ubuntu-2404 --base-path ubuntu-2404 --repository ubuntu-2404

# 3. 上传软件包（--distribution 为系统代号，--component 通常为 main）
pulp deb content upload --file ./nginx_1.24.0-2ubuntu7_amd64.deb \
  --repository ubuntu-2404 --distribution noble --component main

# 批量上传整个目录
for deb in ~/debs-2404/*.deb; do
  pulp deb content upload --file "$deb" --repository ubuntu-2404 --distribution noble --component main
done

# 4. 刷新索引（最易遗漏！每次传新包后必须重新执行，否则客户端 apt update 找不到包）
pulp deb publication create --repository ubuntu-2404
```

验证：

```sh
curl -I http://172.29.154.57:8086/pulp/content/ubuntu-2404/dists/noble/Release   # 200 OK 即可用
```

内网客户端配置（/etc/apt/sources.list.d/pulp.list）：

```
deb http://172.29.154.57:8086/pulp/content/ubuntu-2404 noble main
```

日常运维：

```sh
# 查询源里有没有某个包
pulp deb content list --repository ubuntu-2404 --package curl

# 传错了包回滚：仓库每次变更生成递增版本，删掉出错版本再重新发布
pulp deb repository version list --repository ubuntu-2404
pulp deb repository version delete --repository ubuntu-2404 --version 3
pulp deb publication create --repository ubuntu-2404

# 彻底释放已删除包的磁盘空间（孤儿清理）
pulp orphan cleanup --protection-time 0
```

## pypi（pulp_python）

端点速查（仓库以 `local` 为例）：

| 用途 | 地址 |
|---|---|
| pulp-cli 管理 | `http://172.29.154.57:8086`（配置在 `~/.config/pulp/cli.toml`） |
| twine 上传 | `http://172.29.154.57:8086/pypi/local/legacy/`（必须带 `/legacy/`） |
| pip/uv 拉取索引 | `http://172.29.154.57:8086/pypi/local/simple/`（HTTP 需 trusted-host） |

初始化（一次性）。关键是 `--allow-uploads` 开启 twine 推送；pulp_python **无需手动 Publication**，入库即生效：

```sh
pulp python repository create --name local
pulp python distribution create --name local --base-path local --repository local --allow-uploads
```

上传离线包。铁律：**严禁破坏标准文件名**（`包名-版本-py3-none-any.whl` 五段式标签 / `包名-版本.tar.gz`），经网闸中转被改名的包须先依据包内 METADATA 还原文件名再上传：

```sh
# 方式 A：twine 整目录推送（推荐，--skip-existing 增量追加）
twine upload --skip-existing \
  --repository-url http://172.29.154.57:8086/pypi/local/legacy/ \
  -u admin -p YourStrongPassword ./offline_packages/*

# 方式 B：pulp-cli 逐个入库（适合脚本）
SHA256=$(sha256sum "$FILE" | awk '{print $1}')
pulp python content create --relative-path "$CANONICAL_NAME" --file "$FILE"
pulp python repository content add --repository local --sha256 "$SHA256"
```

查询、下架与清理：

```sh
# 列出仓库内所有包
pulp python repository content list --repository local | jq -r '.[].filename'
# 按包名过滤
pulp python repository content list --repository local --name requests
# 下架（仅从仓库版本解绑，不删磁盘文件）
pulp python repository content remove --repository local --filename "bad_pkg-1.0.0-py3-none-any.whl"
# 释放磁盘
pulp orphan cleanup --protection-time 0
```

内网客户端配置：

```sh
# pip（~/.config/pip/pip.conf 或 /etc/pip.conf）
# [global]
# index-url = http://172.29.154.57:8086/pypi/local/simple/
# trusted-host = 172.29.154.57
# timeout = 60
pip install requests --dry-run --ignore-installed   # 无副作用验证

# uv（~/.bashrc）
export UV_DEFAULT_INDEX="http://172.29.154.57:8086/pypi/local/simple/"
export UV_INSECURE_HOST="172.29.154.57"
```

## docker（pulp_container）

pulp_container 本身就是标准 Docker Registry V2。与 apt/pypi 不同：**不需要先建仓库/手动 Publication**，`docker push` 后自动创建 Repository、Distribution 和标签，推完即可 pull。不能直接上传 `docker save` 的 .tar，必须走 Registry 协议。

前置：所有需要 push/pull 的机器配置 HTTP 仓库白名单（本环境 `TOKEN_AUTH_DISABLED = True`，HTTP 直连）：

```sh
sudo tee /etc/docker/daemon.json <<'EOF'
{
  "insecure-registries": ["172.29.154.57:8086"]
}
EOF
sudo systemctl reload docker
docker info | grep -A 3 "Insecure Registries"   # 确认生效

# 确认 CLI 有 container 子命令（内置，无需额外插件包）
pulp container --help
```

导入离线 .tar 镜像（二选一）：

```sh
# 方式 A：装有 Docker —— load + tag + push
docker login 172.29.154.57:8086 -u admin -p YourStrongPassword
docker load -i ./nginx-1.27.tar
docker tag nginx:1.27 172.29.154.57:8086/library/nginx:1.27
docker push 172.29.154.57:8086/library/nginx:1.27

# 方式 B：无 Docker Daemon —— skopeo 流式推送（推荐批量脚本）
skopeo copy --dest-tls-verify=false --dest-creds admin:YourStrongPassword \
  docker-archive:./nginx-1.27.tar \
  docker://172.29.154.57:8086/library/nginx:1.27
```

镜像仓库管理与权限：

```sh
# 列出镜像仓库与访问路径
pulp container repository list | jq -r '.[].name'
pulp container distribution list | jq -r '.[].base_path'
# 查看某仓库所有 Tag
pulp container repository content list --repository library/nginx --type tag | jq -r '.[].name'
# 设为私有（须登录才能 pull）/ 恢复匿名拉取
pulp container distribution update --name library/nginx --private
pulp container distribution update --name library/nginx --public
# 删除废弃 Tag / 删除整个仓库并释放 Blob 空间
pulp container repository tag-remove --repository library/nginx --tag 1.27
pulp container distribution destroy --name library/nginx
pulp container repository destroy --name library/nginx
pulp orphan cleanup --protection-time 0
```

内网客户端拉取验证：

```sh
docker pull 172.29.154.57:8086/library/nginx:1.27
docker images 172.29.154.57:8086/library/nginx
# 兼容 compose 里的短镜像名时：docker tag 172.29.154.57:8086/library/nginx:1.27 nginx:1.27
```

## uv / conda 离线 Python 源

用 pulp_file 托管 uv 的 Python 解释器镜像（`UV_PYTHON_INSTALL_MIRROR`）和 conda 频道（静态 repodata 目录树），
提供任意几个 Python 版本给内网机器，详见 [PYTHON-OFFLINE.md](PYTHON-OFFLINE.md)。配套脚本：
`upload-tree.sh`（目录树整传 pulp_file）、`sort-conda-pkgs.py`（conda 包按 subdir 分拣）。




