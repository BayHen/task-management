-- Rotation consumes a refresh credential without revoking its short-lived access JWT.
ALTER TABLE "Session" ADD COLUMN "rotatedAt" TIMESTAMP(3);
-- Existing revoked rows remain revoked; do not resurrect old credentials.
CREATE INDEX "Task_projectId_workspaceId_idx" ON "Task"("projectId", "workspaceId");
