"""Focused NRO inspection and gateway safety regression tests; no real Docker calls."""
import copy
import importlib
import json
import subprocess
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

import operate


def records():
    return [["/" + name, "id-" + name, True, False, "running", 0,
             "2026-12-12T02:05:16Z", "healthy" if name.endswith("db-1") else None,
             {"80/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8080"}]}]
            for name in operate.NRO]


class InspectionTests(unittest.TestCase):
    def setUp(self):
        self.runner = patch("operate.run").start()
        self.installed = patch("operate.nro_installed", return_value=True).start()
        self.connection = patch("socket.create_connection").start()
        self.addCleanup(patch.stopall)

    def snapshot(self, data):
        self.runner.return_value.stdout = "\n".join(json.dumps(row) for row in data)
        return operate.nro_snapshot()

    def test_running_without_healthcheck_and_healthy(self):
        self.assertIsInstance(self.snapshot(records()), str)
        self.connection.assert_called_once_with(("127.0.0.1", 14445), timeout=5)
        template = self.runner.call_args_list[0].args[0][3]
        self.assertIn('index .State "Health"', template)
        self.assertIn('null', template)

    def test_dedicated_host_skips_only_when_no_nro_container_exists(self):
        self.installed.return_value = False
        self.assertIsNone(operate.nro_snapshot())
        self.runner.assert_not_called()

    def test_installed_when_any_container_exists_even_if_stopped(self):
        patch.stopall()
        for names, expected in (("", False), ("taskflow-stg-api-1\nmy-nro-web\n", False), ("nro-server\n", True), ("\n".join(operate.NRO), True)):
            with self.subTest(names=names), patch("operate.run") as runner:
                runner.return_value.stdout = names
                self.assertIs(operate.nro_installed(), expected)
                self.assertIn("--all", runner.call_args.args[0])
        with patch("operate.run", side_effect=subprocess.CalledProcessError(1, ["docker"])), self.assertRaises(subprocess.CalledProcessError):
            operate.nro_installed()

    def test_invalid_states_fail_closed(self):
        for index, value in [(7, "unhealthy"), (7, "starting"), (7, ""),
                             (2, False), (3, True), (4, "exited"), (4, "restarting"),
                             (5, -1), (5, True), (0, "/unexpected"), (1, ""), (8, None)]:
            with self.subTest(index=index, value=value):
                data = records()
                data[0][index] = value
                with self.assertRaises(ValueError):
                    self.snapshot(data)
        self.connection.assert_not_called()

    def test_null_optional_health_is_accepted(self):
        data = records()
        for row in data:
            row[7] = None
        self.assertIsInstance(self.snapshot(data), str)

    def test_malformed_and_missing_data(self):
        for data in [[], records()[:-1], [None] * 4, [{}] * 4,
                     [row[:7] for row in records()]]:
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.snapshot(data)
        self.runner.return_value.stdout = "not json"
        with self.assertRaises(ValueError):
            operate.nro_snapshot()

    def test_docker_failure_propagates(self):
        self.runner.side_effect = subprocess.CalledProcessError(1, ["docker", "inspect"])
        with self.assertRaises(subprocess.CalledProcessError):
            operate.nro_snapshot()
        self.connection.assert_not_called()

    def test_connectivity_failures_propagate(self):
        self.runner.side_effect = [types.SimpleNamespace(stdout="\n".join(map(json.dumps, records()))),
                                   subprocess.CalledProcessError(22, ["curl"])]
        with self.assertRaises(subprocess.CalledProcessError):
            operate.nro_snapshot()
        self.runner.side_effect = None
        self.connection.side_effect = OSError("connection refused")
        with self.assertRaises(OSError):
            self.snapshot(records())

    def test_snapshot_tracks_identity_restart_time_and_ports(self):
        original = self.snapshot(records())
        for index, value in [(1, "new-id"), (5, 1), (6, "2026-12-13T00:00:00Z"),
                             (8, {"80/tcp": [{"HostIp": "127.0.0.1", "HostPort": "8081"}]})]:
            data = copy.deepcopy(records())
            data[0][index] = value
            with self.subTest(index=index):
                self.assertNotEqual(original, self.snapshot(data))


class GatewayTests(unittest.TestCase):
    def setUp(self):
        with patch.dict(sys.modules, {"fcntl": MagicMock()}):
            self.gateway = importlib.import_module("gateway")

    def test_uses_corrected_guard(self):
        self.assertIs(self.gateway.nro_snapshot, operate.nro_snapshot)

    def invoke(self, snapshots):
        with patch.object(sys, "argv", ["gateway.py", "--authorize-remote-change"]), \
             patch.object(self.gateway, "Path") as path, \
             patch.object(self.gateway, "read_env", return_value={}), \
             patch.object(self.gateway, "validate_gateway"), \
             patch.object(self.gateway.os, "umask"), \
             patch.object(self.gateway, "nro_snapshot", side_effect=snapshots), \
             patch.object(self.gateway.subprocess, "run") as runner:
            (path.return_value / ".env").stat.return_value.st_mode = 0o600
            runner.return_value.stdout = "existing-gateway"
            self.gateway.main()

    def test_unchanged_snapshot_accepted(self):
        self.invoke(["snapshot", "snapshot"])

    def test_changed_snapshot_rejected(self):
        with self.assertRaisesRegex(ValueError, "NRO state changed"):
            self.invoke(["before", "after"])

    def test_initial_unhealthy_guard_rejected(self):
        with self.assertRaisesRegex(ValueError, "NRO is not healthy"):
            self.invoke([ValueError("NRO is not healthy")])

    def test_remote_authorization_required(self):
        with patch.object(sys, "argv", ["gateway.py"]), self.assertRaisesRegex(ValueError, "authorization"):
            self.gateway.main()


if __name__ == "__main__":
    unittest.main()
