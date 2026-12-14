-- Additive only: existing tasks keep date-only deadline behavior (deadlineAt stays NULL, no backfill).

-- CreateEnum
CREATE TYPE "DeadlineNotice" AS ENUM ('NONE', 'DUE_SOON', 'OVERDUE');

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "completionTime" VARCHAR(5),
ADD COLUMN     "deadlineAt" TIMESTAMP(3),
ADD COLUMN     "deadlineNotice" "DeadlineNotice" NOT NULL DEFAULT 'NONE';

ALTER TABLE "Task" ADD CONSTRAINT "Task_completionTime_check"
  CHECK ("completionTime" IS NULL OR "completionTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- AlterTable
ALTER TABLE "NotificationOutbox" ADD COLUMN     "deadlineAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "deadlineAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Task_workspaceId_completedAt_deadlineAt_idx" ON "Task"("workspaceId", "completedAt", "deadlineAt");

-- CreateIndex
CREATE INDEX "Task_deadlineNotice_deadlineAt_idx" ON "Task"("deadlineNotice", "deadlineAt");
