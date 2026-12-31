#!/usr/bin/env python3
"""Real Docker/OpenSSL backup and recovery check using disposable synthetic data."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
from unittest.mock import patch
import operate
from operate import backup, import_backup
from validate import CheckFailed, require

root = Path(__file__).resolve().parents[2]
suffix = secrets.token_hex(4)
project = "taskflow-backup-test-" + suffix
recovery = "taskflow-recovery-stg-" + suffix
imported = "taskflow-import-test-" + suffix
image = "postgres:17-alpine@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b"


def run(command, **kwargs):
    return subprocess.run(command, check=True, **kwargs)


def refused(message, *arguments):
    try:
        import_backup(*arguments)
    except CheckFailed as error:
        require(str(error) == message, "Unexpected refusal: " + str(error))
    else:
        raise SystemExit("Import was accepted: " + message)


with tempfile.TemporaryDirectory() as temporary:
    directory = Path(temporary)
    uploads = directory / "uploads"
    uploads.mkdir()
    (uploads / "fixture.txt").write_text("synthetic-persistent-upload")
    config = {"services": {
        "postgres": {"image": image, "environment": {"POSTGRES_USER": "fixture", "POSTGRES_DB": "fixture", "POSTGRES_PASSWORD": secrets.token_hex(32)}, "healthcheck": {"test": ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "fixture"], "interval": "2s", "timeout": "2s", "retries": 30}},
        "api": {"image": image, "entrypoint": ["sleep", "infinity"], "volumes": [{"type": "bind", "source": str(uploads), "target": "/data/uploads", "read_only": True}]},
        "worker": {"image": image, "entrypoint": ["sleep", "infinity"]},
    }}
    config_file = directory / "compose.json"
    config_file.write_text(json.dumps(config))
    compose = ["docker", "compose", "-p", project, "-f", str(config_file)]
    # The new host: same services, its own empty database and a writable upload volume.
    config["services"]["api"]["volumes"] = ["attachments:/data/uploads"]
    config["volumes"] = {"attachments": {}}
    import_file = directory / "import.json"
    import_file.write_text(json.dumps(config))
    new_host = ["docker", "compose", "-p", imported, "-f", str(import_file)]
    recovery_started = False
    try:
        run([*compose, "up", "-d", "--wait"])
        sql = 'CREATE TABLE "_prisma_migrations" (finished_at timestamptz); INSERT INTO "_prisma_migrations" VALUES (now()); CREATE TABLE fixture (value text); INSERT INTO fixture VALUES (\'synthetic-database-value\');'
        run([*compose, "exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-U", "fixture", "-d", "fixture", "-c", sql], stdout=subprocess.DEVNULL)
        key = directory / "backup.key"
        key.write_text(secrets.token_hex(48))
        key.chmod(0o600)
        encrypted = backup(compose, "stg", directory / "backups", key)
        running = run([*compose, "ps", "--status", "running", "--services", "api", "worker"], capture_output=True, text=True).stdout.split()
        require(set(running) == {"api", "worker"}, "Backup did not resume the existing writers")
        restore = [sys.executable, str(root / "infrastructure/scripts/restore.py"), "stg", str(encrypted), str(key), "--authorize-recovery-project", "--recovery-id", suffix]
        # Corrupted ciphertext must fail authentication before creating containers.
        original = encrypted.read_bytes()
        encrypted.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
        require(subprocess.run(restore, capture_output=True).returncode != 0, "Tampered backup was accepted")
        refused("Backup authentication failed", new_host, "stg", encrypted, key)
        encrypted.write_bytes(original)
        recovery_started = True
        run(restore)
        container = recovery + "-postgres-1"
        value = run(["docker", "exec", container, "psql", "-U", "recovery", "-d", "recovery", "-Atc", "SELECT value FROM fixture"], capture_output=True, text=True).stdout.strip()
        require(value == "synthetic-database-value", "Restored database mismatch")
        value = run(["docker", "exec", container, "cat", "/restore/fixture.txt"], capture_output=True, text=True).stdout.strip()
        require(value == "synthetic-persistent-upload", "Restored file mismatch")
        refused("Cross-environment recovery rejected", new_host, "dev", encrypted, key)
        require(not run([*new_host, "ps", "-aq"], capture_output=True, text=True).stdout.strip(), "Rejected backup touched the new host")
        in_api = [*new_host, "run", "--rm", "--no-deps", "-T", "--entrypoint"]
        run([*in_api, "touch", "api", "/data/uploads/stray"])
        refused("Import requires an empty upload volume", new_host, "stg", encrypted, key)
        run([*in_api, "rm", "api", "/data/uploads/stray"])
        # A database failure after the files were copied must leave the host ready for a retry.
        def failing_restore(command, **kwargs):
            if "pg_restore" in command[-1]:
                raise subprocess.CalledProcessError(1, command)
            return run(command, **kwargs)
        with patch.object(operate, "run", failing_restore):
            try:
                import_backup(new_host, "stg", encrypted, key)
            except subprocess.CalledProcessError:
                pass
            else:
                raise SystemExit("Failed database import was reported as success")
        import_backup(new_host, "stg", encrypted, key)
        select = ["exec", "-T", "postgres", "psql", "-U", "fixture", "-d", "fixture", "-Atc", 'SELECT value, (SELECT count(*) FROM "_prisma_migrations") FROM fixture']
        rows = [run([*project_compose, *select], capture_output=True, text=True).stdout.strip() for project_compose in (compose, new_host)]
        require(rows == ["synthetic-database-value|1"] * 2, "Imported database mismatch")
        value = run([*in_api, "cat", "api", "/data/uploads/fixture.txt"], capture_output=True, text=True).stdout.strip()
        require(value == "synthetic-persistent-upload", "Imported file mismatch")
        refused("Import requires an empty database", new_host, "stg", encrypted, key)
        print("Encrypted backup, ciphertext tamper rejection, database restore, persistent file restore and new-host import passed")
    finally:
        subprocess.run([*new_host, "down", "--volumes"], check=False)
        run([*compose, "down", "--volumes"])
        if recovery_started:
            # Names are generated by this test and never include existing application projects.
            subprocess.run(["docker", "rm", "-f", recovery + "-postgres-1"], check=False)
            subprocess.run(["docker", "volume", "rm", recovery + "_database", recovery + "_uploads"], check=False)
            subprocess.run(["docker", "network", "rm", recovery + "_private"], check=False)
