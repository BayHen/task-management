import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { input } from "./domain-input";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";

export const searchQuery = z.strictObject({
  q: z.string().trim().min(2).max(120),
});
export type SearchHit = {
  id: string;
  kind: "projects" | "tasks" | "subtasks" | "members" | "labels";
  label: string;
  detail: string | null;
  href: string;
  rank: number;
};

@Injectable()
export class SearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}
  async search(wid: string, uid: string, query: unknown) {
    const { q } = input(searchQuery, query);
    await this.policy.workspace(this.db, wid, uid);
    const match = (column: Prisma.Sql) =>
      Prisma.sql`strpos(public.unaccent(lower(${column})), public.unaccent(lower(${q})))`;
    const rank = (column: Prisma.Sql) =>
      Prisma.sql`CASE WHEN public.unaccent(lower(${column})) = public.unaccent(lower(${q})) THEN 0 WHEN ${match(column)} = 1 THEN 1 ELSE 2 END`;
    const visible = this.policy.projectVisibilitySql(wid, uid);
    const projectName = Prisma.sql`p.name`,
      taskTitle = Prisma.sql`t.title`,
      memberName = Prisma.sql`u.name`,
      labelName = Prisma.sql`l.name`;
    return this.db.$queryRaw<SearchHit[]>(Prisma.sql`
      WITH projects AS MATERIALIZED (SELECT p.id, p.name FROM "Project" p WHERE ${visible} AND p."archivedAt" IS NULL)
      (SELECT p.id, 'projects' AS kind, p.name AS label, NULL::text AS detail,
        '/workspaces/' || ${wid} || '/projects/' || p.id AS href, ${rank(projectName)} AS rank
        FROM projects p WHERE ${match(projectName)} > 0 ORDER BY rank, length(p.name), p.name, p.id LIMIT 6)
      UNION ALL
      (SELECT t.id, CASE WHEN t."parentId" IS NULL THEN 'tasks' ELSE 'subtasks' END AS kind, t.title AS label, p.name AS detail,
        '/workspaces/' || ${wid} || '/projects/' || p.id || '/tasks/' || t.id AS href, ${rank(taskTitle)} AS rank
        FROM "Task" t JOIN projects p ON p.id = t."projectId"
        WHERE t."workspaceId" = ${wid}::uuid AND t."deletedAt" IS NULL AND ${match(taskTitle)} > 0
        ORDER BY rank, length(t.title), t.title, t.id LIMIT 12)
      UNION ALL
      (SELECT u.id, 'members' AS kind, u.name AS label, NULL::text AS detail,
        '/workspaces/' || ${wid} || '/settings' AS href, ${rank(memberName)} AS rank
        FROM "Membership" m JOIN "User" u ON u.id = m."userId"
        WHERE m."workspaceId" = ${wid}::uuid AND ${match(memberName)} > 0
          AND EXISTS (SELECT 1 FROM "Membership" actor WHERE actor."workspaceId" = m."workspaceId" AND actor."userId" = ${uid}::uuid)
        ORDER BY rank, length(u.name), u.name, u.id LIMIT 6)
      UNION ALL
      (SELECT l.id, 'labels' AS kind, l.name AS label, p.name AS detail,
        '/workspaces/' || ${wid} || '/projects/' || p.id AS href, ${rank(labelName)} AS rank
        FROM "Label" l JOIN projects p ON p.id = l."projectId"
        WHERE l."workspaceId" = ${wid}::uuid AND ${match(labelName)} > 0
        ORDER BY rank, length(l.name), l.name, l.id LIMIT 6)
      ORDER BY rank, kind, label, id
    `);
  }
}
