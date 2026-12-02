import { TaskStatus } from "@prisma/client";
export function defaultTaskStatuses(projectId: string, workspaceId: string) {
  const colors = ["#64748b", "#2563eb", "#9333ea", "#d97706", "#16a34a"];
  return Object.values(TaskStatus).map((category, index) => ({
    projectId,
    workspaceId,
    name: category,
    category,
    color: colors[index]!,
    position: index * 1024,
    isDefault: true,
  }));
}
