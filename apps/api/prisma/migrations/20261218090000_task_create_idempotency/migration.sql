-- Additive only: a new table, no change to existing rows.
-- Keys expire after 24 hours (deleted lazily by task creation) and cascade with
-- the task (including moves via ON UPDATE CASCADE) or the membership.

-- CreateTable
CREATE TABLE "TaskCreateRequest" (
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "key" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "bodyHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskCreateRequest_pkey" PRIMARY KEY ("workspaceId","userId","key")
);

-- CreateIndex
CREATE INDEX "TaskCreateRequest_taskId_projectId_workspaceId_idx" ON "TaskCreateRequest"("taskId", "projectId", "workspaceId");

-- CreateIndex
CREATE INDEX "TaskCreateRequest_workspaceId_userId_createdAt_idx" ON "TaskCreateRequest"("workspaceId", "userId", "createdAt");

-- AddForeignKey
ALTER TABLE "TaskCreateRequest" ADD CONSTRAINT "TaskCreateRequest_taskId_projectId_workspaceId_fkey" FOREIGN KEY ("taskId", "projectId", "workspaceId") REFERENCES "Task"("id", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskCreateRequest" ADD CONSTRAINT "TaskCreateRequest_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "Membership"("userId", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
