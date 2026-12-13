import { execFileSync } from "node:child_process";

export const cpuCommand = ["/cpu/qemu-x86_64-static", "-cpu", "qemu64"];

export function prepareCpuBaseline(volume) {
  const docker = (...args) =>
    execFileSync("docker", args, { stdio: "inherit", windowsHide: true });
  docker(
    "build",
    "--platform",
    "linux/amd64",
    "--target",
    "cpu-test-tools",
    "-t",
    "taskflow-cpu-test-tools:local",
    ".",
  );
  docker(
    "run",
    "--rm",
    "--network",
    "none",
    "--entrypoint",
    "/usr/bin/qemu-x86_64-static",
    "taskflow-cpu-test-tools:local",
    "-cpu",
    "qemu64",
    "/usr/local/bin/cpu-baseline",
  );
  docker(
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    `${volume}:/cpu`,
    "--entrypoint",
    "cp",
    "taskflow-cpu-test-tools:local",
    "/usr/bin/qemu-x86_64-static",
    "/usr/local/bin/cpu-schema-engine",
    "/cpu/",
  );
}
