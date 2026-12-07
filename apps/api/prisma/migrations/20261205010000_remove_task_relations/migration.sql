-- Preserve every task; former subtasks become independent tasks.
-- Checklist contents and dependency links belong to the removed features.
DROP TABLE "ChecklistItem";
DROP TABLE "Checklist";
DROP TABLE "TaskDependency";
ALTER TABLE "Task" DROP COLUMN "parentId";
