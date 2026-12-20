#!/usr/bin/env python3
"""Validate deployment inputs without executing dotenv content or disclosing secrets."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
from urllib.parse import urlparse, parse_qs


class CheckFailed(ValueError):
    """A validation failure whose message is safe to show to the operator."""


def require(condition, message):
    if not condition:
        raise CheckFailed(message)


def read_env(path):
    values = {}
    for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        require(separator and re.fullmatch(r"[A-Z][A-Z0-9_]*", key), "Invalid dotenv entry")
        require(key not in values, "Duplicate dotenv entry: " + key)
        require(not any(c in value for c in "\r\n$`\"'"), "Use unquoted literal dotenv values")
        values[key] = value
    return values


MAILBOX = r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}"
DISPLAY_NAME = r'(?:[^<>@,;:"\\()]+|"[^"\\]+")'


def parse_sender(value):
    require(not re.search(r"[\x00-\x1f\x7f]", value), "Invalid sender address")
    match = re.fullmatch(r"(?:(" + DISPLAY_NAME + r") <(" + MAILBOX + r")>|(" + MAILBOX + r"))", value)
    require(match is not None, "Exactly one valid sender address required")
    require(not match.group(1) or match.group(1).replace('"', '').strip(), "Invalid sender display name")
    mailbox = match.group(2) or match.group(3)
    require(len(mailbox) <= 254 and len(mailbox.split("@")[0]) <= 64, "Invalid sender address")
    return mailbox.lower()


def validate_email(target, values):
    sender = parse_sender(values.get("EMAIL_FROM", ""))
    name = values.get("EMAIL_FROM_NAME", "TaskFlow").strip()
    require(1 <= len(name) <= 80, "Invalid sender display name")
    parse_sender(name + " <sender@example.test>")
    enabled = values.get("RESEND_SANDBOX_ENABLED", "false")
    recipients = values.get("RESEND_SANDBOX_RECIPIENTS", "")
    require(enabled in ("true", "false"), "Invalid sandbox opt-in")
    allow_all = values.get("EMAIL_ALLOW_ALL_RECIPIENTS", "false")
    require(allow_all in ("true", "false"), "Invalid unrestricted email opt-in")
    if allow_all == "true":
        require(enabled == "false" and not values.get("EMAIL_ALLOWED_RECIPIENTS", ""),
                "Unrestricted delivery requires an empty allowlist and sandbox disabled")
    if enabled == "true":
        require(target == "stg" and sender == "onboarding@resend.dev", "Sandbox requires STG and the Resend sandbox sender")
        require(bool(recipients), "Explicit sandbox recipients required")
        for recipient in recipients.split(","):
            require(parse_sender(recipient) == recipient.lower(), "Sandbox recipients must be bare mailboxes")
    else:
        require(not recipients, "Sandbox recipients require STG sandbox opt-in")
        require(sender.split("@")[1] != "resend.dev", "Custom sender domain required; verify it with Resend")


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
    validate_email(target, values)
    provider = values.get("EMAIL_PROVIDER", "resend")
    require(provider in ("resend", "smtp"), "Unsupported email provider")
    if provider == "smtp":
        validate_smtp(values)
    else:
        require(values.get("RESEND_API_KEY", "").startswith("re_"), "Resend API key required")
        require(values.get("RESEND_WEBHOOK_SECRET", "").startswith("whsec_")
                and values.get("RESEND_TEMPLATE_PREFIX") == "taskflow-" + target, "Environment-specific Resend configuration required")


def mailbox_list(value):
    mailboxes = value.split(",") if value else []
    for mailbox in mailboxes:
        require(parse_sender(mailbox) == mailbox.lower(), "Mailbox lists must hold bare mailboxes")
    return [mailbox.lower() for mailbox in mailboxes]


def validate_smtp(values):
    require(values.get("RESEND_SANDBOX_ENABLED", "false") == "false", "Resend sandbox requires the Resend provider")
    require(re.fullmatch(r"(?=.{1,253}$)[a-z0-9]+(?:[.-][a-z0-9]+)+", values.get("SMTP_HOST", "")), "SMTP host required")
    port = values.get("SMTP_PORT", "465")
    secure = values.get("SMTP_SECURE", "true" if port == "465" else "false")
    require((port, secure) in (("465", "true"), ("587", "false")), "Use 465 with implicit TLS or 587 with STARTTLS")
    user = parse_sender(values.get("SMTP_USER", ""))
    require(user == values["SMTP_USER"].lower(), "SMTP user must be a bare mailbox")
    password = values.get("SMTP_PASSWORD", "")
    require(bool(password) and not password.startswith("replace-"), "SMTP app password required")
    # Validate aliases even when the sender is the account itself, as config.ts does.
    aliases = mailbox_list(values.get("SMTP_ALLOWED_FROM", ""))
    sender = parse_sender(values["EMAIL_FROM"])
    require(sender == user or sender in aliases, "Sender must be the SMTP account or an allowed alias")
    mailbox_list(values.get("EMAIL_ALLOWED_RECIPIENTS", ""))
    # Same bounds as apps/api/src/config.ts, so a validated file always boots.
    for key, maximum in (("EMAIL_DAILY_LIMIT", 100000), ("EMAIL_RATE_PER_MINUTE", 1000)):
        value = values.get(key, "1")
        require(re.fullmatch(r"[1-9][0-9]{0,5}", value) and int(value) <= maximum, "Invalid " + key)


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
    hosts = [values.get(k, "") for k in ("STG_HOST", "LIVE_HOST")]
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
