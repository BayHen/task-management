DROP INDEX "AuditLog_entity_history_idx";
CREATE INDEX "AuditLog_entity_history_idx"
ON "AuditLog"("workspaceId", "entityType", "entityId", "createdAt", "id");
