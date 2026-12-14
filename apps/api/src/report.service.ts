import {
  HttpException,
  Injectable,
  PayloadTooLargeException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  analyticsQuery,
  analyticsScope,
  vietnamDayStart,
} from "./analytics-input";
import { AnalyticsService } from "./analytics.service";
import { WorkloadService } from "./workload.service";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";
import { input } from "./domain-input";
import { overdueSql } from "./task-deadline";
import {
  encodeReport,
  exportRowLimit,
  ReportColumn,
  ReportData,
} from "./report-export";

export const reportQuery = analyticsQuery.safeExtend({
  kind: z
    .enum([
      "overview",
      "project-progress",
      "task-completion",
      "overdue",
      "workload",
      "team-metrics",
    ])
    .default("overview"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  locale: z.enum(["vi", "en"]).default("vi"),
});
const column = (
  key: string,
  en: string,
  vi: string,
  type?: ReportColumn["type"],
): ReportColumn => ({ key, en, vi, type });
const taskColumns = [
  column("title", "Task", "Công việc"),
  column("project", "Project", "Dự án"),
  column("status", "Status", "Trạng thái"),
  column("priority", "Priority", "Ưu tiên"),
  column("assignees", "Assignees", "Người phụ trách"),
  column("dueAt", "Due date", "Hạn hoàn thành", "date"),
  column(
    "deadlineAt",
    "Deadline (Asia/Ho_Chi_Minh)",
    "Thời hạn (giờ Việt Nam)",
  ),
  column("completedAt", "Completion date", "Ngày hoàn thành", "date"),
  column("estimatedMinutes", "Estimated minutes", "Số phút ước tính", "number"),
];

@Injectable()
export class ReportService {
  private activeExports = 0;
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    private readonly analytics: AnalyticsService,
    private readonly workload: WorkloadService,
  ) {}

  async preview(
    wid: string,
    uid: string,
    query: unknown,
    now = new Date(),
    take = 100,
  ): Promise<ReportData> {
    const {
      kind,
      page,
      locale: _locale,
      ...filters
    } = input(reportQuery, query);
    void _locale;
    await this.policy.workspace(this.db, wid, uid);
    if (filters.projectId)
      await this.policy.project(this.db, wid, filters.projectId, uid);
    if (kind === "overview") {
      const data = await this.analytics.dashboard(wid, uid, filters, now);
      return {
        columns: [
          column("projects", "Projects", "Dự án", "number"),
          column("tasks", "Tasks", "Công việc", "number"),
          column("completed", "Completed", "Hoàn thành", "number"),
          column("remaining", "Remaining", "Còn lại", "number"),
          column("overdue", "Overdue", "Quá hạn", "number"),
          column("rate", "Completion rate", "Tỷ lệ hoàn thành", "percent"),
          column(
            "onTime",
            "On-time completion",
            "Hoàn thành đúng hạn",
            "percent",
          ),
          column(
            "estimatedMinutes",
            "Estimated minutes",
            "Số phút ước tính",
            "number",
          ),
          column(
            "missingEstimates",
            "Missing estimates",
            "Chưa ước tính",
            "number",
          ),
        ],
        rows:
          page === 1
            ? [
                {
                  projects: data.projects,
                  tasks: data.tasks,
                  completed: data.completed,
                  remaining: data.remaining,
                  overdue: data.overdue,
                  rate: data.completionRate / 100,
                  onTime:
                    data.onTimeRate === null ? null : data.onTimeRate / 100,
                  estimatedMinutes: data.estimatedMinutes,
                  missingEstimates: data.missingEstimates,
                },
              ]
            : [],
        total: 1,
        page,
        pageSize: 100,
      };
    }
    if (kind === "workload" || kind === "team-metrics") {
      const data = await this.workload.list(
        wid,
        uid,
        { ...filters, page },
        now,
      );
      return {
        columns: [
          column("name", "Member", "Thành viên"),
          column("assigned", "Assigned tasks", "Công việc được giao", "number"),
          column("active", "Remaining tasks", "Công việc còn lại", "number"),
          column(
            "completed",
            "Completed tasks",
            "Công việc hoàn thành",
            "number",
          ),
          column("overdue", "Overdue tasks", "Công việc quá hạn", "number"),
          column(
            "rate",
            "Task completion rate",
            "Tỷ lệ hoàn thành công việc",
            "percent",
          ),
          column(
            "allocatedTasks",
            "Allocated task units",
            "Đơn vị công việc phân bổ",
            "number",
          ),
          column(
            "allocatedMinutes",
            "Allocated active minutes",
            "Số phút chưa hoàn thành phân bổ",
            "number",
          ),
          column(
            "missingEstimates",
            "Missing estimates",
            "Chưa ước tính",
            "number",
          ),
          column(
            "capacityMinutesPerWeek",
            "Weekly capacity (minutes)",
            "Năng lực tuần (phút)",
            "number",
          ),
          column(
            "capacityMinutes",
            "Capacity in period (minutes)",
            "Năng lực trong kỳ (phút)",
            "number",
          ),
        ],
        rows: data.items.map((member) => ({
          name: member.name,
          assigned: member.assigned,
          active: member.active,
          completed: member.completed,
          overdue: member.overdue,
          rate: member.assigned ? member.completed / member.assigned : null,
          allocatedTasks: member.allocatedTasks,
          allocatedMinutes: member.allocatedMinutes,
          missingEstimates: member.missingEstimates,
          capacityMinutesPerWeek: member.capacityMinutesPerWeek,
          capacityMinutes: member.capacityMinutes,
        })),
        total: data.total,
        page,
        pageSize: 100,
      };
    }
    const scope = analyticsScope(
      filters,
      this.policy.projectVisibilitySql(wid, uid),
    );
    let selection: Prisma.Sql;
    let columns: ReportColumn[];
    if (kind === "project-progress") {
      columns = [
        column("name", "Project", "Dự án"),
        column("total", "Tasks", "Công việc", "number"),
        column("completed", "Completed", "Hoàn thành", "number"),
        column("remaining", "Remaining", "Còn lại", "number"),
        column("overdue", "Overdue", "Quá hạn", "number"),
        column("rate", "Completion rate", "Tỷ lệ hoàn thành", "percent"),
        column(
          "estimatedMinutes",
          "Estimated minutes",
          "Số phút ước tính",
          "number",
        ),
      ];
      selection = Prisma.sql`SELECT p.id, p.name, COUNT(t.id)::int AS total,
        COUNT(t.id) FILTER (WHERE t."completedAt" IS NOT NULL)::int AS completed,
        COUNT(t.id) FILTER (WHERE t."completedAt" IS NULL)::int AS remaining,
        COUNT(t.id) FILTER (WHERE ${overdueSql("t", now, vietnamDayStart(now))})::int AS overdue,
        CASE WHEN COUNT(t.id) = 0 THEN 0 ELSE COUNT(t.id) FILTER (WHERE t."completedAt" IS NOT NULL)::float8 / COUNT(t.id) END AS rate,
        SUM(t."estimatedMinutes")::float8 AS "estimatedMinutes"
        FROM projects p LEFT JOIN tasks t ON t."projectId" = p.id GROUP BY p.id, p.name`;
    } else {
      columns = taskColumns;
      const condition =
        kind === "task-completion"
          ? Prisma.sql`t."completedAt" IS NOT NULL`
          : overdueSql("t", now, vietnamDayStart(now));
      selection = Prisma.sql`SELECT t.id, t.title AS name, t.title, p.name AS project, ws.name AS status, t.priority::text AS priority,
        t."dueAt" AT TIME ZONE 'UTC' AS "dueAt", TO_CHAR(t."deadlineAt" + interval '7 hours', 'YYYY-MM-DD HH24:MI') AS "deadlineAt", t."completedAt" AT TIME ZONE 'UTC' AS "completedAt", t."estimatedMinutes" FROM tasks t JOIN projects p ON p.id = t."projectId" JOIN "ProjectTaskStatus" ws ON ws.id = t."workflowStatusId" WHERE ${condition}`;
    }
    const [data] = await this.db.$queryRaw<
      { rows: ReportData["rows"]; total: number }[]
    >(Prisma.sql`${scope}, report AS MATERIALIZED (${selection})
      SELECT (SELECT COUNT(*)::int FROM report) AS total, COALESCE((SELECT jsonb_agg(row_to_json(item)) FROM (
        SELECT r.* ${kind === "project-progress" ? Prisma.empty : Prisma.sql`, (SELECT string_agg(u.name, ', ' ORDER BY u.name, u.id) FROM "TaskAssignee" a JOIN "User" u ON u.id = a."userId" WHERE a."taskId" = r.id AND a."workspaceId" = ${wid}::uuid) AS assignees`}
        FROM (SELECT * FROM report ORDER BY name, id OFFSET ${(page - 1) * take} LIMIT ${take}) r
      ) item), '[]') AS rows`);
    return { ...data!, columns, page, pageSize: take };
  }

  async export(
    wid: string,
    uid: string,
    query: unknown,
    format: "xlsx" | "csv",
  ) {
    const q = input(reportQuery, query);
    const now = new Date();
    if (this.activeExports >= 2)
      throw new HttpException("Export capacity reached; retry later", 429);
    this.activeExports++;
    try {
      return await this.db.$transaction(
        async (tx) => {
          // Keep membership and project visibility stable through file generation.
          await this.policy.lockWorkspace(tx, wid);
          await this.policy.workspace(tx, wid, uid);
          const data = await this.preview(
            wid,
            uid,
            { ...q, page: 1 },
            now,
            exportRowLimit,
          );
          if (data.total > exportRowLimit)
            throw new PayloadTooLargeException(
              "Narrow filters to at most 5000 report rows",
            );
          for (let page = 2; data.rows.length < data.total; page++) {
            const next = await this.preview(wid, uid, { ...q, page }, now);
            if (next.rows.length === 0) break;
            data.rows.push(...next.rows);
          }
          return encodeReport(data, format, q.locale);
        },
        { maxWait: 5000, timeout: 20000 },
      );
    } finally {
      this.activeExports--;
    }
  }
}
