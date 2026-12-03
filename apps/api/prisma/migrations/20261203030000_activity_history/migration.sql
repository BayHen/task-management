ALTER TABLE "AuditLog"
ADD COLUMN "entityType" TEXT,
ADD COLUMN "entityId" UUID,
ADD COLUMN "changes" JSONB;

CREATE INDEX "AuditLog_entity_history_idx"
ON "AuditLog"("workspaceId", "projectId", "entityType", "entityId", "createdAt", "id");
