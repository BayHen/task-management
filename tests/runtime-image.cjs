const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { performance } = require("node:perf_hooks");
const { existsSync } = require("node:fs");
assert.equal(existsSync("/usr/bin/gcc"), false);
assert.throws(() => require.resolve("node-gyp"), { code: "MODULE_NOT_FOUND" });
const role = process.argv[2];
const load =
  role === "web"
    ? createRequire(
        require.resolve("next/package.json", { paths: ["/app/apps/web"] }),
      )
    : require;
const sharp = load("sharp");
assert.equal(sharp.versions.sharp, "0.35.6");
if (process.argv[3] === "native") {
  assert.ok(
    Object.values(require.cache).some(
      (module) =>
        module.filename.endsWith("/sharp.cjs") &&
        module.exports.libvipsVersion?.().isGlobal === true &&
        module.exports.libvipsVersion().isWasm === false,
    ),
    "Sharp must select the source-built addon and custom baseline libvips",
  );
}
(async () => {
  const start = performance.now();
  for (const format of ["jpeg", "png", "webp"]) {
    const input = await sharp({
      create: { width: 800, height: 600, channels: 3, background: "red" },
    })
      .toFormat(format)
      .toBuffer();
    const output = await sharp(input, {
      limitInputPixels: 16000000,
      failOn: "warning",
    })
      .rotate()
      .resize(512, 512, { fit: "cover" })
      .webp({ quality: 85 })
      .toBuffer();
    const meta = await sharp(output).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
  }
  const imageProcessingMs = Math.round(performance.now() - start);
  if (role === "api") {
    const argon2 = require("argon2");
    const hash = await argon2.hash("synthetic-cpu-test");
    assert.ok(await argon2.verify(hash, "synthetic-cpu-test"));
  }
  console.log(
    JSON.stringify({
      role,
      runtime: process.argv[3],
      imageProcessingMs,
      maxRssKiB: process.resourceUsage().maxRSS,
      versions: sharp.versions,
    }),
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
