#!/usr/bin/env bash
# 在本机用 Docker Compose 启动 MarkStack。不会写入默认密码。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "未找到 Docker。请先安装 Docker Engine：https://docs.docker.com/engine/install/"
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  compose() { docker compose "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then
  compose() { docker-compose "$@"; }
else
  echo "未找到 Docker Compose。请安装 Docker Compose v2（docker compose）或 docker-compose。"
  exit 1
fi

mkdir -p "${ROOT}/markstack-data"
chmod 700 "${ROOT}/markstack-data" || true
if [[ -n "${HOME:-}" ]]; then
  mkdir -p "${HOME}/.markstack"
  chmod 700 "${HOME}/.markstack" || true
fi

echo "正在拉取并启动 MarkStack…"
compose pull
compose up -d

echo
echo "MarkStack 已启动： http://127.0.0.1:8787"
echo
echo "这是单用户服务。第一次启动会生成随机初始密码，只打印一次。"
echo "查看方式："
echo "  docker compose logs markstack"
echo "找到「初次密码：」那一行。如果日志已经滚掉，并且你还没有改过密码："
echo "  cat ./markstack-data/initial-password.txt"
echo "登录后请立刻在「设置」里修改密码。修改成功后，这个文件会被删除。"
echo
echo "数据目录： ./markstack-data （就在这个 Compose 文件旁边）"
echo "如果 ~/.markstack-data 或旧的命名卷里已有数据，只在这个目录还是空的时候复制一次。原来的目录和卷都还在。"
echo "停止： docker compose stop"
echo "登录并修改初始密码后，打开「设置 → 升级」可以拉取已发布镜像并重建容器。数据目录会保留。"
echo "备份数据卷见 README 的「备份与恢复」。"
