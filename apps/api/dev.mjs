import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const compiler = require.resolve("typescript/bin/tsc");
const first = spawnSync(
  process.execPath,
  [compiler, "-p", "tsconfig.build.json"],
  { stdio: "inherit" },
);
if (first.status !== 0) process.exit(first.status ?? 1);
const watcher = spawn(
  process.execPath,
  [compiler, "-p", "tsconfig.build.json", "--watch"],
  { stdio: "inherit" },
);
const server = spawn(process.execPath, ["--watch", "dist/main.js"], {
  stdio: "inherit",
});
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  watcher.kill();
  server.kill();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
watcher.on("exit", (code) => {
  stop();
  process.exitCode = code ?? 0;
});
server.on("exit", (code) => {
  stop();
  process.exitCode = code ?? 0;
});
