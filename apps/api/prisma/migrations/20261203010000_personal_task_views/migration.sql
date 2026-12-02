CREATE TABLE "SavedTaskView" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "settings" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SavedTaskView_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TaskViewPreference" (
    "userId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "settings" JSONB NOT NULL,
    "activeViewId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TaskViewPreference_pkey" PRIMARY KEY ("userId","workspaceId")
);

CREATE UNIQUE INDEX "SavedTaskView_userId_workspaceId_name_key" ON "SavedTaskView"("userId", "workspaceId", "name");
CREATE INDEX "SavedTaskView_workspaceId_userId_createdAt_idx" ON "SavedTaskView"("workspaceId", "userId", "createdAt");

ALTER TABLE "SavedTaskView" ADD CONSTRAINT "SavedTaskView_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "Membership"("userId", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskViewPreference" ADD CONSTRAINT "TaskViewPreference_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "Membership"("userId", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
