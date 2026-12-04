import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { config } from "dotenv";
import { JwtService } from "@nestjs/jwt";
import { Prisma } from "@prisma/client";
import { chromium } from "@playwright/test";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { AnalyticsService } from "../src/analytics.service";
import { WorkloadService } from "../src/workload.service";
import { ReportService } from "../src/report.service";
import { SearchService } from "../src/search.service";
import { defaultTaskStatuses } from "../src/task-workflow";
import { hashToken, newToken } from "../src/security";
import { analyticsQuery, analyticsScope } from "../src/analytics-input";
import { PermissionService } from "../src/permission.service";

config({ path: "../../.env", quiet: true });
function quantiles(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50Ms: +sorted[Math.ceil(sorted.length * 0.5) - 1]!.toFixed(2),
    p95Ms: +sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(2),
  };
}
async function run() {
  if (
    process.env.NODE_ENV === "production" ||
    !new URL(process.env.DATABASE_URL!).pathname.endsWith("_test")
  )
    throw new Error("Dedicated test database required");
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    WEB_ORIGIN: "http://localhost:3100",
    RESEND_API_KEY: undefined,
    EMAIL_FROM: undefined,
  });
  const app = await createApp(env);
  app.useLogger(false);
  await app.listen(4100, "127.0.0.1");
  const db = app.get(PrismaService),
    wid = randomUUID(),
    users = Array.from({ length: 25 }, () => randomUUID());
  const refresh = newToken();
  const webRequire = createRequire(resolve("../web/package.json"));
  const web = spawn(
    process.execPath,
    [webRequire.resolve("next/dist/bin/next"), "dev", "--port", "3100"],
    {
      cwd: resolve("../web"),
      env: {
        ...process.env,
        NODE_ENV: "development",
        NEXT_PUBLIC_API_URL: "http://localhost:4100/api",
      },
      windowsHide: true,
      stdio: "ignore",
    },
  );
  const browser = await chromium.launch();
  const label = process.argv[2] ?? "baseline";
  try {
    await db.user.createMany({
      data: users.map((id, index) => ({
        id,
        email: `${id}@example.test`,
        name: `Benchmark ${index}`,
      })),
    });
    await db.workspace.create({
      data: { id: wid, name: "Isolated performance fixture" },
    });
    await db.membership.createMany({
      data: users.map((userId, index) => ({
        userId,
        workspaceId: wid,
        role: index === 0 ? "OWNER" : "MEMBER",
        capacityMinutesPerWeek: 2400,
      })),
    });
    const projects: { id: string; todo: string; done: string }[] = [];
    for (let i = 0; i < 3; i++) {
      const project = await db.project.create({
        data: {
          workspaceId: wid,
          ownerId: users[0]!,
          name: `Benchmark ${i}`,
          visibility: i === 2 ? "PRIVATE" : "WORKSPACE",
        },
      });
      await db.projectTaskStatus.createMany({
        data: defaultTaskStatuses(project.id, wid),
      });
      await db.projectMember.createMany({
        data: users.map((userId) => ({
          workspaceId: wid,
          projectId: project.id,
          userId,
        })),
      });
      const statuses = await db.projectTaskStatus.findMany({
        where: { projectId: project.id },
      });
      projects.push({
        id: project.id,
        todo: statuses.find((s) => s.category === "TODO")!.id,
        done: statuses.find((s) => s.category === "DONE")!.id,
      });
    }
    const session = await db.session.create({
      data: {
        userId: users[0]!,
        familyId: randomUUID(),
        refreshHash: hashToken(refresh),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    const token = await app.get(JwtService).signAsync(
      { sub: users[0]!, sid: session.id },
      {
        secret: env.JWT_SECRET,
        algorithm: "HS256",
        issuer: "taskflow-api",
        audience: "taskflow-web",
        expiresIn: "1h",
      },
    );
    const headers = { Authorization: `Bearer ${token}` };
    const base = `http://localhost:4100/api/workspaces/${wid}`;
    let webReady = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const response = await fetch("http://localhost:3100/login");
        await response.arrayBuffer();
        if (response.ok) {
          webReady = true;
          break;
        }
      } catch {
        /* Next.js may still be compiling. */
      }
      await setTimeout(500);
    }
    assert.ok(webReady, "Benchmark web must start");
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: "taskflow_refresh",
        value: refresh,
        domain: "localhost",
        path: "/api/auth",
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const page = await context.newPage();
    const apiRequests = new Map<string, number>();
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== "http://localhost:4100") return;
      apiRequests.set(url.pathname, (apiRequests.get(url.pathname) ?? 0) + 1);
    });
    let created = 0;
    for (const size of [100, 1000, 10000, 50000]) {
      while (created < size) {
        const batch = Math.min(1000, size - created);
        const tasks: Prisma.TaskCreateManyInput[] = Array.from(
          { length: batch },
          (_, offset) => {
            const i = created + offset,
              p = projects[i % 3]!,
              done = i % 4 === 0;
            return {
              id: randomUUID(),
              workspaceId: wid,
              projectId: p.id,
              title: `Công việc ${i}`,
              workflowStatusId: done ? p.done : p.todo,
              status: done ? "DONE" : "TODO",
              priority: i % 5 === 0 ? "URGENT" : "MEDIUM",
              dueAt: new Date(Date.now() + 2 * 86400000),
              completedAt: done ? new Date() : null,
              estimatedMinutes: i % 11 === 0 ? null : 60,
            };
          },
        );
        await db.task.createMany({ data: tasks });
        await db.taskAssignee.createMany({
          data: tasks.map((task, offset) => ({
            taskId: task.id!,
            projectId: task.projectId,
            workspaceId: wid,
            userId: users[(created + offset) % users.length]!,
          })),
        });
        created += batch;
      }
      assert.equal(
        (await app.get(AnalyticsService).dashboard(wid, users[0]!, {})).tasks,
        size,
      );
      const scope = analyticsScope(
        analyticsQuery.parse({}),
        app.get(PermissionService).projectVisibilitySql(wid, users[0]!),
      );
      const plan = await db.$queryRaw(
        Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${scope} SELECT COUNT(*) FROM tasks`,
      );
      console.log(
        JSON.stringify({
          benchmark: label,
          name: "authorized-task-scope-plan",
          tasks: size,
          plan,
        }),
      );
      if (size === 50000) {
        let statement: Prisma.Sql | undefined;
        const capturedDb = new Proxy(db, {
          get(target, key, receiver) {
            if (key === "$queryRaw")
              return (sql: Prisma.Sql) => {
                statement = sql;
                return target.$queryRaw(sql);
              };
            return Reflect.get(target, key, receiver);
          },
        });
        const snapshot = await new AnalyticsService(
          capturedDb,
          app.get(PermissionService),
        ).dashboard(wid, users[0]!, {});
        assert.ok(statement);
        const dashboardPlan = await db.$queryRaw(
          Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`,
        );
        console.log(
          JSON.stringify({
            benchmark: label,
            name: "dashboard-plan",
            tasks: size,
            plan: dashboardPlan,
          }),
        );
        const serialization: number[] = [];
        for (let sample = 0; sample < 20; sample++) {
          const start = performance.now();
          JSON.stringify(snapshot);
          serialization.push(performance.now() - start);
        }
        console.log(
          JSON.stringify({
            benchmark: label,
            name: "dashboard-serialization",
            tasks: size,
            bytes: Buffer.byteLength(JSON.stringify(snapshot)),
            ...quantiles(serialization),
          }),
        );
        await new WorkloadService(capturedDb, app.get(PermissionService)).list(
          wid,
          users[0]!,
          {},
        );
        assert.ok(statement);
        const workloadPlan = await db.$queryRaw(
          Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`,
        );
        console.log(
          JSON.stringify({
            benchmark: label,
            name: "workload-plan",
            tasks: size,
            plan: workloadPlan,
          }),
        );
      }
      const cases: [string, () => Promise<unknown>][] = [
        [
          "dashboard",
          () => app.get(AnalyticsService).dashboard(wid, users[0]!, {}),
        ],
        ["workload", () => app.get(WorkloadService).list(wid, users[0]!, {})],
        [
          "reports",
          () =>
            app
              .get(ReportService)
              .preview(wid, users[0]!, { kind: "task-completion" }),
        ],
        [
          "search",
          () =>
            app
              .get(SearchService)
              .search(wid, users[0]!, { q: "cong viec 49" }),
        ],
        [
          "csv",
          () =>
            app
              .get(ReportService)
              .export(
                wid,
                users[0]!,
                { kind: "task-completion", priority: "URGENT" },
                "csv",
              ),
        ],
        [
          "xlsx",
          () =>
            app
              .get(ReportService)
              .export(
                wid,
                users[0]!,
                { kind: "task-completion", priority: "URGENT" },
                "xlsx",
              ),
        ],
      ];
      for (const [name, action] of cases) {
        await action();
        const times: number[] = [];
        let observedRss = process.memoryUsage().rss;
        for (let sample = 0; sample < 20; sample++) {
          const start = performance.now();
          await action();
          times.push(performance.now() - start);
          observedRss = Math.max(observedRss, process.memoryUsage().rss);
        }
        console.log(
          JSON.stringify({
            benchmark: label,
            transport: "service",
            name,
            tasks: size,
            ...quantiles(times),
            observedRssMiB: +(observedRss / 1048576).toFixed(1),
          }),
        );
      }
      for (const [name, path] of [
        ["dashboard", "/dashboard"],
        ["reports", "/reports?kind=task-completion"],
        ["workload", "/workload"],
        ["search", "/search?q=cong%20viec%2049"],
      ] as const) {
        const times: number[] = [];
        for (let sample = 0; sample < 5; sample++) {
          const start = performance.now();
          const response = await fetch(base + path, { headers });
          await response.arrayBuffer();
          assert.equal(response.status, 200);
          times.push(performance.now() - start);
        }
        console.log(
          JSON.stringify({
            benchmark: label,
            transport: "http",
            name,
            tasks: size,
            ...quantiles(times),
          }),
        );
      }
      for (const [name, path, selector] of [
        ["dashboard-visible", "/dashboard", ".analytics-stats"],
        ["reports-visible", `/workspaces/${wid}/reports`, ".core-table"],
      ] as const) {
        await page.goto(`http://localhost:3100${path}`);
        await page.locator(selector).first().waitFor();
        const times: number[] = [];
        for (let sample = 0; sample < 5; sample++) {
          await setTimeout(1000);
          apiRequests.clear();
          const start = performance.now();
          await page.goto(`http://localhost:3100${path}`);
          await page.locator(selector).first().waitFor();
          times.push(performance.now() - start);
        }
        console.log(
          JSON.stringify({
            benchmark: label,
            transport: "browser-dev",
            name,
            tasks: size,
            ...quantiles(times),
          }),
        );
        await setTimeout(1000);
        console.log(
          JSON.stringify({
            benchmark: label,
            name: `${name}-requests`,
            tasks: size,
            requests: Object.fromEntries(apiRequests),
          }),
        );
      }
      const searchTimes: number[] = [];
      for (let sample = 0; sample < 5; sample++) {
        await page.keyboard.press("Control+k");
        const dialog = page.getByRole("dialog");
        const start = performance.now();
        await dialog.getByRole("textbox").fill("cong viec 49");
        await dialog.locator(".command-result").first().waitFor();
        searchTimes.push(performance.now() - start);
        await page.keyboard.press("Escape");
      }
      console.log(
        JSON.stringify({
          benchmark: label,
          transport: "browser-dev",
          name: "search-visible-including-debounce",
          tasks: size,
          ...quantiles(searchTimes),
        }),
      );
    }
    for (const format of ["csv", "xlsx"]) {
      const start = performance.now();
      const response = await fetch(
        `${base}/reports/export/${format}?kind=task-completion&priority=URGENT`,
        { headers },
      );
      const bytes = await response.arrayBuffer();
      assert.equal(response.status, 200);
      console.log(
        JSON.stringify({
          benchmark: label,
          transport: "http",
          name: format,
          tasks: 50000,
          singleSampleMs: +(performance.now() - start).toFixed(2),
          bytes: bytes.byteLength,
        }),
      );
    }
  } finally {
    await browser.close();
    if (process.platform === "win32" && web.pid)
      spawnSync("taskkill", ["/PID", String(web.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    else web.kill();
    await db.taskAssignee.deleteMany({ where: { workspaceId: wid } });
    await db.workspace.deleteMany({ where: { id: wid } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  }
}
void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
