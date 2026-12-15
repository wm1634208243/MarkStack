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

HELPER_ARGS=()
if [[ "${MARKSTACK_UPGRADE_HELPER:-}" == "1" ]]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "启用网页升级需要 python3。"
    exit 1
  fi
  STATE="${HOME}/.markstack"
  mkdir -p "${STATE}"
  chmod 700 "${STATE}"
  TOKEN_FILE="${STATE}/upgrade.token"
  if [[ ! -s "${TOKEN_FILE}" ]]; then
    python3 -c 'import secrets; print(secrets.token_hex(32), end="")' > "${TOKEN_FILE}"
  fi
  chmod 600 "${TOKEN_FILE}"
  TOKEN="$(cat "${TOKEN_FILE}")"
  SOCK="${STATE}/upgrade.sock"
  HELPER_URL="${MARKSTACK_HELPER_URL:-https://raw.githubusercontent.com/wm1634208243/MarkStack/main/scripts/upgrade-helper.py}"
  if [[ -f "$(dirname "$0")/upgrade-helper.py" ]]; then
    cp "$(dirname "$0")/upgrade-helper.py" "${STATE}/upgrade-helper.py"
  else
    curl -fsSL "${HELPER_URL}" -o "${STATE}/upgrade-helper.py"
  fi
  if [[ -f "${STATE}/upgrade-helper.pid" ]] && kill -0 "$(cat "${STATE}/upgrade-helper.pid")" 2>/dev/null; then
    :
  else
    rm -f "${SOCK}"
    MARKSTACK_UPGRADE_TOKEN="${TOKEN}" MARKSTACK_UPGRADE_SOCKET="${SOCK}" MARKSTACK_IMAGE="${IMAGE}" MARKSTACK_NAME="${NAME}" \
      python3 "${STATE}/upgrade-helper.py" >> "${STATE}/upgrade-helper.log" 2>&1 &
    echo $! > "${STATE}/upgrade-helper.pid"
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [[ -S "${SOCK}" ]] && break
      sleep 0.2
    done
  fi
  if [[ ! -S "${SOCK}" ]]; then
    echo "升级助手没有开始监听。日志：${STATE}/upgrade-helper.log"
    exit 1
  fi
  HELPER_ARGS=(-e "MARKSTACK_UPGRADE_TOKEN=${TOKEN}" -v "${SOCK}:/run/markstack/upgrade.sock")
  echo "网页升级助手已启用。令牌只在 ${TOKEN_FILE}，没有写入仓库。"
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
  "${HELPER_ARGS[@]}" \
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
echo "更新： 重新运行这一条安装命令，或在网页「设置」里查看升级。数据卷会保留。"
echo "让网页里的按钮直接升级（可选，默认关闭）： MARKSTACK_UPGRADE_HELPER=1 再运行安装命令。"
