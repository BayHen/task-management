#!/usr/bin/env python3
"""Explicit, environment-scoped VPS operations; no automatic database rollback."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
try:
    import fcntl
except ImportError:
    fcntl = None
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from restore import opened_backup
from validate import CheckFailed, read_env, require, validate_environment, validate_manifest

ROOT = Path(__file__).resolve().parents[2]
NRO = ["nro-web", "nro-server", "teamobi-nro-ddns-1", "teamobi-nro-db-1"]


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


@contextmanager
def paused_writers(compose):
    services = run([*compose, "ps", "--status", "running", "--services", "api", "worker"], capture_output=True, text=True).stdout.split()
    try:
        if services:
            run([*compose, "stop", *services])
        yield
    finally:
        if services:
            run([*compose, "start", *services])


def nro_installed():
    names = run(["docker", "ps", "--all", "--format", "{{.Names}}"], capture_output=True, text=True).stdout.split()
    return any(name in NRO for name in names)


def nro_snapshot():
    # A dedicated TaskFlow host has no NRO at all; a partial set still fails the inspection below.
    if not nro_installed():
        return None
    # Selected fields only: full inspect would expose unrelated secrets.
    template = ('[{{json .Name}},{{json .Id}},{{json .State.Running}},'
                '{{json .State.Restarting}},{{json .State.Status}},{{json .RestartCount}},'
                '{{json .State.StartedAt}},{{with index .State "Health"}}{{json .Status}}'
                '{{else}}null{{end}},{{json .NetworkSettings.Ports}}]')
    result = run(["docker", "inspect", "--format", template, *NRO], capture_output=True, text=True).stdout
    try:
        records = [json.loads(line) for line in result.splitlines()]
        require(len(records) == len(NRO), "Incomplete NRO inspection")
        for name, record in zip(NRO, records):
            require(isinstance(record, list) and len(record) == 9, "Invalid NRO inspection")
            container, identity, running, restarting, status, restarts, started, health, ports = record
            require(container == "/" + name and isinstance(identity, str) and bool(identity)
                    and running is True and restarting is False and status == "running"
                    and type(restarts) is int and restarts >= 0
                    and isinstance(started, str) and bool(started)
                    and health in (None, "healthy") and isinstance(ports, dict), "NRO is not healthy")
    except (json.JSONDecodeError, TypeError):
        raise ValueError("Invalid NRO inspection") from None
    run(["curl", "--fail", "--silent", "--output", "/dev/null", "--max-time", "10", "http://127.0.0.1:8080/"])
    import socket
    with socket.create_connection(("127.0.0.1", 14445), timeout=5):
        pass
    return result


def require_memory(meminfo):
    values = {key: int(value.split()[0]) for key, value in (line.split(":", 1) for line in meminfo.splitlines())}
    require(values["MemAvailable"] >= 256 * 1024, "At least 256 MiB available RAM required")
    require(values["MemAvailable"] + values["SwapFree"] >= 1024 ** 2, "At least 1 GiB available RAM plus free swap required")


def backup(compose, target, destination, key_file):
    require(key_file.is_file() and (os.name == "nt" or key_file.stat().st_mode & 0o077 == 0), "Private backup key file required")
    require(len(key_file.read_bytes().strip()) >= 48, "Strong backup key required")
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    require(len(list(destination.glob("*.tar.enc"))) < 14, "Backup retention limit reached; verify off-host copies before authorized removal")
    require(shutil.disk_usage(destination).free >= 5 * 1024 ** 3, "Insufficient backup disk reserve")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    encrypted = destination / (stamp + ".tar.enc")
    # Quiesce this environment's writers so DB rows and uploaded files share a stable boundary.
    with paused_writers(compose), tempfile.TemporaryDirectory(dir=destination) as temporary:
        temporary = Path(temporary)
        for filename, command in (
            ("database.dump", ["exec", "-T", "postgres", "sh", "-ec", 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc']),
            ("uploads.tar", ["run", "--rm", "--no-deps", "-T", "--entrypoint", "tar", "api", "-C", "/data/uploads", "-cf", "-", "."]),
        ):
            with (temporary / filename).open("wb") as output:
                run([*compose, *command], stdout=output)
        with (temporary / "database.dump").open("rb") as source:
            run([*compose, "exec", "-T", "postgres", "pg_restore", "--list"], stdin=source, stdout=subprocess.DEVNULL)
        checksums = {name: hashlib.file_digest((temporary / name).open("rb"), "sha256").hexdigest() for name in ("database.dump", "uploads.tar")}
        (temporary / "checksums.json").write_text(json.dumps({"environment": target, "files": checksums}))
        archive = temporary / "backup.tar"
        run(["tar", "-C", str(temporary), "-cf", str(archive), "database.dump", "uploads.tar", "checksums.json"])
        try:
            run(["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-iter", "200000", "-salt", "-in", str(archive), "-out", str(encrypted), "-pass", "file:" + str(key_file)])
            # HMAC authenticates the ciphertext before any decrypt/restore.
            import hmac
            digest = hmac.new(key_file.read_bytes(), digestmod="sha256")
            with encrypted.open("rb") as source:
                while chunk := source.read(1024 * 1024):
                    digest.update(chunk)
            encrypted.with_suffix(".enc.mac").write_text(digest.hexdigest())
        except BaseException:
            encrypted.unlink(missing_ok=True)
            raise
    return encrypted


def import_backup(compose, target, archive, key_file):
    """Load a backup from another host into this environment, only while its database and uploads are empty."""
    uploads = [*compose, "run", "--rm", "--no-deps", "-T", "--entrypoint"]
    with opened_backup(target, archive, key_file, archive.parent) as directory:
        run([*compose, "up", "-d", "--no-build", "--wait", "postgres"])
        # On a new volume the health check can pass on the image's temporary setup server, which never listens on TCP.
        run([*compose, "exec", "-T", "postgres", "sh", "-ec", 'for attempt in $(seq 60); do pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" && exit 0; sleep 1; done; exit 1'])
        tables = run([*compose, "exec", "-T", "postgres", "sh", "-ec", 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN (\'pg_catalog\', \'information_schema\')"'], capture_output=True, text=True).stdout.strip()
        require(tables == "0", "Import requires an empty database")
        require(not run([*uploads, "ls", "api", "-A", "/data/uploads"], capture_output=True, text=True).stdout.strip(), "Import requires an empty upload volume")
        try:
            with (directory / "uploads.tar").open("rb") as source:
                run([*uploads, "tar", "api", "-C", "/data/uploads", "-xf", "-"], stdin=source)
            # Last and in one transaction: a failed import never leaves a usable-looking database.
            with (directory / "database.dump").open("rb") as source:
                run([*compose, "exec", "-T", "postgres", "sh", "-ec", 'pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], stdin=source)
        except BaseException:
            # The volume was empty above, so only files from this attempt are removed and a retry can start clean.
            run([*uploads, "find", "api", "/data/uploads", "-mindepth", "1", "-delete"])
            raise


def prune_images(releases):
    """Keep the running release and the previous different one; a cleanup failure never fails the release."""
    try:
        kept = []
        for record in sorted(releases.glob("*.json"), reverse=True):
            images = json.loads(record.read_text())["release"]["images"]
            if images not in kept:
                kept.append(images)
            if len(kept) == 2:
                break
        keep = {image for images in kept for image in images.values()}
        repositories = {image.split("@")[0] for image in keep}
        listed = run(["docker", "images", "--digests", "--format", "{{.Repository}}@{{.Digest}}"], capture_output=True, text=True).stdout.split()
        for image in sorted(set(listed) - keep):
            repository, _, digest = image.partition("@")
            if repository in repositories and digest.startswith("sha256:"):
                # No --force: Docker itself refuses to remove an image a container still uses.
                if subprocess.run(["docker", "image", "rm", image], check=False, capture_output=True).returncode:
                    print("Old image not removed: " + image)
    except (subprocess.CalledProcessError, OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print("Old image cleanup skipped: " + reason(error))


def reason(error):
    """Expose only approved diagnostic fields, never arbitrary exception text."""
    if isinstance(error, CheckFailed):
        return str(error)
    if isinstance(error, subprocess.CalledProcessError):
        program = Path(error.cmd[0]).name if isinstance(error.cmd, (list, tuple)) and error.cmd else "subprocess"
        return program + " exited with code " + str(error.returncode)
    if isinstance(error, OSError) and error.errno is not None:
        message = os.strerror(error.errno)
        for filename in (error.filename, error.filename2):
            if filename is not None:
                message += ": " + repr(filename)
        return message
    return type(error).__name__


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["deploy", "rollback", "backup", "import", "status"])
    parser.add_argument("target", choices=["stg"])
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--backup", type=Path, help="encrypted backup to import on a host that was never deployed")
    parser.add_argument("--authorize-remote-change", action="store_true")
    args = parser.parse_args()
    require((args.action == "import") == (args.backup is not None), "Import needs --backup; other actions reject it")
    os.umask(0o077)
    require(os.name == "posix" and os.uname().machine == "x86_64" and fcntl is not None, "AMD64 Linux host required")
    home = Path("/opt/taskflow") / args.target
    require(home.is_dir(), "Prepare authorized TaskFlow directory first")
    env_file = home / ".env"
    require(env_file.stat().st_mode & 0o077 == 0, "Environment file permissions must be 600")
    values = read_env(env_file)
    validate_environment(args.target, values)
    manifest = json.loads(args.manifest.read_text())
    validate_manifest(manifest)
    require(args.authorize_remote_change, "Explicit remote authorization required")
    # Each environment serializes migrations, backups, deployments and rollback.
    with (Path("/opt/taskflow") / ".deployment.lock").open("a") as host_lock, (home / ".operation.lock").open("a") as lock:
        fcntl.flock(host_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.NamedTemporaryFile(mode="w", dir=home, suffix=".env") as release_env:
            for role, image in manifest["images"].items():
                release_env.write(role.upper() + "_IMAGE=" + image + "\n")
            release_env.flush()
            compose = ["docker", "compose", "--project-name", "taskflow-" + args.target, "--env-file", str(env_file), "--env-file", release_env.name, "-f", str(ROOT / "environments" / args.target / "compose.yaml")]
            # Inherited shell variables must never override the approved files.
            for key in set(values) | {role.upper() + "_IMAGE" for role in manifest["images"]} | {"COMPOSE_FILE", "COMPOSE_PROJECT_NAME", "TASKFLOW_PROJECT"}:
                os.environ.pop(key, None)
            run([*compose, "--profile", "operations", "config", "--quiet"])
            before = nro_snapshot()
            try:
                if args.action == "status":
                    run(["df", "-h", "/opt/taskflow"])
                    run(["free", "-m"])
                    run(["uptime"])
                    run([*compose, "ps"])
                    ids = run([*compose, "ps", "-q"], capture_output=True, text=True).stdout.split()
                    require(bool(ids), "No running TaskFlow services")
                    run(["docker", "stats", "--no-stream", *ids])
                    return
                if args.action == "backup":
                    print(backup(compose, args.target, Path("/opt/taskflow/backups") / args.target, home / "backup.key"))
                    return
                if args.action == "import":
                    require(not (home / "current.json").exists(), "Import refused: this host already has a release")
                    import_backup(compose, args.target, args.backup, home / "backup.key")
                    print("Backup imported; deploy the release next to apply newer migrations")
                    return
                source = run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
                branch = run(["git", "-C", str(ROOT), "branch", "--show-current"], capture_output=True, text=True).stdout.strip()
                require(source == manifest["source"] and branch == "staging", "Source branch/SHA mismatch")
                require(not run(["git", "-C", str(ROOT), "status", "--porcelain"], capture_output=True, text=True).stdout, "Release checkout must be clean")
                key_file = home / "backup.key"
                require(key_file.is_file() and key_file.stat().st_mode & 0o077 == 0 and len(key_file.read_bytes().strip()) >= 48, "Private backup key required before deployment")
                require(shutil.disk_usage(home).free >= 10 * 1024 ** 3, "At least 10 GiB free disk required")
                require_memory(Path("/proc/meminfo").read_text())
                import socket
                with socket.socket() as probe:
                    try:
                        probe.bind(("127.0.0.1", int(values["TASKFLOW_PORT"])))
                    except OSError:
                        proxy = run([*compose, "ps", "-q", "proxy"], capture_output=True, text=True).stdout.strip()
                        require(bool(proxy), "TaskFlow port is occupied by another service")
                        ports = run(["docker", "inspect", "--format", "{{json .NetworkSettings.Ports}}", proxy], capture_output=True, text=True).stdout
                        require({"HostIp": "127.0.0.1", "HostPort": values["TASKFLOW_PORT"]} in json.loads(ports).get("8080/tcp", []), "Unexpected existing proxy port")
                run([*compose, "--profile", "operations", "pull"])
                for image in manifest["images"].values():
                    require(run(["docker", "image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image], capture_output=True, text=True).stdout.strip() == "linux/amd64", "Image platform mismatch")
                current = home / "current.json"
                if current.exists():
                    backup(compose, args.target, Path("/opt/taskflow/backups") / args.target, home / "backup.key")
                else:
                    require(args.action != "rollback", "No prior release to roll back")
                if args.action == "rollback":
                    require(manifest.get("rollbackDatabaseCompatible") is True, "Reviewed database compatibility required for rollback")
                run([*compose, "up", "-d", "--no-build", "--wait", "postgres", "redis"])
                if args.action == "deploy":
                    run([*compose, "--profile", "operations", "run", "--rm", "--no-deps", "migrate"])
                run([*compose, "up", "-d", "--no-build", "--wait", "--wait-timeout", "300", "api", "worker", "web", "proxy"])
                from urllib.parse import urlparse
                hostname = urlparse(values["WEB_ORIGIN"]).hostname
                run(["curl", "--fail", "--silent", "--max-time", "30", "--noproxy", "*", "--resolve", hostname + ":443:127.0.0.1", "--output", "/dev/null", values["WEB_ORIGIN"] + "/api/health/ready"])
                require(nro_snapshot() == before, "NRO state changed during operation")
                releases = home / "releases"
                releases.mkdir(exist_ok=True, mode=0o700)
                record = releases / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + ".json")
                ids = run([*compose, "ps", "-q"], capture_output=True, text=True).stdout.split()
                require(bool(ids), "No running TaskFlow services")
                stats = run(["docker", "stats", "--no-stream", "--format", "{{json .}}", *ids], capture_output=True, text=True).stdout
                migration = run([*compose, "exec", "-T", "postgres", "sh", "-ec", 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1\''], capture_output=True, text=True).stdout.strip()
                record.write_text(json.dumps({"release": manifest, "environment": args.target, "action": args.action, "migration": migration, "resources": [json.loads(line) for line in stats.splitlines()], "readiness": "passed", "nro": "unchanged" if before else "not installed", "stagingAcceptance": "requires separate real acceptance tests"}, indent=2))
                temporary = home / "current.json.tmp"
                temporary.write_bytes(args.manifest.read_bytes())
                temporary.replace(current)
                prune_images(releases)
            finally:
                require(nro_snapshot() == before, "NRO state changed; inspect immediately without restarting NRO")


def cli():
    try:
        main()
    except Exception as error:
        raise SystemExit("Operation stopped: " + reason(error) + "; preserve logs and inspect service readiness. No automatic data rollback was performed.") from None


if __name__ == "__main__":
    cli()
