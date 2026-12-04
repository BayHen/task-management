import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";

const ids = z.array(z.string().uuid()).max(500);
const groupSchema = z.object({
  order: ids,
  starred: ids,
  hidden: ids,
  collapsed: z.boolean(),
});
export type ProjectNavigationPreferences = z.infer<typeof groupSchema>;
export const defaultProjectNavigation: ProjectNavigationPreferences = {
  order: [],
  starred: [],
  hidden: [],
  collapsed: false,
};

export function reorderProjects(
  order: string[],
  source: string,
  target: string,
) {
  if (source === target || !order.includes(source) || !order.includes(target))
    return order;
  const next = order.filter((id) => id !== source);
  next.splice(order.indexOf(target), 0, source);
  return next;
}

export const useProjectNavigation = create<{
  groups: Record<string, ProjectNavigationPreferences>;
  update: (key: string, changes: Partial<ProjectNavigationPreferences>) => void;
}>()(
  persist(
    (set) => ({
      groups: {},
      update: (key, changes) =>
        set(({ groups }) => ({
          groups: {
            ...groups,
            [key]: { ...(groups[key] ?? defaultProjectNavigation), ...changes },
          },
        })),
    }),
    {
      name: "taskflow-project-navigation",
      skipHydration: true,
      partialize: ({ groups }) => ({ groups }),
      merge: (saved, current) => {
        const parsed = z
          .object({ groups: z.record(z.string(), groupSchema) })
          .safeParse(saved);
        return parsed.success
          ? { ...current, groups: parsed.data.groups }
          : current;
      },
    },
  ),
);
