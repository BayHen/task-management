-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "estimatedMinutes" INTEGER,
ADD COLUMN     "parentId" UUID,
ADD COLUMN     "workflowStatusId" UUID;

-- CreateTable
CREATE TABLE "ProjectTaskStatus" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#64748b',
    "category" "TaskStatus" NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ProjectTaskStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Label" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#64748b',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Label_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskLabel" (
    "taskId" UUID NOT NULL,
    "labelId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,

    CONSTRAINT "TaskLabel_pkey" PRIMARY KEY ("taskId","labelId")
);

-- CreateTable
CREATE TABLE "Checklist" (
    "id" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Checklist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistItem" (
    "id" UUID NOT NULL,
    "checklistId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "completedAt" TIMESTAMP(3),
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskDependency" (
    "predecessorId" UUID NOT NULL,
    "successorId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,

    CONSTRAINT "TaskDependency_pkey" PRIMARY KEY ("predecessorId","successorId")
);

-- CreateIndex
CREATE INDEX "ProjectTaskStatus_projectId_workspaceId_position_id_idx" ON "ProjectTaskStatus"("projectId", "workspaceId", "position", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectTaskStatus_id_projectId_workspaceId_category_key" ON "ProjectTaskStatus"("id", "projectId", "workspaceId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectTaskStatus_projectId_workspaceId_name_key" ON "ProjectTaskStatus"("projectId", "workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Label_id_projectId_workspaceId_key" ON "Label"("id", "projectId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Label_projectId_workspaceId_name_key" ON "Label"("projectId", "workspaceId", "name");

-- CreateIndex
CREATE INDEX "TaskLabel_labelId_projectId_workspaceId_idx" ON "TaskLabel"("labelId", "projectId", "workspaceId");

-- CreateIndex
CREATE INDEX "Checklist_taskId_projectId_workspaceId_position_id_idx" ON "Checklist"("taskId", "projectId", "workspaceId", "position", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Checklist_id_taskId_projectId_workspaceId_key" ON "Checklist"("id", "taskId", "projectId", "workspaceId");

-- CreateIndex
CREATE INDEX "ChecklistItem_checklistId_position_id_idx" ON "ChecklistItem"("checklistId", "position", "id");

-- CreateIndex
CREATE INDEX "ChecklistItem_taskId_projectId_workspaceId_idx" ON "ChecklistItem"("taskId", "projectId", "workspaceId");

-- CreateIndex
CREATE INDEX "TaskDependency_successorId_projectId_workspaceId_idx" ON "TaskDependency"("successorId", "projectId", "workspaceId");

-- CreateIndex
CREATE INDEX "Task_parentId_projectId_workspaceId_idx" ON "Task"("parentId", "projectId", "workspaceId");

-- CreateIndex
CREATE INDEX "Task_workflowStatusId_projectId_workspaceId_position_id_idx" ON "Task"("workflowStatusId", "projectId", "workspaceId", "position", "id");

-- Backfill workflow columns without changing canonical task values.
INSERT INTO "ProjectTaskStatus" (id,"projectId","workspaceId",name,category,position,"isDefault")
SELECT gen_random_uuid(),p.id,p."workspaceId",c.value,c.value::"TaskStatus",(c.ordinality::integer-1)*1024,true
FROM "Project" p CROSS JOIN unnest(ARRAY['TODO','IN_PROGRESS','IN_REVIEW','BLOCKED','DONE']) WITH ORDINALITY AS c(value,ordinality);
UPDATE "Task" t SET "workflowStatusId"=s.id FROM "ProjectTaskStatus" s
WHERE s."projectId"=t."projectId" AND s."workspaceId"=t."workspaceId" AND s.category=t.status AND s."isDefault";
ALTER TABLE "Task" ALTER COLUMN "workflowStatusId" SET NOT NULL;
ALTER TABLE "Task" ADD CONSTRAINT "Task_estimatedMinutes_check" CHECK ("estimatedMinutes" IS NULL OR "estimatedMinutes" BETWEEN 0 AND 10000000);
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentId_check" CHECK ("parentId" IS NULL OR "parentId" <> id);
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_self_check" CHECK ("predecessorId" <> "successorId");
CREATE UNIQUE INDEX "ProjectTaskStatus_default_category_key" ON "ProjectTaskStatus"("projectId","workspaceId",category) WHERE "isDefault";

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentId_projectId_workspaceId_fkey" FOREIGN KEY ("parentId", "projectId", "workspaceId") REFERENCES "Task"("id", "projectId", "workspaceId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_workflowStatusId_projectId_workspaceId_status_fkey" FOREIGN KEY ("workflowStatusId", "projectId", "workspaceId", "status") REFERENCES "ProjectTaskStatus"("id", "projectId", "workspaceId", "category") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProjectTaskStatus" ADD CONSTRAINT "ProjectTaskStatus_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Label" ADD CONSTRAINT "Label_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskLabel" ADD CONSTRAINT "TaskLabel_taskId_projectId_workspaceId_fkey" FOREIGN KEY ("taskId", "projectId", "workspaceId") REFERENCES "Task"("id", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "TaskLabel" ADD CONSTRAINT "TaskLabel_labelId_projectId_workspaceId_fkey" FOREIGN KEY ("labelId", "projectId", "workspaceId") REFERENCES "Label"("id", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Checklist" ADD CONSTRAINT "Checklist_taskId_projectId_workspaceId_fkey" FOREIGN KEY ("taskId", "projectId", "workspaceId") REFERENCES "Task"("id", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChecklistItem" ADD CONSTRAINT "ChecklistItem_checklistId_taskId_projectId_workspaceId_fkey" FOREIGN KEY ("checklistId", "taskId", "projectId", "workspaceId") REFERENCES "Checklist"("id", "taskId", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_predecessorId_projectId_workspaceId_fkey" FOREIGN KEY ("predecessorId", "projectId", "workspaceId") REFERENCES "Task"("id", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_successorId_projectId_workspaceId_fkey" FOREIGN KEY ("successorId", "projectId", "workspaceId") REFERENCES "Task"("id", "projectId", "workspaceId") ON DELETE CASCADE ON UPDATE NO ACTION;
