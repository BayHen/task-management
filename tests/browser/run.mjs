import { generateKeyPairSync, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const cli = require.resolve("@playwright/test/cli");
const env = { ...process.env };
delete env.TEST_GOOGLE_PRIVATE_KEY;
delete env.TEST_GOOGLE_PUBLIC_KEY;
async function run(args, environment) {
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cli, "test", "--output", `.test-build/browser-${randomUUID()}`, ...args],
      {
        env: {
          ...environment,
          NEXT_BUILD_DIR: `.test-build/next-${randomUUID()}`,
        },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Browser checks failed (${code})`)),
    );
  });
}
await run(["--grep-invert", "synthetic provider"], env);
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
await run(["google-login.spec.ts", "--grep", "synthetic provider"], {
  ...env,
  TEST_GOOGLE_PRIVATE_KEY: Buffer.from(privateKey).toString("base64"),
  TEST_GOOGLE_PUBLIC_KEY: Buffer.from(publicKey).toString("base64"),
});
