#!/usr/bin/env bash
# 拉取已发布的 MarkStack 镜像并启动。不在本机构建，也不写入默认密码。
set -euo pipefail

IMAGE="${MARKSTACK_IMAGE:-ghcr.io/wm1634208243/markstack:latest}"
NAME="${MARKSTACK_NAME:-markstack}"
PORT="${MARKSTACK_PORT:-8787}"
VOLUME="${MARKSTACK_VOLUME:-markstack-data}"

if ! command -v docker >/dev/null 2>&1; then
  echo "未找到 Docker。请先安装 Docker Engine：https://docs.docker.com/engine/install/"
  exit 1
fi

echo "正在拉取 ${IMAGE}"
docker pull "${IMAGE}"
docker volume create "${VOLUME}" >/dev/null

if docker ps -a --format '{{.Names}}' | grep -qx "${NAME}"; then
  docker rm -f "${NAME}" >/dev/null
fi

docker run -d \
  --name "${NAME}" \
  --restart unless-stopped \
  -p "${PORT}:8787" \
  -e PORT=8787 \
  -e DATA_DIR=/data \
  -e MARKSTACK_USERNAME=admin \
  -v "${VOLUME}:/data" \
  "${IMAGE}" >/dev/null

echo
echo "MarkStack 已启动： http://127.0.0.1:${PORT}"
echo
echo "这是单用户服务。第一次启动会生成随机初始密码，只打印一次。"
echo "查看方式："
echo "  docker logs ${NAME}"
echo "找到「初次密码：」那一行。如果日志已经滚掉，并且你还没有改过密码："
echo "  docker exec ${NAME} cat /data/initial-password.txt"
echo "登录后请立刻在「设置」里修改密码。修改成功后，这个文件会被删除。"
echo
echo "数据卷： ${VOLUME}"
echo "停止： docker stop ${NAME}"
echo "更新： 重新运行这一条安装命令。数据卷会保留。"
