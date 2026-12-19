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
  REDIS_URL: process.env.BROWSER_REDIS_URL ?? "redis://localhost:56379/14",
  WEB_ORIGIN: "http://localhost:3100",
  JWT_SECRET: "browser-test-only-secret-at-least-48-characters-123",
  TRUST_PROXY_HOPS: 1,
  GOOGLE_CLIENT_ID: process.env.TEST_GOOGLE_PUBLIC_KEY
    ? "synthetic.apps.googleusercontent.com"
    : undefined,
  STORAGE_DIR: fileURLToPath(
    new URL("../../.test-build/browser-uploads", import.meta.url),
  ),
});
if (process.env.TEST_GOOGLE_PUBLIC_KEY) {
  const {
    OAuth2Client,
  } = require("../../apps/api/node_modules/google-auth-library");
  const {
    CertificateFormat,
  } = require("../../apps/api/node_modules/google-auth-library/build/src/auth/oauth2client");
  const certificate = Buffer.from(
    process.env.TEST_GOOGLE_PUBLIC_KEY,
    "base64",
  ).toString("utf8");
  OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => ({
    certs: { synthetic: certificate },
    format: CertificateFormat.PEM,
  });
}
const app = await createApp(env);
// The suite registers more than the 10/min per-IP limit from one machine; each
// registration gets its own synthetic client IP. Rate limiting itself is
// covered by apps/api/test/integration.ts.
let client = 0;
app.getHttpServer().prependListener("request", (request) => {
  if (
    request.method === "POST" &&
    request.url?.split("?")[0] === "/api/auth/register"
  )
    request.headers["x-forwarded-for"] =
      `10.77.${++client >> 8}.${client & 255}`;
});
await app.listen(4100, "127.0.0.1");
