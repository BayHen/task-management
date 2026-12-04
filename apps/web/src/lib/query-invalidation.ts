import { QueryClient } from "@tanstack/react-query";

export function invalidateTaskMove(
  client: QueryClient,
  workspaceId: string,
  projectId: string,
  fromColumn: string,
  toColumn: string,
) {
  return client.invalidateQueries(
    {
      predicate: ({ queryKey: key }) => {
        if (key[1] !== workspaceId) return false;
        if (
          ["dashboard", "my-tasks", "workload", "projects"].includes(
            String(key[0]),
          )
        )
          return true;
        if (key[2] !== projectId) return false;
        if (key[0] === "project" || key[0] === "task") return true;
        if (key[0] !== "tasks") return false;
        const column =
          typeof key[3] === "string"
            ? new URLSearchParams(key[3]).get("workflowStatusId")
            : null;
        return !column || column === fromColumn || column === toColumn;
      },
    },
    { cancelRefetch: true },
  );
}

export function createRealtimeInvalidator(
  client: QueryClient,
  workspaceId: string,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let structure = false;
  let full = false;
  const columns = new Map<string, Set<string>>();
  return {
    schedule(
      includeStructure = false,
      changedColumns?: { projectId: string; workflowStatusIds: string[] },
    ) {
      structure ||= includeStructure;
      if (!changedColumns) full = true;
      else {
        const ids = columns.get(changedColumns.projectId) ?? new Set<string>();
        changedColumns.workflowStatusIds.forEach((id) => ids.add(id));
        columns.set(changedColumns.projectId, ids);
      }
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        const refreshStructure = structure;
        const refreshAll = full;
        const changed = new Map(columns);
        structure = false;
        full = false;
        columns.clear();
        void client.invalidateQueries(
          {
            predicate: ({ queryKey }) => {
              if (!refreshAll && queryKey[0] === "tasks") {
                const ids = changed.get(String(queryKey[2]));
                if (!ids) return false;
                const column =
                  typeof queryKey[3] === "string"
                    ? new URLSearchParams(queryKey[3]).get("workflowStatusId")
                    : null;
                if (column && !ids.has(column)) return false;
              }
              return (
                (refreshStructure ||
                  ![
                    "members",
                    "task-configuration",
                    "my-task-views",
                    "analytics-project-options",
                    "project-shortcuts",
                  ].includes(String(queryKey[0]))) &&
                queryKey.some(
                  (part) =>
                    typeof part === "string" &&
                    (part === workspaceId ||
                      part.includes(`/workspaces/${workspaceId}/`)),
                )
              );
            },
          },
          { cancelRefetch: true },
        );
      }, 250);
    },
    dispose() {
      clearTimeout(timer);
      timer = undefined;
      structure = false;
      full = false;
      columns.clear();
    },
  };
}
