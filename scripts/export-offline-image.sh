#!/usr/bin/env bash
set -euo pipefail

# 构建并导出离线 Docker 镜像 tar，用于导入内网机器加载
# 用法:
#   bash scripts/export-offline-image.sh                 # 构建当前主机架构
#   bash scripts/export-offline-image.sh linux/arm64     # 交叉构建 arm64 (需 docker buildx + qemu)

PLATFORM="${1:-}"
IMAGE_TAG="${IMAGE_TAG:-pulp-webui:latest}"
OUT_TAR="${OUT_TAR:-pulp-webui-offline.tar}"

if [[ -n "$PLATFORM" ]]; then
  docker buildx build --platform "$PLATFORM" -t "$IMAGE_TAG" --load .
else
  docker build -t "$IMAGE_TAG" .
fi

docker save -o "$OUT_TAR" "$IMAGE_TAG"
ls -lh "$OUT_TAR"
echo "导出完成: $OUT_TAR (内网加载命令: docker load -i $OUT_TAR)"
