CREATE TYPE "Priority" AS ENUM ('LOW','MEDIUM','HIGH','URGENT');
CREATE TYPE "ProjectStatus" AS ENUM ('PLANNED','ACTIVE','ON_HOLD','COMPLETED','CANCELLED');
CREATE TYPE "ProjectVisibility" AS ENUM ('WORKSPACE','PRIVATE');
ALTER TABLE "Project" ADD COLUMN "description" TEXT NOT NULL DEFAULT '', ADD COLUMN "ownerId" UUID, ADD COLUMN "status" "ProjectStatus" NOT NULL DEFAULT 'PLANNED', ADD COLUMN "priority" "Priority" NOT NULL DEFAULT 'MEDIUM', ADD COLUMN "visibility" "ProjectVisibility" NOT NULL DEFAULT 'WORKSPACE', ADD COLUMN "startAt" TIMESTAMP(3), ADD COLUMN "dueAt" TIMESTAMP(3), ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
-- Refuse invalid historical ownership instead of inventing/deleting data.
DO $$ BEGIN IF EXISTS (SELECT 1 FROM "Project" p WHERE (SELECT count(*) FROM "Membership" m WHERE m."workspaceId"=p."workspaceId" AND m.role='OWNER')<>1) THEN RAISE EXCEPTION 'Existing projects require exactly one workspace Owner'; END IF; END $$;
UPDATE "Project" p SET "ownerId"=m."userId" FROM "Membership" m WHERE m."workspaceId"=p."workspaceId" AND m.role='OWNER';
ALTER TABLE "Project" ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "Project" ADD CONSTRAINT "Project_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId","workspaceId") REFERENCES "Membership"("userId","workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_date_order" CHECK ("startAt" IS NULL OR "dueAt" IS NULL OR "startAt"<="dueAt");
DROP INDEX "Project_workspaceId_idx";
CREATE INDEX "Project_workspaceId_archivedAt_status_createdAt_idx" ON "Project"("workspaceId","archivedAt","status","createdAt");
CREATE TABLE "ProjectMember" ("projectId" UUID NOT NULL,"workspaceId" UUID NOT NULL,"userId" UUID NOT NULL,
 CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("projectId","userId","workspaceId"),
 CONSTRAINT "ProjectMember_projectId_workspaceId_fkey" FOREIGN KEY ("projectId","workspaceId") REFERENCES "Project"(id,"workspaceId") ON DELETE CASCADE ON UPDATE CASCADE,
 CONSTRAINT "ProjectMember_userId_workspaceId_fkey" FOREIGN KEY ("userId","workspaceId") REFERENCES "Membership"("userId","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE);
CREATE INDEX "ProjectMember_userId_workspaceId_idx" ON "ProjectMember"("userId","workspaceId");
INSERT INTO "ProjectMember" ("projectId","workspaceId","userId") SELECT id,"workspaceId","ownerId" FROM "Project";
CREATE TABLE "Milestone" (id UUID NOT NULL,"projectId" UUID NOT NULL,"workspaceId" UUID NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',"dueAt" TIMESTAMP(3),"completedAt" TIMESTAMP(3),version INTEGER NOT NULL DEFAULT 1,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "Milestone_pkey" PRIMARY KEY(id),
 CONSTRAINT "Milestone_projectId_workspaceId_fkey" FOREIGN KEY("projectId","workspaceId") REFERENCES "Project"(id,"workspaceId") ON DELETE CASCADE ON UPDATE CASCADE);
CREATE INDEX "Milestone_projectId_workspaceId_dueAt_idx" ON "Milestone"("projectId","workspaceId","dueAt");
ALTER TABLE "AuditLog" ADD COLUMN "projectId" UUID;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_projectId_workspaceId_fkey" FOREIGN KEY("projectId","workspaceId") REFERENCES "Project"(id,"workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
