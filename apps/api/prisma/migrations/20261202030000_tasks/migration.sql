CREATE TYPE "TaskStatus" AS ENUM ('TODO','IN_PROGRESS','IN_REVIEW','BLOCKED','DONE');
ALTER TABLE "Task" ADD COLUMN description TEXT NOT NULL DEFAULT '', ADD COLUMN status "TaskStatus" NOT NULL DEFAULT 'TODO', ADD COLUMN priority "Priority" NOT NULL DEFAULT 'MEDIUM', ADD COLUMN "startAt" TIMESTAMP(3), ADD COLUMN position INTEGER NOT NULL DEFAULT 0, ADD COLUMN "createdById" UUID, ADD COLUMN "deletedAt" TIMESTAMP(3), ADD COLUMN version INTEGER NOT NULL DEFAULT 1, ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Task" SET status='DONE' WHERE "completedAt" IS NOT NULL;
WITH ordered AS (SELECT id,(row_number() OVER(PARTITION BY "projectId",status ORDER BY "createdAt",id)*1024)::integer AS pos FROM "Task") UPDATE "Task" t SET position=o.pos FROM ordered o WHERE t.id=o.id;
ALTER TABLE "Task" ADD CONSTRAINT "Task_createdById_fkey" FOREIGN KEY("createdById") REFERENCES "User"(id) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Task" ADD CONSTRAINT "Task_date_order" CHECK("startAt" IS NULL OR "dueAt" IS NULL OR "startAt"<="dueAt");
ALTER TABLE "Task" ADD CONSTRAINT "Task_completion_consistent" CHECK((status='DONE')=("completedAt" IS NOT NULL));
CREATE UNIQUE INDEX "Task_id_projectId_workspaceId_key" ON "Task"(id,"projectId","workspaceId");
CREATE INDEX "Task_workspaceId_deletedAt_status_dueAt_idx" ON "Task"("workspaceId","deletedAt",status,"dueAt");
CREATE INDEX "Task_projectId_workspaceId_status_position_id_idx" ON "Task"("projectId","workspaceId",status,position,id);
CREATE TABLE "TaskAssignee" ("taskId" UUID NOT NULL,"projectId" UUID NOT NULL,"workspaceId" UUID NOT NULL,"userId" UUID NOT NULL,
 CONSTRAINT "TaskAssignee_pkey" PRIMARY KEY("taskId","userId"),
 CONSTRAINT "TaskAssignee_taskId_projectId_workspaceId_fkey" FOREIGN KEY("taskId","projectId","workspaceId") REFERENCES "Task"(id,"projectId","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE,
 CONSTRAINT "TaskAssignee_projectId_userId_workspaceId_fkey" FOREIGN KEY("projectId","userId","workspaceId") REFERENCES "ProjectMember"("projectId","userId","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE);
CREATE INDEX "TaskAssignee_userId_workspaceId_idx" ON "TaskAssignee"("userId","workspaceId");
CREATE INDEX "TaskAssignee_projectId_userId_workspaceId_idx" ON "TaskAssignee"("projectId","userId","workspaceId");
