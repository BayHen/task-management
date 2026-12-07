import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 120000,
  expect: { timeout: 15000 },
  workers: 1,
  retries: 0,
  outputDir: ".test-build/browser-results",
  reporter: [
    ["list"],
    ["json", { outputFile: ".test-build/browser-results.json" }],
  ],
  use: {
    baseURL: "http://localhost:3100",
    browserName: "chromium",
    viewport: { width: 1440, height: 1000 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command:
        "pnpm --filter @taskflow/api build && node tests/browser/api-server.mjs",
      url: "http://localhost:4100/api/health/ready",
      stdout: "pipe",
      timeout: 60000,
    },
    {
      command: "pnpm --filter @taskflow/web dev --port 3100",
      url: "http://localhost:3100/login",
      env: {
        NEXT_PUBLIC_API_URL: "http://localhost:4100/api",
        NEXT_BUILD_DIR: process.env.NEXT_BUILD_DIR ?? ".test-build/next",
      },
      timeout: 60000,
    },
  ],
});
