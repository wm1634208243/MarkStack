#!/usr/bin/env python3
"""Host-side MarkStack upgrade helper.

Listens on a private Unix socket. It only pulls ghcr.io/wm1634208243/markstack:latest
and recreates the existing container with the same mounts, ports, and environment.
It does not remove Docker volumes and it does not mount the Docker socket into the app.
"""

import hmac
import json
import os
import socket
import stat
import subprocess
import sys

IMAGE = os.environ.get("MARKSTACK_IMAGE", "ghcr.io/wm1634208243/markstack:latest")
ALLOWED = "ghcr.io/wm1634208243/markstack"
SOCKET_PATH = os.environ.get(
    "MARKSTACK_UPGRADE_SOCKET",
    os.path.expanduser("~/.markstack/upgrade.sock"),
)
TOKEN = os.environ.get("MARKSTACK_UPGRADE_TOKEN", "")
PREFERRED = os.environ.get("MARKSTACK_NAME", "markstack")


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["docker", *args], check=check, capture_output=True, text=True)


def official(name: str) -> bool:
    result = docker("inspect", name, check=False)
    if result.returncode != 0 or not result.stdout.strip():
        return False
    info = json.loads(result.stdout)[0]
    image = info["Config"].get("Image") or ""
    digests = info.get("RepoDigests") or []
    return image.startswith(ALLOWED) or any(item.startswith(ALLOWED) for item in digests)


def find_container() -> str:
    if official(PREFERRED):
        return PREFERRED
    names = docker("ps", "-a", "--format", "{{.Names}}").stdout.split()
    matches = [name for name in names if official(name)]
    if len(matches) == 1:
        return matches[0]
    raise RuntimeError("没有找到唯一的 MarkStack 容器")


def run_args(info: dict, image: str) -> list[str]:
    host = info["HostConfig"]
    if host.get("Privileged"):
        raise RuntimeError("拒绝升级特权容器")
    args = ["run", "-d", "--name", info["Name"].lstrip("/")]
    restart = (host.get("RestartPolicy") or {}).get("Name") or ""
    if restart:
        args += ["--restart", restart]
    for bind in host.get("Binds") or []:
        if "docker.sock" in bind:
            raise RuntimeError("拒绝把 Docker 套接字挂进应用容器")
        args += ["-v", bind]
    for container_port, hosts in (host.get("PortBindings") or {}).items():
        port = container_port.split("/")[0]
        for item in hosts or []:
            host_port = item.get("HostPort") or ""
            host_ip = item.get("HostIp") or ""
            spec = f"{host_ip}:{host_port}:{port}" if host_ip else f"{host_port}:{port}"
            args += ["-p", spec]
    for env in info["Config"].get("Env") or []:
        args += ["-e", env]
    for extra in host.get("ExtraHosts") or []:
        args += ["--add-host", extra]
    network = host.get("NetworkMode") or "default"
    if network not in ("default", "bridge"):
        args += ["--network", network]
    args.append(image)
    return args


def recreate() -> None:
    docker("pull", IMAGE)
    name = find_container()
    info = json.loads(docker("inspect", name).stdout)[0]
    args = run_args(info, IMAGE)
    old = f"{name}-previous"
    docker("rm", "-f", old, check=False)
    docker("stop", name)
    docker("rename", name, old)
    try:
        docker(*args)
    except Exception:
        docker("rename", old, name, check=False)
        docker("start", name, check=False)
        raise
    docker("rm", old, check=False)


def serve() -> None:
    if len(TOKEN) < 16:
        raise SystemExit("MARKSTACK_UPGRADE_TOKEN 至少 16 位，且不能写进仓库")
    directory = os.path.dirname(SOCKET_PATH)
    os.makedirs(directory, 0o700)
    if os.path.exists(SOCKET_PATH):
        os.remove(SOCKET_PATH)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET_PATH)
    os.chmod(SOCKET_PATH, stat.S_IRUSR | stat.S_IWUSR)
    server.listen(1)
    print(f"upgrade helper listening on {SOCKET_PATH}", flush=True)
    while True:
        conn, _addr = server.accept()
        try:
            data = b""
            while b"\n" not in data and len(data) < 512:
                chunk = conn.recv(256)
                if not chunk:
                    break
                data += chunk
            line = data.decode("utf-8", "replace").strip()
            if line == "PING":
                conn.sendall(b"ok\n")
                continue
            prefix = "UPGRADE "
            if line.startswith(prefix) and hmac.compare_digest(line[len(prefix):], TOKEN):
                conn.sendall(b"accepted\n")
                conn.close()
                try:
                    recreate()
                except Exception as error:
                    print(f"upgrade failed: {error}", file=sys.stderr, flush=True)
                continue
            conn.sendall(b"denied\n")
        finally:
            conn.close()


if __name__ == "__main__":
    try:
        serve()
    except KeyboardInterrupt:
        sys.exit(0)
