-- Additive only. Constant defaults are metadata-only in PostgreSQL 11+, so no table rewrite.
-- Existing tasks start at revision 0; existing outbox rows keep NULL (non-deadline events).

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "deadlineRevision" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "NotificationOutbox" ADD COLUMN     "deadlineRevision" INTEGER;
