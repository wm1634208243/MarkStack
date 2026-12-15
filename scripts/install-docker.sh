#!/usr/bin/env bash
# 拉取已发布的 MarkStack 镜像并启动。不在本机构建，也不写入默认密码。
# 默认同时启动升级助手。应用容器不挂载 Docker 套接字，数据卷不会删除。
set -euo pipefail

IMAGE="${MARKSTACK_IMAGE:-ghcr.io/wm1634208243/markstack:latest}"
NAME="${MARKSTACK_NAME:-markstack}"
PORT="${MARKSTACK_PORT:-8787}"
VOLUME="${MARKSTACK_VOLUME:-markstack-data}"
HELPER_NAME="${NAME}-upgrade-helper"

if ! command -v docker >/dev/null 2>&1; then
  echo "未找到 Docker。请先安装 Docker Engine：https://docs.docker.com/engine/install/"
  exit 1
fi

case "${MARKSTACK_UPGRADE_HELPER:-1}" in
  0|false|no|off) ENABLE_HELPER=0 ;;
  *) ENABLE_HELPER=1 ;;
esac

if [[ -n "${HOME:-}" ]]; then
  STATE="${HOME}/.markstack"
else
  STATE="${PWD:-.}/.markstack"
fi
DATA_HOST="${MARKSTACK_DATA_DIR:-${PWD:-.}/markstack-data}"
mkdir -p "${STATE}" "${DATA_HOST}"
chmod 700 "${STATE}" "${DATA_HOST}" || true

echo "正在拉取 ${IMAGE}"
docker pull "${IMAGE}"

if docker ps --format '{{.Names}}' | grep -qx "${NAME}"; then
  docker stop "${NAME}" >/dev/null
fi
if [[ -z "$(ls -A "${DATA_HOST}")" && -n "${HOME:-}" && -d "${HOME}/.markstack-data" && -n "$(ls -A "${HOME}/.markstack-data" 2>/dev/null || true)" ]]; then
  cp -a "${HOME}/.markstack-data"/. "${DATA_HOST}"/
  chmod 700 "${DATA_HOST}" || true
  if [[ -f "${DATA_HOST}/initial-password.txt" ]]; then
    chmod 600 "${DATA_HOST}/initial-password.txt" || true
  fi
elif [[ -z "$(ls -A "${DATA_HOST}")" ]] && docker volume inspect "${VOLUME}" >/dev/null 2>&1; then
  docker run --rm \
    -v "${VOLUME}:/old:ro" \
    -v "${DATA_HOST}:/data" \
    --entrypoint sh \
    "${IMAGE}" \
    -c 'set -eu; if [ -n "$(ls -A /old 2>/dev/null || true)" ]; then cp -a /old/. /data/; chmod 700 /data; fi; if [ -f /data/initial-password.txt ]; then chmod 600 /data/initial-password.txt; fi'
fi

APP_MOUNTS=(-v "${DATA_HOST}:/data")
if [[ "${ENABLE_HELPER}" == "1" ]]; then
  if [[ -f "${STATE}/upgrade-helper.pid" ]]; then
    old_pid="$(cat "${STATE}/upgrade-helper.pid" 2>/dev/null || true)"
    if [[ -n "${old_pid}" ]] && kill -0 "${old_pid}" 2>/dev/null; then
      kill "${old_pid}" 2>/dev/null || true
      sleep 0.2
    fi
    rm -f "${STATE}/upgrade-helper.pid"
  fi
  if ! docker run --rm --entrypoint python3 "${IMAGE}" -c 'import pathlib,sys; sys.exit(0 if pathlib.Path("/app/scripts/upgrade-helper.py").is_file() else 1)'; then
    echo "当前镜像还没有网页升级助手。请等 ghcr.io/wm1634208243/markstack:latest 发布完成后再安装。"
    exit 1
  fi
  DOCKER_SOCK="${MARKSTACK_DOCKER_SOCK:-}"
  if [[ -z "${DOCKER_SOCK}" && "${DOCKER_HOST:-}" == unix://* ]]; then
    DOCKER_SOCK="${DOCKER_HOST#unix://}"
  fi
  if [[ -z "${DOCKER_SOCK}" || ! -S "${DOCKER_SOCK}" ]]; then
    if [[ -S /var/run/docker.sock ]]; then
      DOCKER_SOCK=/var/run/docker.sock
    elif [[ -S /run/docker.sock ]]; then
      DOCKER_SOCK=/run/docker.sock
    else
      echo "找不到 Docker 套接字，无法启动网页升级助手。"
      exit 1
    fi
  fi
  docker rm -f "${HELPER_NAME}" >/dev/null 2>&1 || true
  rm -f "${STATE}/upgrade.sock"
  docker run -d \
    --name "${HELPER_NAME}" \
    --restart unless-stopped \
    --label markstack.role=upgrade-helper \
    -v "${DOCKER_SOCK}:/var/run/docker.sock" \
    -v "${STATE}:/run/markstack" \
    -e MARKSTACK_UPGRADE_SOCKET=/run/markstack/upgrade.sock \
    -e MARKSTACK_UPGRADE_TOKEN_FILE=/run/markstack/upgrade.token \
    -e MARKSTACK_IMAGE="${IMAGE}" \
    -e MARKSTACK_NAME="${NAME}" \
    --entrypoint python3 \
    "${IMAGE}" /app/scripts/upgrade-helper.py >/dev/null
  ready=0
  for _ in $(seq 1 50); do
    if [[ -S "${STATE}/upgrade.sock" ]]; then
      ready=1
      break
    fi
    sleep 0.2
  done
  if [[ "${ready}" != "1" ]]; then
    echo "升级助手没有开始监听。日志："
    docker logs "${HELPER_NAME}" || true
    exit 1
  fi
  APP_MOUNTS+=(-v "${STATE}:/run/markstack")
else
  docker rm -f "${HELPER_NAME}" >/dev/null 2>&1 || true
fi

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
  "${APP_MOUNTS[@]}" \
  "${IMAGE}" >/dev/null

echo
echo "MarkStack 已启动： http://127.0.0.1:${PORT}"
echo
echo "这是单用户服务。第一次启动会生成随机初始密码，只打印一次。"
echo "查看方式："
echo "  docker logs ${NAME}"
echo "找到「初次密码：」那一行。如果日志已经滚掉，并且你还没有改过密码："
echo "  cat ${DATA_HOST}/initial-password.txt"
echo "登录后请立刻在「设置」里修改密码。修改成功后，这个文件会被删除。"
echo
echo "数据目录： ${DATA_HOST} （相对当前目录是 ./markstack-data，权限 700）"
echo "如果 ~/.markstack-data 或 Docker 卷 ${VOLUME} 里已有数据，只在这个目录还是空的时候复制一次。原来的目录和卷都不会删除。"
echo "停止： docker stop ${NAME}"
if [[ "${ENABLE_HELPER}" == "1" ]]; then
  echo "更新： 重新运行这一条安装命令，或登录后打开「设置 → 升级」。数据目录会保留。"
  echo "网页升级已启用。助手容器是 ${HELPER_NAME}，Docker 套接字没有挂进应用容器。"
  echo "令牌在 ${HOME}/.markstack/upgrade.token，权限 600，没有写入仓库。"
else
  echo "更新： 重新运行这一条安装命令。数据卷会保留。网页升级助手这次没有启动。"
fi
