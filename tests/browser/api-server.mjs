import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { createApp } = require("../../apps/api/dist/app.js");
const { parseEnv } = require("../../apps/api/dist/config.js");
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated browser test database required");
process.env.DATABASE_URL = database;
const env = parseEnv({
  NODE_ENV: "test",
  DATABASE_URL: database,
  REDIS_URL: "redis://localhost:56379/14",
  WEB_ORIGIN: "http://localhost:3100",
  JWT_SECRET: "browser-test-only-secret-at-least-48-characters-123",
  STORAGE_DIR: fileURLToPath(
    new URL("../../.test-build/browser-uploads", import.meta.url),
  ),
});
const app = await createApp(env);
await app.listen(4100, "127.0.0.1");
