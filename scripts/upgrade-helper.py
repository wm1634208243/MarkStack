#!/usr/bin/env python3
"""Host-side MarkStack upgrade helper.

Listens on a private Unix socket. It only pulls ghcr.io/wm1634208243/markstack:latest
and recreates the existing app container with the same mounts, ports, and environment.
It does not remove Docker volumes and it does not mount the Docker socket into the app.
"""

from __future__ import annotations

import json
import os
import secrets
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
TOKEN_FILE = os.environ.get(
    "MARKSTACK_UPGRADE_TOKEN_FILE",
    os.path.join(os.path.dirname(SOCKET_PATH) or ".", "upgrade.token"),
)
TOKEN = os.environ.get("MARKSTACK_UPGRADE_TOKEN", "")
if "MARKSTACK_NAME" in os.environ:
    PREFERRED = os.environ["MARKSTACK_NAME"].strip()
else:
    PREFERRED = "markstack"
if PREFERRED == "-":
    PREFERRED = ""

SKIP_ENV = {"MARKSTACK_REVISION", "MARKSTACK_VERSION"}
FORWARD_IF_DIFFERENT = {
    "PORT",
    "DATA_DIR",
    "MARKSTACK_USERNAME",
    "MARKSTACK_PASSWORD",
    "MARKSTACK_UPGRADE_TOKEN",
    "MARKSTACK_UPGRADE_TOKEN_FILE",
    "MARKSTACK_UPGRADE_SOCKET",
    "COOKIE_SECURE",
    "NODE_ENV",
}


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["docker", *args], check=check, capture_output=True, text=True)


def iter_mount_blobs(info: dict):
    for mount in info.get("Mounts") or []:
        yield " ".join([
            str(mount.get("Source") or ""),
            str(mount.get("Destination") or ""),
            str(mount.get("Name") or ""),
        ])
    for bind in ((info.get("HostConfig") or {}).get("Binds") or []):
        yield str(bind)


def mounts_docker_socket(info: dict) -> bool:
    return any("docker.sock" in blob for blob in iter_mount_blobs(info))


def is_helper(info: dict) -> bool:
    labels = (info.get("Config") or {}).get("Labels") or {}
    # Any marked sidecar, including the one-shot data copy, is not the app.
    return bool(labels.get("markstack.role")) or mounts_docker_socket(info)


def official(name: str) -> bool:
    result = docker("inspect", name, check=False)
    if result.returncode != 0 or not result.stdout.strip():
        return False
    info = json.loads(result.stdout)[0]
    if is_helper(info) or name.endswith("-previous"):
        return False
    image = (info.get("Config") or {}).get("Image") or ""
    digests = info.get("RepoDigests") or []
    return image.startswith(ALLOWED) or any(str(item).startswith(ALLOWED) for item in digests)


def find_container() -> str:
    if PREFERRED and official(PREFERRED):
        return PREFERRED
    names = docker("ps", "-a", "--format", "{{.Names}}").stdout.split()
    matches = [name for name in names if official(name)]
    if len(matches) == 1:
        return matches[0]
    raise RuntimeError("没有找到唯一的 MarkStack 容器")


def mount_specs(info: dict) -> list[str]:
    specs = []
    mounts = info.get("Mounts") or []
    if mounts:
        for mount in mounts:
            destination = str(mount.get("Destination") or "")
            if mount.get("Type") == "bind":
                source = str(mount.get("Source") or "")
            else:
                source = str(mount.get("Name") or "")
            if "docker.sock" in f"{source} {destination}":
                raise RuntimeError("拒绝把 Docker 套接字挂进应用容器")
            if not source or not destination:
                continue
            spec = f"{source}:{destination}"
            if mount.get("RW") is False:
                spec += ":ro"
            specs.append(spec)
        return specs
    for bind in ((info.get("HostConfig") or {}).get("Binds") or []):
        if "docker.sock" in str(bind):
            raise RuntimeError("拒绝把 Docker 套接字挂进应用容器")
        specs.append(str(bind))
    return specs


def load_image_env(image: str) -> dict[str, str]:
    result = docker("image", "inspect", image, check=False)
    if result.returncode != 0 or not result.stdout.strip():
        return {}
    parsed = {}
    for item in (json.loads(result.stdout)[0].get("Config") or {}).get("Env") or []:
        if "=" in item:
            key, value = item.split("=", 1)
            parsed[key] = value
    return parsed


def select_env(container_env: list[str], image_env: dict[str, str]) -> list[str]:
    selected = []
    for item in container_env:
        if "=" not in item:
            continue
        key, value = item.split("=", 1)
        if key in SKIP_ENV:
            continue
        if key in image_env and (key not in FORWARD_IF_DIFFERENT or image_env[key] == value):
            continue
        selected.append(item)
    return selected


def build_run_args(info: dict, image: str, image_env: dict[str, str] | None = None) -> list[str]:
    host = info.get("HostConfig") or {}
    if host.get("Privileged"):
        raise RuntimeError("拒绝升级特权容器")
    if mounts_docker_socket(info):
        raise RuntimeError("拒绝把 Docker 套接字挂进应用容器")
    if is_helper(info):
        raise RuntimeError("拒绝把升级助手当成应用容器重建")
    name = str(info.get("Name") or "").lstrip("/")
    if not name:
        raise RuntimeError("容器没有名称")
    args = ["run", "-d", "--name", name]
    restart = ((host.get("RestartPolicy") or {}).get("Name") or "")
    if restart and restart != "no":
        args += ["--restart", restart]
    for container_port, hosts in (host.get("PortBindings") or {}).items():
        port = str(container_port).split("/")[0]
        for item in hosts or []:
            host_port = str((item or {}).get("HostPort") or "")
            host_ip = str((item or {}).get("HostIp") or "")
            if not host_port:
                continue
            spec = f"{host_ip}:{host_port}:{port}" if host_ip else f"{host_port}:{port}"
            args += ["-p", spec]
    specs = mount_specs(info)
    if not specs:
        raise RuntimeError("拒绝在没有数据卷的情况下重建容器")
    for spec in specs:
        args += ["-v", spec]
    if image_env is None:
        image_env = load_image_env(image)
    for item in select_env(list((info.get("Config") or {}).get("Env") or []), image_env):
        args += ["-e", item]
    for key, value in ((info.get("Config") or {}).get("Labels") or {}).items():
        if key == "markstack.role" or value is None:
            continue
        args += ["--label", f"{key}={value}"]
    for extra in host.get("ExtraHosts") or []:
        args += ["--add-host", str(extra)]
    network = host.get("NetworkMode") or "default"
    if network not in ("default", "bridge"):
        args += ["--network", str(network)]
    args.append(image)
    return args


def run_args(info: dict, image: str) -> list[str]:
    return build_run_args(info, image)


def recreate() -> None:
    docker("pull", IMAGE)
    name = find_container()
    info = json.loads(docker("inspect", name).stdout)[0]
    args = build_run_args(info, IMAGE)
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


def ensure_private_dir(directory: str) -> None:
    # Compose bind-mounts this directory before the process starts, so it already exists.
    os.makedirs(directory, 0o700, exist_ok=True)
    os.chmod(directory, 0o700)


def load_token() -> str:
    global TOKEN
    if len(TOKEN) >= 16:
        return TOKEN
    if TOKEN_FILE and os.path.isfile(TOKEN_FILE) and os.path.getsize(TOKEN_FILE) > 0:
        with open(TOKEN_FILE, "r", encoding="utf-8") as handle:
            TOKEN = handle.read().strip()
        os.chmod(TOKEN_FILE, stat.S_IRUSR | stat.S_IWUSR)
    else:
        directory = os.path.dirname(TOKEN_FILE) or "."
        ensure_private_dir(directory)
        TOKEN = secrets.token_hex(32)
        descriptor = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(descriptor, TOKEN.encode("ascii"))
        finally:
            os.close(descriptor)
        os.chmod(TOKEN_FILE, stat.S_IRUSR | stat.S_IWUSR)
    if len(TOKEN) < 16:
        raise SystemExit("MARKSTACK_UPGRADE_TOKEN 至少 16 位，且不能写进仓库")
    return TOKEN


def serve() -> None:
    import hmac

    token = load_token()
    directory = os.path.dirname(SOCKET_PATH) or "."
    ensure_private_dir(directory)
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
            supplied = line[len(prefix):] if line.startswith(prefix) else ""
            if supplied and hmac.compare_digest(supplied, token):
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


def ping_helper(socket_path: str) -> None:
    import time

    last_error = ""
    for _ in range(20):
        client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        client.settimeout(1)
        try:
            client.connect(socket_path)
            client.sendall(b"PING\n")
            if b"ok" not in client.recv(16):
                raise SystemExit("helper did not answer ping")
            return
        except (ConnectionRefusedError, FileNotFoundError, ConnectionResetError) as error:
            last_error = str(error)
            time.sleep(0.05)
        finally:
            client.close()
    raise SystemExit(f"helper did not answer ping: {last_error}")


def stop_helper(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is None:
        proc.kill()
    proc.wait(timeout=5)


def start_helper(directory: str) -> subprocess.Popen[str]:
    import time

    socket_path = os.path.join(directory, "upgrade.sock")
    token_file = os.path.join(directory, "upgrade.token")
    env = os.environ.copy()
    env["MARKSTACK_UPGRADE_SOCKET"] = socket_path
    env["MARKSTACK_UPGRADE_TOKEN_FILE"] = token_file
    env.pop("MARKSTACK_UPGRADE_TOKEN", None)
    proc = subprocess.Popen(
        [sys.executable, os.path.abspath(__file__)],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        for _ in range(50):
            if proc.poll() is not None:
                error = proc.stderr.read() if proc.stderr else ""
                raise SystemExit(f"helper exited {proc.returncode} before listening: {error}")
            if os.path.exists(socket_path):
                ping_helper(socket_path)
                if not os.path.isfile(token_file):
                    raise SystemExit("token file was not created")
                mode = stat.S_IMODE(os.stat(token_file).st_mode)
                if mode != 0o600:
                    raise SystemExit(f"token mode is {oct(mode)}")
                return proc
            time.sleep(0.05)
        raise SystemExit("helper did not listen in an existing directory")
    except BaseException:
        stop_helper(proc)
        raise


def check_existing_directory() -> None:
    import shutil
    import tempfile

    parent = tempfile.mkdtemp(prefix="markstack-helper-")
    os.chmod(parent, 0o755)
    processes = []
    try:
        processes.append(start_helper(parent))
        processes[-1].kill()
        processes[-1].wait(timeout=5)
        stale = os.path.join(parent, "upgrade.sock")
        if os.path.exists(stale):
            os.remove(stale)
        stale_socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        stale_socket.bind(stale)
        stale_socket.close()
        processes.append(start_helper(parent))
    finally:
        for proc in processes:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
        shutil.rmtree(parent, ignore_errors=True)
    print("existing-directory ok")


def self_check() -> None:
    info = {
        "Name": "/markstack",
        "HostConfig": {
            "Privileged": False,
            "RestartPolicy": {"Name": "unless-stopped"},
            "Binds": None,
            "PortBindings": {"8787/tcp": [{"HostIp": "", "HostPort": "8787"}]},
            "ExtraHosts": [],
            "NetworkMode": "markstack_default",
        },
        "Config": {
            "Env": [
                "PATH=/usr/local/bin",
                "MARKSTACK_REVISION=" + ("a" * 40),
                "MARKSTACK_VERSION=sha-aaaaaaa",
                "MARKSTACK_USERNAME=admin",
                "PORT=8787",
                "DATA_DIR=/data",
            ],
            "Labels": {"com.docker.compose.service": "markstack"},
        },
        "Mounts": [
            {
                "Type": "volume",
                "Name": "markstack-data",
                "Source": "/var/lib/docker/volumes/markstack-data/_data",
                "Destination": "/data",
                "RW": True,
            },
            {
                "Type": "bind",
                "Source": "/home/user/.markstack",
                "Destination": "/run/markstack",
                "RW": True,
            },
        ],
    }
    image_env = {
        "PATH": "/usr/bin",
        "MARKSTACK_REVISION": "b" * 40,
        "MARKSTACK_VERSION": "sha-bbbbbbb",
        "PORT": "8787",
        "DATA_DIR": "/var/lib/markstack",
    }
    args = build_run_args(info, IMAGE, image_env)
    text = " ".join(args)
    if "markstack-data:/data" not in text:
        raise SystemExit("data volume was dropped")
    if "/home/user/.markstack:/run/markstack" not in text:
        raise SystemExit("upgrade socket directory was dropped")
    if "docker.sock" in text or "volume rm" in text or "rm -v" in text:
        raise SystemExit(f"unsafe recreate args: {text}")
    if "MARKSTACK_REVISION" in text or "MARKSTACK_VERSION" in text or "PATH=" in text:
        raise SystemExit("image-owned environment was pinned to the old container")
    if "MARKSTACK_USERNAME=admin" not in text or "DATA_DIR=/data" not in text:
        raise SystemExit("user environment was dropped")
    if "--network" not in args or "markstack_default" not in args:
        raise SystemExit("compose network was dropped")
    if "com.docker.compose.service=markstack" not in text:
        raise SystemExit("compose label was dropped")

    with_socket = {
        **info,
        "Mounts": info["Mounts"] + [{
            "Type": "bind",
            "Source": "/var/run/docker.sock",
            "Destination": "/var/run/docker.sock",
            "RW": True,
        }],
    }
    try:
        build_run_args(with_socket, IMAGE, image_env)
    except RuntimeError as error:
        if "Docker 套接字" not in str(error):
            raise SystemExit(f"unexpected socket error: {error}")
    else:
        raise SystemExit("socket mount was accepted")

    privileged = {**info, "HostConfig": {**info["HostConfig"], "Privileged": True}}
    try:
        build_run_args(privileged, IMAGE, image_env)
    except RuntimeError as error:
        if "特权" not in str(error):
            raise SystemExit(f"unexpected privileged error: {error}")
    else:
        raise SystemExit("privileged container was accepted")

    helper = {
        "Name": "/markstack-upgrade-helper",
        "HostConfig": {"Privileged": False, "Binds": []},
        "Config": {"Labels": {"markstack.role": "upgrade-helper"}, "Image": IMAGE, "Env": []},
        "Mounts": [],
    }
    if not is_helper(helper):
        raise SystemExit("helper label was ignored")
    prepare = {
        "Name": "/markstack-prepare-data",
        "HostConfig": {"Privileged": False, "Binds": []},
        "Config": {"Labels": {"markstack.role": "data-prepare"}, "Image": IMAGE, "Env": []},
        "Mounts": [],
    }
    if not is_helper(prepare):
        raise SystemExit("data prepare container was treated as the app")
    try:
        build_run_args(helper, IMAGE, image_env)
    except RuntimeError as error:
        if "升级助手" not in str(error):
            raise SystemExit(f"unexpected helper error: {error}")
    else:
        raise SystemExit("helper container was accepted")
    check_existing_directory()
    print("self-check ok")


if __name__ == "__main__":
    try:
        if "--self-check" in sys.argv:
            self_check()
        else:
            serve()
    except KeyboardInterrupt:
        sys.exit(0)
