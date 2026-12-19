import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Replaces prose rules: controllers must be registered in createApp, integration suites in test:integration.
const apiRoot = join(__dirname, "..");
const read = (path: string) => readFileSync(join(apiRoot, path), "utf8");

describe("registration", () => {
  it("registers every @Controller class in createApp", () => {
    const app = read("src/app.ts");
    // Comments are stripped so a commented-out entry does not count as registered.
    const registered = app
      .slice(app.indexOf("controllers: ["), app.indexOf("providers: ["))
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const declared = readdirSync(join(apiRoot, "src"), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) =>
        read(`src/${file}`)
          .split(/@Controller\s*\(/)
          .slice(1)
          .map(
            (segment) =>
              /\bclass\s+(\w+)/.exec(segment)?.[1] ?? `<unnamed in ${file}>`,
          ),
      );
    expect(declared.length).toBeGreaterThan(0);
    expect(
      declared.filter((name) => !new RegExp(`\\b${name}\\b`).test(registered)),
    ).toEqual([]);
  });

  it("runs every integration suite in test:integration", () => {
    const script =
      (JSON.parse(read("package.json")) as { scripts: Record<string, string> })
        .scripts["test:integration"] ?? "";
    const suites = readdirSync(join(apiRoot, "test")).filter((file) =>
      /(^|\.)integration\.ts$/.test(file),
    );
    expect(suites.length).toBeGreaterThan(0);
    expect(
      suites.filter(
        (file) =>
          !script.includes(`.test-build/test/${file.replace(/\.ts$/, ".js")}`),
      ),
    ).toEqual([]);
  });
});
