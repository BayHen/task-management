import errno
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import operate
from validate import CheckFailed, require, read_env, validate_environment, validate_manifest, validate_gateway, parse_sender


def environment(target):
    return {
        "TASKFLOW_ENV": target, "TASKFLOW_PORT": "18081",
        "POSTGRES_PASSWORD": "a" * 64, "REDIS_PASSWORD": "b" * 64, "JWT_SECRET": "c" * 96,
        "DATABASE_URL": "postgresql://taskflow_" + target + ":" + "a" * 64 + "@postgres:5432/taskflow_" + target + "?connection_limit=5&pool_timeout=10",
        "WEB_ORIGIN": "https://" + target + ".taskflow.test", "TRUST_PROXY_HOPS": "1",
        "GOOGLE_CLIENT_ID": "test.apps.googleusercontent.com", "RESEND_API_KEY": "re_synthetic_test_only",
        "EMAIL_FROM": "test@taskflow.test", "RESEND_WEBHOOK_SECRET": "whsec_c3ludGhldGlj",
        "RESEND_TEMPLATE_PREFIX": "taskflow-" + target,
    }


def smtp_environment(target):
    values = {key: value for key, value in environment(target).items() if not key.startswith("RESEND_")}
    values.update(EMAIL_PROVIDER="smtp", SMTP_HOST="smtp.gmail.com", SMTP_PORT="465", SMTP_SECURE="true",
                  SMTP_USER="sender@taskflow.test", SMTP_PASSWORD="synthetic" + target + "apppassword",
                  EMAIL_FROM="TaskFlow <sender@taskflow.test>", EMAIL_ALLOWED_RECIPIENTS="owner@taskflow.test")
    return values


def manifest():
    return {"schema": 1, "source": "a" * 40, "platform": "linux/amd64", "images": {
        role: "ghcr.io/bayhen/taskflow-" + role + "@sha256:" + "b" * 64 for role in ("api", "worker", "web", "migrate")}}


class DeploymentTests(unittest.TestCase):
    def test_unrestricted_delivery_requires_explicit_unambiguous_opt_in(self):
        for target in ("stg",):
            for fixture in (environment, smtp_environment):
                values = {**fixture(target), "EMAIL_ALLOW_ALL_RECIPIENTS": "true", "EMAIL_ALLOWED_RECIPIENTS": ""}
                validate_environment(target, values)
                for changes in ({"EMAIL_ALLOW_ALL_RECIPIENTS": "TRUE"},
                                {"EMAIL_ALLOW_ALL_RECIPIENTS": "*"},
                                {"EMAIL_ALLOWED_RECIPIENTS": "owner@example.test"}):
                    with self.subTest(target=target, changes=changes), self.assertRaises(CheckFailed):
                        validate_environment(target, {**values, **changes})


    @unittest.skipUnless(shutil.which("docker"), "Docker CLI required for Compose rendering; no containers are started")
    def test_sandbox_compose_wiring(self):
        root = Path(__file__).resolve().parents[2]
        for target, sandbox in (("stg", True), ("stg", False)):
            values = {**environment(target), "EMAIL_ALLOWED_RECIPIENTS": "owner@custom.test"}
            values.update({role.upper() + "_IMAGE": image for role, image in manifest()["images"].items()})
            if sandbox:
                values.update(RESEND_SANDBOX_ENABLED="true", RESEND_SANDBOX_RECIPIENTS="owner@custom.test")
            inherited = {key: value for key, value in os.environ.items() if key not in values and not key.startswith(("COMPOSE_", "TASKFLOW_"))}
            with tempfile.TemporaryDirectory() as directory:
                env_file = Path(directory) / ".env"
                env_file.write_text("\n".join(key + "=" + value for key, value in values.items()))
                result = subprocess.run(["docker", "compose", "--env-file", str(env_file), "-f", str(root / "environments" / target / "compose.yaml"), "--profile", "operations", "config", "--format", "json"], env=inherited, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, "Compose rendering failed")
                config = json.loads(result.stdout)
                self.assertEqual(config["name"], "taskflow-" + target)
                self.assertNotIn("SMTP_PASSWORD", config["services"]["api"]["environment"])
                for service in ("api", "worker"):
                    runtime = config["services"][service]["environment"]
                    self.assertEqual(runtime["TASKFLOW_ENV"], target)
                    self.assertEqual(runtime["NODE_ENV"], "production")
                    self.assertEqual(runtime["EMAIL_ALLOWED_RECIPIENTS"], values["EMAIL_ALLOWED_RECIPIENTS"])
                    self.assertEqual(runtime["RESEND_WEBHOOK_SECRET"], values["RESEND_WEBHOOK_SECRET"])
                    self.assertEqual(runtime["RESEND_SANDBOX_ENABLED"], "true" if sandbox else "false")
                    self.assertEqual(runtime["RESEND_SANDBOX_RECIPIENTS"], "owner@custom.test" if sandbox else "")

    @unittest.skipUnless(shutil.which("docker"), "Docker CLI required for Compose rendering; no containers are started")
    def test_smtp_password_reaches_only_the_worker(self):
        root = Path(__file__).resolve().parents[2]
        for target, allow_all in (("stg", "false"), ("stg", "true")):
            values = {**smtp_environment(target), **{role.upper() + "_IMAGE": image for role, image in manifest()["images"].items()}}
            values["EMAIL_ALLOW_ALL_RECIPIENTS"] = allow_all
            if allow_all == "true":
                values["EMAIL_ALLOWED_RECIPIENTS"] = ""
            inherited = {key: value for key, value in os.environ.items() if key not in values and not key.startswith(("COMPOSE_", "TASKFLOW_"))}
            with tempfile.TemporaryDirectory() as directory:
                env_file = Path(directory) / ".env"
                env_file.write_text("\n".join(key + "=" + value for key, value in values.items()))
                result = subprocess.run(["docker", "compose", "--env-file", str(env_file), "-f", str(root / "environments" / target / "compose.yaml"), "config", "--format", "json"], env=inherited, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, "Compose rendering failed")
                services = json.loads(result.stdout)["services"]
                self.assertEqual(services["worker"]["environment"]["SMTP_PASSWORD"], values["SMTP_PASSWORD"])
                self.assertNotIn("SMTP_PASSWORD", services["api"]["environment"])
                for service in ("api", "worker"):
                    runtime = services[service]["environment"]
                    self.assertEqual(runtime["EMAIL_PROVIDER"], "smtp")
                    self.assertEqual(runtime["EMAIL_ALLOW_ALL_RECIPIENTS"], allow_all)
                    self.assertEqual(runtime["EMAIL_ALLOWED_RECIPIENTS"], values["EMAIL_ALLOWED_RECIPIENTS"])
                    self.assertEqual(runtime["SMTP_HOST"], "smtp.gmail.com")
                    self.assertEqual(runtime["EMAIL_FROM"], values["EMAIL_FROM"])
                self.assertNotIn("SMTP_PASSWORD", services["web"].get("environment", {}))

    def test_smtp_environment(self):
        for target in ("stg",):
            validate_environment(target, smtp_environment(target))
            validate_environment(target, {**smtp_environment(target), "SMTP_PORT": "587", "SMTP_SECURE": "false"})
            validate_environment(target, {**smtp_environment(target), "EMAIL_FROM": "alias@taskflow.test", "SMTP_ALLOWED_FROM": "alias@taskflow.test"})
            validate_environment(target, {**smtp_environment(target), "EMAIL_DAILY_LIMIT": "100000", "EMAIL_RATE_PER_MINUTE": "1000"})
            for overrides in ({"SMTP_PASSWORD": ""}, {"SMTP_PASSWORD": "replace-me"}, {"SMTP_USER": ""}, {"SMTP_HOST": ""},
                              {"SMTP_PORT": "465", "SMTP_SECURE": "false"}, {"SMTP_PORT": "587", "SMTP_SECURE": "true"}, {"SMTP_PORT": "25"},
                              {"EMAIL_FROM": "other@taskflow.test"}, {"EMAIL_ALLOWED_RECIPIENTS": "Name <a@b.test>"},
                              {"SMTP_ALLOWED_FROM": "Name <a@b.test>"},
                              {"RESEND_SANDBOX_ENABLED": "true"}, {"EMAIL_PROVIDER": "mock"}, {"EMAIL_DAILY_LIMIT": "0"},
                              {"EMAIL_DAILY_LIMIT": "100001"}, {"EMAIL_RATE_PER_MINUTE": "1001"}, {"EMAIL_RATE_PER_MINUTE": "0"}):
                with self.subTest(target=target, overrides=overrides), self.assertRaises(ValueError):
                    validate_environment(target, {**smtp_environment(target), **overrides})

    def test_provider_independent_recipient_allowlist(self):
        for target in ("stg",):
            for fixture in (environment, smtp_environment):
                for recipients in ("", "owner@custom.test,QA@CUSTOM.test"):
                    validate_environment(target, {**fixture(target), "EMAIL_ALLOWED_RECIPIENTS": recipients})

    def test_sender_parsing(self):
        for sender in ("qa@custom.test", "TaskFlow QA <qa@CUSTOM.test>", '"TaskFlow QA" <qa@custom.test>', '"QA, Team" <qa@custom.test>'):
            self.assertEqual(parse_sender(sender), "qa@custom.test")
        for sender in ("", "bad", "a@@custom.test", ".a@custom.test", "a..b@custom.test", "a@-custom.test", "a@custom", "Name <a@custom.test", "<a@custom.test>", "a@custom.test,b@custom.test", "Name <a@custom.test>, Other <b@custom.test>", "a@custom.test\r\nBcc: b@custom.test", "Name\x00 <a@custom.test>", "Name <a@custom.test> trailing", "a@custom.test\n"):
            with self.subTest(sender=sender), self.assertRaises(ValueError):
                parse_sender(sender)

    def test_staging_sandbox_opt_in(self):
        for sender in ("onboarding@resend.dev", "TaskFlow <ONBOARDING@RESEND.DEV>"):
            values = {**environment("stg"), "EMAIL_FROM": sender}
            with self.assertRaises(ValueError):
                validate_environment("stg", values)
            values.update(RESEND_SANDBOX_ENABLED="true", RESEND_SANDBOX_RECIPIENTS="owner@custom.test,QA@CUSTOM.test")
            validate_environment("stg", values)
            for overrides in ({"RESEND_SANDBOX_RECIPIENTS": ""}, {"RESEND_SANDBOX_RECIPIENTS": "*"}, {"RESEND_SANDBOX_RECIPIENTS": "Name <qa@custom.test>"}, {"RESEND_SANDBOX_RECIPIENTS": "qa@custom.test,"}, {"RESEND_SANDBOX_RECIPIENTS": "qa@custom.test\n"}, {"RESEND_SANDBOX_ENABLED": "TRUE"}, {"EMAIL_FROM": "other@resend.dev"}, {"EMAIL_FROM": "qa@custom.test"}):
                with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                    validate_environment("stg", {**values, **overrides})
        for sender in ('" " <a@custom.test>', "  <a@custom.test>", "a" * 65 + "@custom.test"):
            with self.subTest(sender=sender), self.assertRaises(ValueError):
                parse_sender(sender)

    def test_rejects_sandbox_sender_and_display_name_bypass(self):
        for target in ("stg",):
            for sender in ("qa@custom.test", "TaskFlow <qa@CUSTOM.test>"):
                validate_environment(target, {**environment(target), "EMAIL_FROM": sender})
        for sender in ("onboarding@resend.dev", "TaskFlow <onboarding@resend.dev>", "TaskFlow <ONBOARDING@RESEND.DEV>", "other@RESEND.DEV"):
            with self.subTest(sender=sender), self.assertRaises(ValueError):
                validate_environment("stg", {**environment("stg"), "EMAIL_FROM": sender})
        for target in ("stg",):
            with self.assertRaises(ValueError):
                validate_environment(target, {**environment(target), "RESEND_SANDBOX_RECIPIENTS": "qa@custom.test"})
            for name in ("a@custom.test, Team", "Bad\x00Sender", "Other <a@custom.test>", "Bad\nSender"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    validate_environment(target, {**environment(target), "EMAIL_FROM_NAME": name})

    def test_only_staging_is_deployable(self):
        validate_environment("stg", environment("stg"))
        for target, values in (("stg", environment("prod")), ("prod", environment("prod")), ("dev", environment("stg"))):
            with self.subTest(target=target), self.assertRaises(CheckFailed):
                validate_environment(target, values)
        scripts = Path(__file__).resolve().parent
        for command in (["operate.py", "deploy", "prod", "manifest"], ["validate.py", "prod", "env"], ["restore.py", "prod", "backup", "key"]):
            with self.subTest(command=command[0]):
                result = subprocess.run([sys.executable, "-B", str(scripts / command[0]), *command[1:]], capture_output=True, text=True)
                self.assertEqual(result.returncode, 2)
                self.assertIn("invalid choice: 'prod'", result.stderr)

    def test_reject_unsafe_database_secret_port_and_provider(self):
        for overrides in ({"POSTGRES_PASSWORD": "weak"}, {"REDIS_PASSWORD": "weak"}, {"JWT_SECRET": "weak"}, {"REDIS_PASSWORD": "a" * 64}):
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                validate_environment("stg", {**environment("stg"), **overrides})
        for key, value in (("DATABASE_URL", "postgresql://user:pass@public:5432/prod"), ("REDIS_PASSWORD", "replace-me"), ("JWT_SECRET", "a" * 64), ("TASKFLOW_PORT", "8080"), ("WEB_ORIGIN", "http://stg.taskflow.test"), ("GOOGLE_CLIENT_ID", ""), ("RESEND_TEMPLATE_PREFIX", "taskflow-prod")):
            values = environment("stg")
            values[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_environment("stg", values)

    def test_reject_tags_and_unexpected_registry(self):
        validate_manifest(manifest())
        for image in ("taskflow-api:latest", "ghcr.io/attacker/other@sha256:" + "a" * 64):
            release = manifest()
            release["images"]["api"] = image
            with self.assertRaises(ValueError):
                validate_manifest(release)

    def test_dotenv_is_not_shell(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.env"
            for content in ("JWT_SECRET=$(whoami)", "KEY=one\nKEY=two", "export KEY=value", 'EMAIL_FROM="TaskFlow <onboarding@resend.dev>"', "EMAIL_FROM=qa@custom.test\r\nBcc: bad@custom.test"):
                path.write_text(content)
                with self.assertRaises(ValueError):
                    read_env(path)
            path.write_text("EMAIL_FROM=TaskFlow <onboarding@resend.dev>\nRESEND_SANDBOX_ENABLED=true\nRESEND_SANDBOX_RECIPIENTS=owner@custom.test")
            values = {**environment("stg"), **read_env(path)}
            validate_environment("stg", values)

    def test_restricted_gateway(self):
        values = {"STG_HOST": "stg.taskflow.test", "LIVE_HOST": "taskflow.test", "STG_ALLOWED_CIDR": "8.8.8.8/32"}
        validate_gateway(values)
        for cidr in ("0.0.0.0/0", "::/0", "", "127.0.0.1/32"):
            with self.assertRaises(ValueError):
                validate_gateway({**values, "STG_ALLOWED_CIDR": cidr})


class OperationDiagnosticTests(unittest.TestCase):
    def test_memory_gate_fits_a_small_host_with_swap(self):
        meminfo = "MemTotal: 1000000 kB\nMemAvailable: {} kB\nSwapFree: {} kB\nHugePages_Total: 0"
        operate.require_memory(meminfo.format(262144, 786432))
        operate.require_memory(meminfo.format(1048576, 0))
        for available, swap in ((262143, 2097152), (400000, 0), (262144, 786431)):
            with self.subTest(available=available, swap=swap), self.assertRaises(CheckFailed):
                operate.require_memory(meminfo.format(available, swap))

    def test_prune_keeps_running_and_previous_release_only(self):
        def images(digit):
            return {role: image[:-64] + digit * 64 for role, image in manifest()["images"].items()}
        other = ["ghcr.io/other/taskflow-api@sha256:" + "1" * 64, "nginx@sha256:" + "1" * 64, "ghcr.io/bayhen/taskflow-api@<none>"]
        listed = [image for digit in "123" for image in images(digit).values()] + other
        with tempfile.TemporaryDirectory() as directory, patch("operate.subprocess.run") as runner:
            releases = Path(directory)
            # Release 3 was deployed twice; release 2 must stay available for rollback.
            for stamp, digit in enumerate("1233"):
                (releases / f"2026010{stamp}.json").write_text(json.dumps({"release": {"images": images(digit)}}))
            runner.return_value.stdout = "\n".join(listed)
            runner.return_value.returncode = 0
            operate.prune_images(releases)
            commands = [call.args[0] for call in runner.call_args_list]
            self.assertEqual({command[-1] for command in commands[1:]}, set(images("1").values()))
            self.assertTrue(all(command[:-1] == ["docker", "image", "rm"] for command in commands[1:]))
            with patch("builtins.print") as printed:
                runner.return_value.returncode = 1
                operate.prune_images(releases)
                self.assertEqual(printed.call_count, 4)
                printed.reset_mock()
                runner.side_effect = subprocess.CalledProcessError(1, ["docker", "synthetic-secret"])
                operate.prune_images(releases)
                (releases / "20260109.json").write_text("synthetic-secret")
                operate.prune_images(releases)
            self.assertEqual(printed.call_count, 2)
            self.assertNotIn("synthetic-secret", str(printed.call_args_list))

    def test_import_and_backup_argument_go_together(self):
        for arguments in (["import", "stg", "manifest"], ["deploy", "stg", "manifest", "--backup", "file"]):
            with self.subTest(action=arguments[0]), patch.object(sys, "argv", ["operate.py", *arguments]), self.assertRaises(CheckFailed) as caught:
                operate.main()
            self.assertIn("Import needs --backup", str(caught.exception))

    def test_require_message_is_preserved_and_valueerror_compatible(self):
        with self.assertRaises(ValueError) as caught:
            require(False, "Environment mismatch")
        self.assertIsInstance(caught.exception, CheckFailed)
        self.assertEqual(operate.reason(caught.exception), "Environment mismatch")

    def test_duplicate_names_without_values(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.env"
            path.write_text("SMTP_PASSWORD=synthetic-first-secret\nSMTP_PASSWORD=synthetic-second-secret")
            with self.assertRaises(CheckFailed) as caught:
                read_env(path)
        self.assertEqual(operate.reason(caught.exception), "Duplicate dotenv entry: SMTP_PASSWORD")

    def test_subprocess_reports_only_program_and_exit_code(self):
        for command, program in ((["/usr/bin/docker", "login", "synthetic-secret"], "docker"),
                                 (["openssl", "-pass", "pass:synthetic-secret"], "openssl"),
                                 ("docker login synthetic-secret", "subprocess")):
            with self.subTest(program=program):
                error = subprocess.CalledProcessError(17, command, output="synthetic-secret", stderr="synthetic-secret")
                self.assertEqual(operate.reason(error), program + " exited with code 17")

    def test_os_error_reports_description_and_paths_without_custom_message(self):
        error = OSError(errno.ENOENT, "synthetic-secret", "/opt/taskflow/stg/current.json")
        self.assertEqual(operate.reason(error), os.strerror(errno.ENOENT) + ": '/opt/taskflow/stg/current.json'")
        error = OSError(errno.EACCES, "synthetic-secret", "source.json", None, "destination.json")
        self.assertEqual(operate.reason(error), os.strerror(errno.EACCES) + ": 'source.json': 'destination.json'")
        self.assertEqual(operate.reason(OSError("synthetic-secret")), "OSError")

    def test_untrusted_exceptions_report_only_type(self):
        for error in (ValueError("synthetic-secret"), KeyError("synthetic-secret"),
                      TypeError("synthetic-secret"), RuntimeError("synthetic-secret"),
                      json.JSONDecodeError("synthetic-secret", "synthetic-secret", 0)):
            with self.subTest(error_type=type(error).__name__):
                self.assertEqual(operate.reason(error), type(error).__name__)

    def test_invalid_database_port_does_not_disclose_url(self):
        values = environment("stg")
        values["DATABASE_URL"] = values["DATABASE_URL"].replace(":5432/", ":synthetic-secret/")
        with self.assertRaises(ValueError) as caught:
            validate_environment("stg", values)
        self.assertNotIsInstance(caught.exception, CheckFailed)
        self.assertEqual(operate.reason(caught.exception), "ValueError")

    def test_cli_failure_exits_nonzero_with_reason_and_rollback_notice(self):
        for error, expected in ((CheckFailed("Environment mismatch"), "Environment mismatch"),
                                (subprocess.CalledProcessError(23, ["docker", "synthetic-secret"]), "docker exited with code 23"),
                                (OSError(errno.EACCES, "synthetic-secret", "/opt/taskflow/stg/.env"), os.strerror(errno.EACCES)),
                                (RuntimeError("synthetic-secret"), "RuntimeError")):
            with self.subTest(error_type=type(error).__name__), patch.object(operate, "main", side_effect=error):
                with self.assertRaises(SystemExit) as caught:
                    operate.cli()
                message = str(caught.exception)
                self.assertNotEqual(caught.exception.code, 0)
                self.assertIn("Operation stopped: " + expected, message)
                self.assertIn("No automatic data rollback was performed.", message)
                self.assertNotIn("synthetic-secret", message)
                self.assertTrue(caught.exception.__suppress_context__)

    def test_cli_process_returns_one_without_traceback_or_secret(self):
        script = ("from unittest.mock import patch; import operate; "
                  "failure = ValueError('synthetic-secret'); "
                  "mock = patch.object(operate, 'main', side_effect=failure); "
                  "mock.start(); operate.cli()")
        result = subprocess.run([sys.executable, "-B", "-c", script],
                                cwd=Path(__file__).resolve().parent, capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr.strip(), "Operation stopped: ValueError; preserve logs and inspect service readiness. No automatic data rollback was performed.")

    def test_cli_success(self):
        with patch.object(operate, "main") as main:
            operate.cli()
        main.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
