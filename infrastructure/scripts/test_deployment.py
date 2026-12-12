import copy
from pathlib import Path
import tempfile
import unittest
from validate import read_env, validate_environment, validate_manifest, validate_gateway


def environment(target):
    return {
        "TASKFLOW_ENV": target, "TASKFLOW_PORT": "18081" if target == "stg" else "18082",
        "POSTGRES_PASSWORD": "a" * 64, "REDIS_PASSWORD": "b" * 64, "JWT_SECRET": "c" * 96,
        "DATABASE_URL": "postgresql://taskflow_" + target + ":" + "a" * 64 + "@postgres:5432/taskflow_" + target + "?connection_limit=5&pool_timeout=10",
        "WEB_ORIGIN": "https://" + target + ".taskflow.test", "TRUST_PROXY_HOPS": "1",
        "GOOGLE_CLIENT_ID": "test.apps.googleusercontent.com", "RESEND_API_KEY": "re_synthetic_test_only",
        "EMAIL_FROM": "test@taskflow.test", "RESEND_WEBHOOK_SECRET": "whsec_c3ludGhldGlj",
        "RESEND_TEMPLATE_PREFIX": "taskflow-" + target,
    }


def manifest():
    return {"schema": 1, "source": "a" * 40, "platform": "linux/amd64", "images": {
        role: "ghcr.io/bayhen/taskflow-" + role + "@sha256:" + "b" * 64 for role in ("api", "worker", "web", "migrate")}}


class DeploymentTests(unittest.TestCase):
    def test_independent_targets(self):
        for target in ("stg", "prod"):
            validate_environment(target, environment(target))
            with self.assertRaises(ValueError):
                validate_environment(target, environment("prod" if target == "stg" else "stg"))
        with self.assertRaises(ValueError):
            validate_environment("dev", environment("stg"))

    def test_reject_unsafe_database_secret_port_and_provider(self):
        for key, value in (("DATABASE_URL", "postgresql://user:pass@public:5432/prod"), ("REDIS_PASSWORD", "replace-me"), ("JWT_SECRET", "a" * 64), ("TASKFLOW_PORT", "8080"), ("WEB_ORIGIN", "http://stg.taskflow.test"), ("GOOGLE_CLIENT_ID", ""), ("RESEND_TEMPLATE_PREFIX", "taskflow-prod")):
            values = environment("stg")
            values[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_environment("stg", values)

    def test_production_requires_identical_accepted_images(self):
        release = manifest()
        validate_manifest(release, "stg")
        with self.assertRaises(ValueError):
            validate_manifest(release, "prod")
        release["stagingAcceptance"] = {"status": "passed", "source": release["source"], "images": copy.deepcopy(release["images"]), "migration": "synthetic", "evidence": "operator-reviewed-real-staging-tests"}
        validate_manifest(release, "prod")
        release["images"]["web"] = release["images"]["web"].replace("b" * 64, "c" * 64)
        with self.assertRaises(ValueError):
            validate_manifest(release, "prod")

    def test_reject_tags_and_unexpected_registry(self):
        for image in ("taskflow-api:latest", "ghcr.io/attacker/other@sha256:" + "a" * 64):
            release = manifest()
            release["images"]["api"] = image
            with self.assertRaises(ValueError):
                validate_manifest(release, "stg")

    def test_dotenv_is_not_shell(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.env"
            for content in ("JWT_SECRET=$(whoami)", "KEY=one\nKEY=two", "export KEY=value"):
                path.write_text(content)
                with self.assertRaises(ValueError):
                    read_env(path)

    def test_restricted_gateway(self):
        values = {"STG_HOST": "stg.taskflow.test", "PROD_HOST": "taskflow.test", "STG_ALLOWED_CIDR": "8.8.8.8/32"}
        validate_gateway(values)
        for cidr in ("0.0.0.0/0", "::/0", "", "127.0.0.1/32"):
            with self.assertRaises(ValueError):
                validate_gateway({**values, "STG_ALLOWED_CIDR": cidr})


if __name__ == "__main__":
    unittest.main()
