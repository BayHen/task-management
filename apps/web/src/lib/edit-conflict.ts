import { api, ApiError } from "./api";
import { CoreText } from "./core-dictionary";
import { Task, workflowName } from "./core-types";

/**
 * Returns the current task when a write was refused because someone changed it
 * first, or null when the failure has another cause.
 */
export async function newerTask(
  error: unknown,
  path: string,
  sentVersion: number,
) {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  try {
    const task = await api<Task>(path);
    return task.version === sentVersion ? null : task;
  } catch {
    return null;
  }
}

/** Reloads a rejected bulk selection and reports what differs from it. */
export async function currentRows(
  base: string,
  rows: { id: string; version: number }[],
) {
  const loaded = await Promise.all(
    rows.map(async (row) => {
      try {
        const task = await api<Task>(`${base}/${row.id}`);
        return task.canEdit ? { row, task } : null;
      } catch (error) {
        // Only a definite refusal drops the row; a network failure keeps it.
        return error instanceof ApiError && [403, 404].includes(error.status)
          ? null
          : { row, task: row };
      }
    }),
  );
  const kept = loaded.filter((entry) => entry !== null);
  return {
    rows: kept.map(({ row, task }) => ({ id: row.id, version: task.version })),
    changed: kept.flatMap(({ row, task }) =>
      "title" in task && task.version !== row.version ? [task.title] : [],
    ),
    unavailable: rows.length - kept.length,
  };
}

export function taskChanged(t: CoreText, task: Task) {
  return t.taskChanged.replace("{status}", () =>
    workflowName(task.workflowStatus, t),
  );
}
