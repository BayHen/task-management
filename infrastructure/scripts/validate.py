#!/usr/bin/env python3
"""Validate deployment inputs without executing dotenv content or disclosing secrets."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
from urllib.parse import urlparse, parse_qs


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_env(path):
    values = {}
    for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        require(separator and re.fullmatch(r"[A-Z][A-Z0-9_]*", key), "Invalid dotenv entry")
        require(key not in values, "Duplicate dotenv entry")
        require(not any(c in value for c in "\r\n$`\"'"), "Use unquoted literal dotenv values")
        values[key] = value
    return values


def validate_environment(target, values):
    require(target in ("stg", "prod"), "Remote DEV is prohibited")
    require(values.get("TASKFLOW_ENV") == target, "Environment mismatch")
    require(values.get("TASKFLOW_PORT") == {"stg": "18081", "prod": "18082"}[target], "Port mismatch")
    for key, size in (("POSTGRES_PASSWORD", 64), ("REDIS_PASSWORD", 64), ("JWT_SECRET", 96)):
        require(re.fullmatch(r"[a-f0-9]{%d,}" % size, values.get(key, "")), "Invalid " + key)
    require(len({values[k] for k in ("POSTGRES_PASSWORD", "REDIS_PASSWORD", "JWT_SECRET")}) == 3, "Secrets must differ")
    database = urlparse(values.get("DATABASE_URL", ""))
    require(database.scheme == "postgresql" and database.hostname == "postgres" and database.port == 5432
            and database.username == "taskflow_" + target and database.path == "/taskflow_" + target
            and database.password == values["POSTGRES_PASSWORD"], "Private database configuration mismatch")
    require(parse_qs(database.query).get("connection_limit") == ["5"], "Database pool must be bounded")
    origin = urlparse(values.get("WEB_ORIGIN", ""))
    require(origin.scheme == "https" and origin.hostname and origin.netloc == origin.hostname
            and not origin.path and not origin.query and not origin.fragment
            and not origin.hostname.endswith(".example.com"), "Set an owned HTTPS hostname")
    require(values.get("TRUST_PROXY_HOPS") == "1", "Exactly one trusted application proxy required")
    require(re.fullmatch(r"[\w-]+\.apps\.googleusercontent\.com", values.get("GOOGLE_CLIENT_ID", "")), "Google client ID required")
    require(values.get("RESEND_API_KEY", "").startswith("re_") and "@" in values.get("EMAIL_FROM", "")
            and not values["EMAIL_FROM"].endswith("@resend.dev"), "Verified Resend sender required")
    require(values.get("RESEND_WEBHOOK_SECRET", "").startswith("whsec_")
            and values.get("RESEND_TEMPLATE_PREFIX") == "taskflow-" + target, "Environment-specific Resend configuration required")


def validate_manifest(manifest, target):
    require(manifest.get("schema") == 1, "Unsupported release manifest")
    require(re.fullmatch(r"[a-f0-9]{40}", manifest.get("source", "")), "Full source SHA required")
    require(set(manifest.get("images", {})) == {"api", "web", "worker", "migrate"}, "Missing release image")
    for role, image in manifest["images"].items():
        require(re.fullmatch(r"ghcr\.io/[a-z0-9_.-]+/taskflow-" + role + r"@sha256:[a-f0-9]{64}", image), "Invalid immutable " + role + " image")
    require(manifest.get("platform") == "linux/amd64", "AMD64 release required")
    if target == "prod":
        acceptance = manifest.get("stagingAcceptance", {})
        require(acceptance.get("status") == "passed" and acceptance.get("source") == manifest["source"]
                and acceptance.get("images") == manifest["images"]
                and bool(acceptance.get("migration")) and bool(acceptance.get("evidence")), "Verified staging acceptance required")


def validate_gateway(values):
    hosts = [values.get(k, "") for k in ("STG_HOST", "PROD_HOST")]
    require(hosts[0] != hosts[1], "Distinct hostnames required")
    for host in hosts:
        require(re.fullmatch(r"(?=.{1,253}$)[a-z0-9]+(?:[.-][a-z0-9]+)+", host)
                and not host.endswith(".example.com"), "Owned DNS hostnames required")
    for cidr in values.get("STG_ALLOWED_CIDR", "").split():
        network = ipaddress.ip_network(cidr, strict=True)
        require(network.prefixlen > 0 and network.is_global, "Public tester CIDR required")
    require(bool(values.get("STG_ALLOWED_CIDR")), "Staging allowlist required")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("target", choices=["stg", "prod", "gateway"])
    parser.add_argument("env_file", type=Path)
    parser.add_argument("manifest", nargs="?", type=Path)
    args = parser.parse_args()
    if os.name != "nt":
        require(args.env_file.stat().st_mode & 0o077 == 0, "Environment file must be private (chmod 600)")
    values = read_env(args.env_file)
    if args.target == "gateway":
        validate_gateway(values)
    else:
        validate_environment(args.target, values)
        if args.manifest:
            validate_manifest(json.loads(args.manifest.read_text()), args.target)
    print("Deployment inputs validated")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, TypeError):
        raise SystemExit("Deployment validation failed; check target, private env file and release manifest")
