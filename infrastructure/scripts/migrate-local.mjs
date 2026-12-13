import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export function localMigrationAllowed(env) {
  try {
    const url = new URL(env.DATABASE_URL);
    return (
      env.NODE_ENV !== "production" &&
      (!env.TASKFLOW_ENV || env.TASKFLOW_ENV === "dev") &&
      ["postgres:", "postgresql:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      (url.pathname === "/taskflow" || /^\/[a-z0-9_]+_test$/.test(url.pathname))
    );
  } catch {
    return false;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const api = new URL("../../apps/api/", import.meta.url);
  const require = createRequire(new URL("package.json", api));
  require("dotenv").config({
    path: fileURLToPath(new URL("../../.env", import.meta.url)),
    quiet: true,
  });
  if (!localMigrationAllowed(process.env)) {
    console.error(
      "Local migrations require a loopback DEV/test database. Use controlled deployment operations for VPS migrations.",
    );
    process.exitCode = 1;
  } else {
    const child = spawnSync(
      process.execPath,
      [require.resolve("prisma/build/index.js"), "migrate", "deploy"],
      {
        cwd: fileURLToPath(api),
        stdio: "inherit",
        windowsHide: true,
      },
    );
    process.exitCode = child.status ?? 1;
  }
}
