import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, writeFile, unlink, readFile, rm } from "node:fs/promises";
import { setDefaultCACertificates, getCACertificates } from "node:tls";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { cpuCommand, prepareCpuBaseline } from "./cpu-baseline.mjs";

const suffix = randomUUID().slice(0, 8),
  project = `taskflow-smoke-${suffix}`;
assert.match(project, /^taskflow-smoke-[a-f0-9]{8}$/);
await mkdir(".test-build", { recursive: true });
const envFile = resolve(`.test-build/containers-${suffix}.env`);
const listener = createServer();
await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const password = randomBytes(20).toString("hex"),
  origin = `https://127.0.0.1:${port}`;
const certDir = resolve(`.test-build/tls-${suffix}`);
await mkdir(certDir, { recursive: true });
const smokeEnvironment = {
  RESEND_API_KEY: "",
  RESEND_WEBHOOK_SECRET: "",
  GOOGLE_CLIENT_ID: "",
  EMAIL_FROM: "",
  POSTGRES_PASSWORD: password,
  DATABASE_URL: `postgresql://taskflow:${password}@postgres:5432/taskflow`,
  JWT_SECRET: randomBytes(48).toString("hex"),
  WEB_ORIGIN: origin,
  TASKFLOW_HTTPS_PORT: String(port),
  TASKFLOW_HTTP_PORT: "0",
  TASKFLOW_TLS_DIR: certDir.replaceAll("\\", "/"),
};
const dockerEnvironment = { ...process.env, ...smokeEnvironment };
await writeFile(
  envFile,
  Object.entries(smokeEnvironment)
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
  { mode: 0o600 },
);
const args = [
  "compose",
  "--env-file",
  envFile,
  "-f",
  "compose.production.yaml",
  "-f",
  "compose.staging.yaml",
  "-f",
  "compose.tls.yaml",
  "-p",
  project,
];
function compose(...command) {
  return execFileSync("docker", [...args, ...command], {
    env: dockerEnvironment,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 10 * 1024 * 1024,
  });
}
async function run(command) {
  await new Promise((resolve, reject) => {
    const child = spawn("docker", [...args, ...command], {
      env: dockerEnvironment,
      windowsHide: true,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Docker ${command[0]} failed (${code})`)),
    );
  });
}
const base = origin;
async function request(path, { token, body, method } = {}) {
  const multipart = body instanceof FormData;
  return fetch(base + "/api" + path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      Origin: origin,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(multipart ? {} : { "Content-Type": "application/json" }),
    },
    body:
      body === undefined ? undefined : multipart ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
}
async function json(path, options, expected = 200) {
  const response = await request(path, options);
  assert.equal(response.status, expected, path);
  return response.json();
}
async function ready(path = "/api/health/ready") {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(base + path, {
        signal: AbortSignal.timeout(20000),
      });
      await response.arrayBuffer();
      if (response.ok) return;
    } catch {
      /* Container may still be restarting. */
    }
    await setTimeout(500);
  }
  throw new Error(`Container readiness timed out: ${path}`);
}
let reservedWebAddress = false;
const cpuBaseline = process.argv.includes("--cpu-baseline");
const cpuVolume = `${project}-cpu`;
const cpuFile = resolve(`.test-build/cpu-${suffix}.json`);
const runtimeContainers = [];
try {
  if (cpuBaseline) {
    prepareCpuBaseline(cpuVolume);
    const services = Object.fromEntries(
      ["api", "worker", "web", "migrate"].map((service) => [
        service,
        {
          entrypoint: [...cpuCommand, "/usr/local/bin/node"],
          command:
            service === "web"
              ? ["apps/web/server.js"]
              : service === "migrate"
                ? ["node_modules/prisma/build/index.js", "migrate", "deploy"]
                : ["dist/main.js"],
          volumes: [`${cpuVolume}:/cpu:ro`],
          ulimits: { core: { soft: 0, hard: 0 } },
          ...(service === "migrate"
            ? {
                environment: {
                  PRISMA_SCHEMA_ENGINE_BINARY: "/cpu/cpu-schema-engine",
                },
              }
            : {}),
          ...(["api", "worker", "web"].includes(service)
            ? {
                healthcheck: {
                  test: [
                    "CMD",
                    ...cpuCommand,
                    "/usr/local/bin/node",
                    "-e",
                    `fetch('http://127.0.0.1:${service === "web" ? "3000/login" : "4000/api/health/ready"}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
                  ],
                },
              }
            : {}),
        },
      ]),
    );
    await writeFile(
      cpuFile,
      JSON.stringify({
        services,
        volumes: { [cpuVolume]: { external: true } },
      }),
    );
    args.push("-f", cpuFile);
  }
  const configuration = JSON.parse(compose("config", "--format", "json"));
  assert.ok(
    ["migrate", "api", "worker"].every(
      (service) =>
        configuration.services[service].environment.DATABASE_URL ===
        smokeEnvironment.DATABASE_URL,
    ),
    "Smoke containers must use the isolated PostgreSQL service regardless of inherited environment",
  );
  assert.ok(
    ["api", "worker"].every(
      (service) =>
        configuration.services[service].environment.JWT_SECRET ===
          smokeEnvironment.JWT_SECRET &&
        configuration.services[service].environment.WEB_ORIGIN === origin,
    ),
    "Smoke authentication must use isolated test settings",
  );
  await run(["build"]);
  for (const role of ["api", "web", "migrate"]) {
    const name = `${project}-runtime-${role}`;
    runtimeContainers.push(name);
    const script = await readFile("tests/runtime-image.cjs", "utf8");
    const result = JSON.parse(
      execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "--name",
          name,
          "-i",
          "--network",
          "none",
          "--ulimit",
          "core=0",
          ...(cpuBaseline
            ? ["-v", `${cpuVolume}:/cpu:ro`, "--entrypoint", cpuCommand[0]]
            : ["--entrypoint", "node"]),
          `taskflow-${role}:local`,
          ...(cpuBaseline
            ? [...cpuCommand.slice(1), "/usr/local/bin/node"]
            : []),
          "-",
          role,
          "native",
        ],
        { input: script, encoding: "utf8", windowsHide: true, timeout: 120000 },
      ).trim(),
    );
    assert.equal(result.role, role);
    assert.equal(result.runtime, "native");
    console.log(JSON.stringify({ ...result, emulated: cpuBaseline }));
  }
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--user",
      "0:0",
      "-v",
      `${certDir}:/certs`,
      "--entrypoint",
      "sh",
      "taskflow-api:local",
      "-ec",
      "openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1,DNS:localhost -keyout /certs/privkey.pem -out /certs/fullchain.pem && chmod 644 /certs/*.pem",
    ],
    { windowsHide: true, stdio: "pipe" },
  );
  setDefaultCACertificates([
    ...getCACertificates("default"),
    await readFile(resolve(certDir, "fullchain.pem"), "utf8"),
  ]);
  await run(["up", "-d", "--wait", "--wait-timeout", "150"]);
  await ready();
  const httpPort = compose("port", "proxy", "8080").trim().split(":").at(-1);
  const redirect = await fetch(`http://127.0.0.1:${httpPort}/login`, {
    redirect: "manual",
  });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), origin + "/login");
  const web = await fetch(base + "/login");
  assert.match(
    web.headers.get("strict-transport-security"),
    /max-age=31536000/,
  );
  assert.equal(web.status, 200);
  assert.ok(web.headers.get("content-security-policy"));
  await web.arrayBuffer();
  assert.deepEqual(await json("/auth/google/config"), { clientId: null });
  const register = async (name) => {
    const response = await request("/auth/register", {
      body: {
        email: `${name}-${suffix}@example.test`,
        password: "synthetic-container-password-12345",
        name,
        workspaceName: `${name} workspace`,
      },
    });
    assert.equal(response.status, 201);
    const cookies = response.headers.getSetCookie().join(";");
    assert.match(cookies, /HttpOnly/);
    assert.match(cookies, /Secure/);
    assert.match(cookies, /SameSite=Strict/i);
    return (await response.json()).accessToken;
  };
  const token = await register("Owner"),
    memberToken = await register("Member");
  const apiRequire = createRequire(resolve("apps/api/package.json"));
  const sharp = apiRequire("sharp");
  for (const format of ["png", "jpeg", "webp"]) {
    const bytes = await sharp({
      create: { width: 80, height: 100, channels: 3, background: "red" },
    })
      .toFormat(format)
      .toBuffer();
    const avatar = new FormData();
    avatar.set(
      "file",
      new Blob([bytes], { type: `image/${format}` }),
      `avatar.${format}`,
    );
    assert.equal(
      (await request("/profile/avatar", { token, body: avatar })).status,
      201,
    );
    const response = await request("/profile/avatar", { token });
    assert.equal(response.status, 200);
    const meta = await sharp(
      Buffer.from(await response.arrayBuffer()),
    ).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
    assert.equal(meta.exif, undefined);
  }
  for (const bytes of [
    Buffer.from("MZ executable"),
    Buffer.from("<svg/>"),
    Buffer.from([255, 216, 255]),
    Buffer.alloc(5 * 1024 * 1024 + 1),
    await sharp({
      create: { width: 4100, height: 4100, channels: 3, background: "white" },
    })
      .png()
      .toBuffer(),
  ]) {
    const avatar = new FormData();
    avatar.set("file", new Blob([bytes]), "untrusted.png");
    assert.equal(
      (await request("/profile/avatar", { token, body: avatar })).status,
      bytes.length > 5 * 1024 * 1024 ? 413 : 400,
    );
  }
  const wid = (await json("/workspaces", { token }))[0].workspace.id;
  const memberId = (await json("/auth/me", { token: memberToken })).id;
  const { io } = createRequire(resolve("apps/api/package.json"))(
    "socket.io-client",
  );
  const socket = io(base, {
    path: "/api/realtime",
    transports: ["websocket"],
    auth: { token },
    extraHeaders: { Origin: origin },
    reconnection: false,
    timeout: 10000,
    ca: await readFile(resolve(certDir, "fullchain.pem")),
  });
  try {
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    assert.equal(
      await socket
        .timeout(10000)
        .emitWithAck("subscribe", { workspaceId: wid }),
      true,
    );
    assert.equal(
      await socket
        .timeout(10000)
        .emitWithAck("subscribe", { workspaceId: randomUUID() }),
      false,
    );
  } finally {
    socket.disconnect();
  }

  assert.match(wid, /^[a-f0-9-]{36}$/);
  assert.match(memberId, /^[a-f0-9-]{36}$/);
  execFileSync(
    "docker",
    [
      ...args,
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      "taskflow",
      "-d",
      "taskflow",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    {
      input: `INSERT INTO "Membership" ("userId", "workspaceId", role) VALUES ('${memberId}', '${wid}', 'MEMBER');`,
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  const p = await json(
    `/workspaces/${wid}/projects`,
    { token, body: { name: "Container project", visibility: "PRIVATE" } },
    201,
  );
  await json(
    `/workspaces/${wid}/projects/${p.id}/members`,
    { token, body: { userId: memberId, version: p.version } },
    201,
  );
  const task = await json(
    `/workspaces/${wid}/projects/${p.id}/tasks`,
    { token, body: { title: "Công việc container", assigneeIds: [memberId] } },
    201,
  );
  const taskPath = `/workspaces/${wid}/projects/${p.id}/tasks/${task.id}`;
  const file = new FormData();
  const content = "Synthetic container attachment — tiếng Việt";
  file.set("file", new Blob([content], { type: "text/plain" }), "fixture.txt");
  const attachment = await json(
    taskPath + "/attachments",
    { token, body: file },
    201,
  );
  const attachmentPath = taskPath + "/attachments/" + attachment.id;
  assert.equal(
    await (await request(attachmentPath, { token })).text(),
    content,
  );
  assert.equal((await request(attachmentPath)).status, 401);
  assert.equal(
    (await json(`/workspaces/${wid}/search?q=cong%20viec`, { token }))[0].id,
    task.id,
  );
  const report = await request(
    `/workspaces/${wid}/reports/export/xlsx?kind=overview`,
    { token },
  );
  assert.equal(report.status, 200);
  assert.equal(
    Buffer.from(await report.arrayBuffer())
      .subarray(0, 2)
      .toString(),
    "PK",
  );
  let notified = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const data = await json(`/workspaces/${wid}/notifications`, {
      token: memberToken,
    });
    if (data.items.some((item) => item.taskId === task.id)) {
      notified = true;
      break;
    }
    await setTimeout(500);
  }
  assert.ok(notified, "Redis worker must deliver the in-app assignment event");
  const privateQuery = `private-search-${suffix}`;
  assert.equal(
    (await request(`/workspaces/${wid}/search?q=${privateQuery}`, { token }))
      .status,
    200,
  );
  await setTimeout(100);
  assert.ok(
    !compose("logs", "api", "proxy").includes(privateQuery),
    "Search terms must not enter API or proxy logs",
  );
  for (const service of ["api", "web", "worker", "proxy"]) {
    const cid = compose("ps", "-q", service).trim();
    const user = execFileSync(
      "docker",
      ["inspect", cid, "--format", "{{.Config.User}}"],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    assert.ok(
      user && user !== "root" && user !== "0",
      `${service} must run without root`,
    );
  }
  for (const service of ["postgres", "redis"]) {
    const cid = compose("ps", "-q", service).trim();
    const ports = JSON.parse(
      execFileSync(
        "docker",
        ["inspect", cid, "--format", "{{json .HostConfig.PortBindings}}"],
        { encoding: "utf8", windowsHide: true },
      ),
    );
    assert.ok(
      !ports || Object.keys(ports).length === 0,
      "Database services must not publish host ports",
    );
  }
  const webContainer = compose("ps", "-q", "web").trim();
  const oldWebAddress = execFileSync(
    "docker",
    [
      "inspect",
      webContainer,
      "--format",
      `{{(index .NetworkSettings.Networks "${project}_backend").IPAddress}}`,
    ],
    { encoding: "utf8", windowsHide: true },
  ).trim();
  compose("stop", "web");
  compose("rm", "-f", "web");
  // Occupy the old address so recovery cannot pass by accidentally reusing it.
  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      `${project}-old-web-ip`,
      "--label",
      `com.docker.compose.project=${project}`,
      "--label",
      "com.docker.compose.service=ip-reservation",
      "--network",
      `${project}_backend`,
      "--ip",
      oldWebAddress,
      "--entrypoint",
      "sleep",
      "taskflow-api:local",
      "300",
    ],
    { windowsHide: true, stdio: "pipe" },
  );
  reservedWebAddress = true;
  compose("up", "-d", "--no-deps", "--wait", "web");
  const newWebContainer = compose("ps", "-q", "web").trim();
  const newWebAddress = execFileSync(
    "docker",
    [
      "inspect",
      newWebContainer,
      "--format",
      `{{(index .NetworkSettings.Networks "${project}_backend").IPAddress}}`,
    ],
    { encoding: "utf8", windowsHide: true },
  ).trim();
  assert.notEqual(
    newWebAddress,
    oldWebAddress,
    "Regression must change the web upstream IP",
  );
  compose("restart", "api", "worker");
  await ready();
  assert.equal(
    await (await request(attachmentPath, { token })).text(),
    content,
  );
  assert.equal(
    (await json(`/workspaces/${wid}/reports?kind=overview`, { token })).rows[0]
      .tasks,
    1,
  );
  await ready("/login");
  assert.equal((await fetch(base + "/login")).status, 200);
  compose(
    "exec",
    "-T",
    "api",
    "sh",
    "-ec",
    "mkdir /tmp/attachment-restore && tar -C /data/uploads -czf /tmp/attachments.tgz . && tar -C /tmp/attachment-restore -xzf /tmp/attachments.tgz",
  );
  compose(
    "exec",
    "-T",
    "api",
    "node",
    "-e",
    "const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');const hashes=dir=>fs.readdirSync(dir,{recursive:true}).filter(p=>fs.statSync(path.join(dir,p)).isFile()).sort().map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,p))).digest('hex')]);const source=hashes('/data/uploads');assert.ok(source.length>0);assert.deepEqual(hashes('/tmp/attachment-restore'),source);",
  );
  compose(
    "exec",
    "-T",
    "postgres",
    "pg_dump",
    "-U",
    "taskflow",
    "-d",
    "taskflow",
    "-Fc",
    "-f",
    "/tmp/taskflow-smoke.dump",
  );
  compose(
    "exec",
    "-T",
    "postgres",
    "createdb",
    "-U",
    "taskflow",
    "smoke_restore_test",
  );
  compose(
    "exec",
    "-T",
    "postgres",
    "pg_restore",
    "-U",
    "taskflow",
    "--dbname=smoke_restore_test",
    "--no-owner",
    "--exit-on-error",
    "/tmp/taskflow-smoke.dump",
  );
  const count = compose(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "taskflow",
    "-d",
    "smoke_restore_test",
    "-Atc",
    'SELECT count(*) FROM "Workspace"',
  ).trim();
  assert.equal(count, "2");
  compose("stop", "postgres");
  assert.equal((await request("/health/ready")).status, 503);
  compose("start", "postgres");
  await ready();
  compose("stop", "redis");
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await request("/health/ready")).status === 503) break;
    await setTimeout(200);
  }
  assert.equal((await request("/health/ready")).status, 503);
  compose("start", "redis");
  await ready();
  console.log(
    "PASS: production container builds, migrations, proxy/web/API/worker connectivity, secure sessions, private uploads, search/export, non-root runtime, unpublished DB ports, restart persistence, upstream DNS after IP change and synthetic backup/restore; locally trusted TLS/redirect and Redis recovery; public TLS and live providers remain external",
  );
} catch (error) {
  try {
    console.error(
      compose("ps", "--all"),
      compose(
        "logs",
        "--tail",
        "35",
        "migrate",
        "api",
        "worker",
        "web",
        "proxy",
      ),
    );
  } catch {
    /* The original failure remains authoritative. */
  }
  throw error;
} finally {
  assert.match(project, /^taskflow-smoke-[a-f0-9]{8}$/);
  for (const name of runtimeContainers) {
    try {
      execFileSync("docker", ["rm", "-f", name], {
        stdio: "pipe",
        windowsHide: true,
      });
    } catch (error) {
      if (!String(error.stderr).includes("No such container")) throw error;
    }
  }
  if (reservedWebAddress)
    execFileSync("docker", ["rm", "-f", `${project}-old-web-ip`], {
      windowsHide: true,
      stdio: "pipe",
    });
  await run(["down", "-v", "--remove-orphans"]);
  await unlink(envFile);
  await rm(certDir, { recursive: true, force: true });
  if (cpuBaseline) {
    execFileSync("docker", ["volume", "rm", cpuVolume], {
      stdio: "pipe",
      windowsHide: true,
    });
    await rm(cpuFile, { force: true });
  }
}
