#!/usr/bin/env python3
"""Start the shared gateway only after explicit authorization and port validation."""
import argparse
import fcntl
import os
from pathlib import Path
import socket
import subprocess
from operate import nro_snapshot
from validate import read_env, require, validate_gateway


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--authorize-remote-change", action="store_true")
    args = parser.parse_args()
    require(args.authorize_remote_change, "Explicit gateway authorization required")
    home = Path("/opt/taskflow/gateway")
    env_file = home / ".env"
    require(env_file.stat().st_mode & 0o077 == 0, "Private gateway environment file required")
    values = read_env(env_file)
    validate_gateway(values)
    os.umask(0o077)
    with (Path("/opt/taskflow") / ".deployment.lock").open("a") as host_lock, (home / ".operation.lock").open("a") as lock:
        fcntl.flock(host_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        before = nro_snapshot()
        for key in set(values) | {"COMPOSE_FILE", "COMPOSE_PROJECT_NAME"}:
            os.environ.pop(key, None)
        compose = ["docker", "compose", "-p", "taskflow-gateway", "--env-file", str(env_file), "-f", str(home / "compose.yaml")]
        existing = subprocess.run([*compose, "ps", "-q", "caddy"], check=True, capture_output=True, text=True).stdout.strip()
        if not existing:
            for port in (80, 443):
                with socket.socket() as probe:
                    try:
                        probe.bind(("0.0.0.0", port))
                    except OSError:
                        raise ValueError("Gateway port occupied; preserve existing listener and inspect before changes")
        try:
            subprocess.run([*compose, "config", "--quiet"], check=True)
            subprocess.run([*compose, "run", "--rm", "--no-deps", "caddy", "caddy", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"], check=True)
            subprocess.run([*compose, "up", "-d", "--no-build"], check=True)
        finally:
            require(nro_snapshot() == before, "NRO state changed; inspect without restarting NRO")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError):
        raise SystemExit("Gateway preparation stopped; inspect ports, private configuration and NRO status")
