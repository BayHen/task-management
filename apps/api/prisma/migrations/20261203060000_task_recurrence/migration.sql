CREATE TABLE "TaskRecurrence" (
    "id" UUID NOT NULL,
    "sourceTaskId" UUID NOT NULL,
    "unit" VARCHAR(10) NOT NULL,
    "interval" INTEGER NOT NULL DEFAULT 1,
    "timezone" VARCHAR(40) NOT NULL,
    "anchorDate" DATE NOT NULL,
    "nextDate" DATE NOT NULL,
    "endDate" DATE,
    "pausedAt" TIMESTAMP(3),
    "lastError" VARCHAR(100),
    CONSTRAINT "TaskRecurrence_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaskRecurrence_sourceTaskId_key" ON "TaskRecurrence"("sourceTaskId");
CREATE INDEX "TaskRecurrence_pausedAt_nextDate_idx" ON "TaskRecurrence"("pausedAt", "nextDate");
ALTER TABLE "TaskRecurrence" ADD CONSTRAINT "TaskRecurrence_sourceTaskId_fkey" FOREIGN KEY ("sourceTaskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TaskOccurrence" (
    "id" UUID NOT NULL,
    "recurrenceId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "taskId" UUID NOT NULL,
    CONSTRAINT "TaskOccurrence_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaskOccurrence_taskId_key" ON "TaskOccurrence"("taskId");
CREATE UNIQUE INDEX "TaskOccurrence_recurrenceId_date_key" ON "TaskOccurrence"("recurrenceId", "date");
ALTER TABLE "TaskOccurrence" ADD CONSTRAINT "TaskOccurrence_recurrenceId_fkey" FOREIGN KEY ("recurrenceId") REFERENCES "TaskRecurrence"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskOccurrence" ADD CONSTRAINT "TaskOccurrence_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
