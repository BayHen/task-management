#!/usr/bin/env python3
"""Restore authenticated backups into a separate, empty recovery project only."""
import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
from contextlib import contextmanager
from pathlib import Path
import subprocess
import tarfile
import tempfile
from validate import require


def run(command, **kwargs):
    return subprocess.run(command, check=True, **kwargs)


@contextmanager
def opened_backup(target, backup, key, workspace=None):
    """Yield a private directory holding the decrypted files, only after every authenticity check passed."""
    require(os.name == "nt" or key.stat().st_mode & 0o077 == 0, "Private backup key required")
    digest = hmac.new(key.read_bytes(), digestmod="sha256")
    with backup.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    require(hmac.compare_digest(digest.hexdigest(), backup.with_suffix(".enc.mac").read_text().strip()), "Backup authentication failed")
    with tempfile.TemporaryDirectory(dir=workspace) as directory:
        directory = Path(directory)
        archive = directory / "backup.tar"
        run(["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "200000", "-in", str(backup), "-out", str(archive), "-pass", "file:" + str(key)])
        with tarfile.open(archive) as contents:
            require(set(contents.getnames()) == {"database.dump", "uploads.tar", "checksums.json"}, "Unexpected backup contents")
            require(all(member.isfile() for member in contents.getmembers()), "Invalid backup member")
            contents.extractall(directory, filter="data")
        metadata = json.loads((directory / "checksums.json").read_text())
        require(metadata["environment"] == target, "Cross-environment recovery rejected")
        for filename in ("database.dump", "uploads.tar"):
            with (directory / filename).open("rb") as source:
                require(hashlib.file_digest(source, "sha256").hexdigest() == metadata["files"][filename], "Backup integrity failure")
        with tarfile.open(directory / "uploads.tar") as uploads:
            require(all(not Path(member.name).is_absolute() and ".." not in Path(member.name).parts and (member.isfile() or member.isdir()) for member in uploads.getmembers()), "Unsafe upload archive")
        yield directory


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("target", choices=["stg"])
    parser.add_argument("backup", type=Path)
    parser.add_argument("key", type=Path)
    parser.add_argument("--authorize-recovery-project", action="store_true")
    parser.add_argument("--recovery-id", default=secrets.token_hex(4))
    args = parser.parse_args()
    require(args.authorize_recovery_project, "Explicit recovery authorization required")
    os.umask(0o077)
    require(re.fullmatch(r"[a-f0-9]{8}", args.recovery_id), "Invalid recovery ID")
    project = "taskflow-recovery-" + args.target + "-" + args.recovery_id
    existing = run(["docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + project], capture_output=True, text=True).stdout
    volumes = run(["docker", "volume", "ls", "-q", "--filter", "label=com.docker.compose.project=" + project], capture_output=True, text=True).stdout
    require(not existing.strip() and not volumes.strip(), "Recovery project must be empty; preserve existing recovery data")
    with opened_backup(args.target, args.backup, args.key) as directory:
        # No published ports, no live networks and no outbound access.
        config = {"services": {"postgres": {"image": "postgres:17-alpine@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b", "environment": {"POSTGRES_USER": "recovery", "POSTGRES_DB": "recovery", "POSTGRES_PASSWORD": os.urandom(32).hex()}, "volumes": ["database:/var/lib/postgresql/data", "uploads:/restore"], "networks": ["private"], "mem_limit": "512m", "cpus": 0.25, "healthcheck": {"test": ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "recovery"], "interval": "2s", "timeout": "2s", "retries": 30}}}, "volumes": {"database": {}, "uploads": {}}, "networks": {"private": {"internal": True}}}
        compose_file = directory / "compose.json"
        compose_file.write_text(json.dumps(config))
        compose = ["docker", "compose", "-p", project, "-f", str(compose_file)]
        run([*compose, "up", "-d", "--wait"])
        with (directory / "database.dump").open("rb") as source:
            run([*compose, "exec", "-T", "postgres", "pg_restore", "--exit-on-error", "--no-owner", "--no-acl", "-U", "recovery", "-d", "recovery"], stdin=source)
        with (directory / "uploads.tar").open("rb") as source:
            run([*compose, "exec", "-T", "postgres", "tar", "-C", "/restore", "-xf", "-"], stdin=source)
        run([*compose, "exec", "-T", "postgres", "psql", "-U", "recovery", "-d", "recovery", "-v", "ON_ERROR_STOP=1", "-c", 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;'])
        print("Recovery project restored; inspect data and retain it until recovery is accepted: " + project)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError, tarfile.TarError):
        raise SystemExit("Restore stopped; live data was not modified. Preserve recovery project for inspection.")
