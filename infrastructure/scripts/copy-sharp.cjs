const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = (directory, name = "sharp") => {
  let folder = path.dirname(require.resolve(name, { paths: [directory] }));
  while (folder !== path.dirname(folder)) {
    const metadata = path.join(folder, "package.json");
    if (
      fs.existsSync(metadata) &&
      JSON.parse(fs.readFileSync(metadata, "utf8")).name === name
    )
      return folder;
    folder = path.dirname(folder);
  }
  throw new Error(`Missing runtime package: ${name}`);
};
const source = path.join(
  root("/app/apps/api"),
  "src/build/Release",
  "sharp-linux-x64-0.35.6.node",
);
assert.ok(fs.statSync(source).isFile());
for (const directory of ["/runtime/api", "/runtime/migrate"]) {
  const target = path.join(root(directory), "src/build/Release");
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(source, path.join(target, path.basename(source)));
}
// Next's standalone tracing does not retain a locally compiled Sharp addon.
function copyPackage(name, from, modules) {
  const sourceRoot = root(from, name);
  const destination = path.join(modules, name);
  const build = path.join(sourceRoot, "src/build");
  fs.cpSync(sourceRoot, destination, {
    recursive: true,
    dereference: true,
    filter: (file) => file !== build && !file.startsWith(build + path.sep),
  });
  const metadata = JSON.parse(
    fs.readFileSync(path.join(sourceRoot, "package.json"), "utf8"),
  );
  for (const dependency of Object.keys(metadata.dependencies ?? {}))
    copyPackage(dependency, sourceRoot, path.join(destination, "node_modules"));
  return destination;
}
const webSharp = copyPackage(
  "sharp",
  "/runtime/api",
  "/app/apps/web/.next/standalone/node_modules",
);
const webBinary = path.join(
  webSharp,
  "src/build/Release",
  path.basename(source),
);
fs.mkdirSync(path.dirname(webBinary), { recursive: true });
fs.copyFileSync(source, webBinary);
// The compiled addon replaces the incompatible optional Linux x64 prebuilts.
for (const directory of [
  "/runtime/api",
  "/runtime/migrate",
  "/app/apps/web/.next/standalone",
]) {
  const store = path.join(directory, "node_modules/.pnpm");
  for (const executable of [
    "node_modules/node-gyp",
    "node_modules/.bin/node-gyp",
  ]) {
    fs.rmSync(path.join(directory, executable), {
      recursive: true,
      force: true,
    });
  }
  if (!fs.existsSync(store)) continue;
  for (const name of fs.readdirSync(store)) {
    if (
      /^@img\+sharp-(?:libvips-)?linux-x64@/.test(name) ||
      name.startsWith("node-gyp@")
    )
      fs.rmSync(path.join(store, name), { recursive: true, force: true });
  }
}
