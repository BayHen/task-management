#!/usr/bin/env python3
"""Render real Compose configurations with synthetic credentials, never live env files."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import secrets
from test_deployment import environment, manifest
from validate import read_env, require

root = Path(__file__).resolve().parents[2]
for target in ("stg",):
    values = environment(target)
    values.update({role.upper() + "_IMAGE": image for role, image in manifest()["images"].items()})
    # The shipped example limits override the Compose defaults on the VPS, so check those.
    values.update({key: value for key, value in read_env(root / "environments" / target / ".env.example").items() if key.endswith(("_MEMORY", "_CPUS"))})
    inherited = {key: value for key, value in os.environ.items() if key not in values and not key.startswith(("COMPOSE_", "TASKFLOW_"))}
    with tempfile.NamedTemporaryFile(mode="w", suffix=".env", delete=False) as file:
        file.write("\n".join(key + "=" + value for key, value in values.items()))
        filename = file.name
    try:
        result = subprocess.run(["docker", "compose", "--env-file", filename, "-f", str(root / "environments" / target / "compose.yaml"), "--profile", "operations", "config", "--format", "json"], env=inherited, check=True, capture_output=True, text=True)
        config = json.loads(result.stdout)
        require(config["name"] == "taskflow-" + target, "Project isolation mismatch")
        services = config["services"]
        for name, service in services.items():
            require(service["platform"] == "linux/amd64", "AMD64 platform missing")
            require("build" not in service, "Remote builds prohibited")
            if name != "proxy":
                require(not service.get("ports"), "Unexpected published port")
            else:
                require(len(service["ports"]) == 1 and service["ports"][0]["host_ip"] == "127.0.0.1" and service["ports"][0]["published"] == values["TASKFLOW_PORT"], "Loopback proxy isolation mismatch")
        total = sum(int(service["mem_limit"]) for name, service in services.items() if name != "migrate")
        require(total <= 896 * 1024 ** 2, "Service memory limits exceed the 1 GB host budget")
        for name in ("api", "worker"):
            require(services[name]["environment"]["TASKFLOW_ENV"] == target, "Runtime target mismatch")
            require("migrate" not in services[name]["depends_on"], "Migrations must be controlled")
            require(services[name]["environment"]["REDIS_URL"] == "redis://:" + values["REDIS_PASSWORD"] + "@redis:6379", "Authenticated Redis required")
        require(services["postgres"]["environment"]["POSTGRES_DB"] == "taskflow_" + target, "Database isolation mismatch")
        require(config["networks"]["backend"]["internal"], "Private database network required")
        for volume in config["volumes"].values():
            require(volume["name"].startswith("taskflow-" + target + "_"), "Shared volume prohibited")
        print(target + ": Compose isolation, private ports, controlled migrations and immutable AMD64 images passed")
        project = "taskflow-redis-check-" + secrets.token_hex(4)
        compose = ["docker", "compose", "-p", project, "--env-file", filename, "-f", str(root / "environments" / target / "compose.yaml")]
        try:
            subprocess.run([*compose, "up", "-d", "--no-deps", "--wait", "redis"], env=inherited, check=True, capture_output=True, text=True)
            denied = subprocess.run([*compose, "exec", "-T", "redis", "redis-cli", "ping"], env=inherited, check=True, capture_output=True, text=True).stdout
            require("NOAUTH" in denied, "Redis accepted unauthenticated access")
            user = subprocess.run([*compose, "exec", "-T", "redis", "id", "-u"], env=inherited, check=True, capture_output=True, text=True).stdout.strip()
            require(user != "0", "Redis must not run as root")
            print(target + ": Redis authenticated health and non-root runtime passed")
        finally:
            subprocess.run([*compose, "down", "--volumes"], env=inherited, check=True, capture_output=True, text=True)
    except subprocess.CalledProcessError as error:
        # Config can contain credentials. Emit only Docker's stderr, not rendered stdout.
        raise SystemExit(error.stderr)
    finally:
        Path(filename).unlink(missing_ok=True)
