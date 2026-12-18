import { beforeEach, expect, it, vi } from "vitest";
import { coreDictionary } from "./core-dictionary";
import { Task } from "./core-types";

const request = vi.hoisted(() => vi.fn());
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  api: request,
}));
import { ApiError } from "./api";
import { currentRows, newerTask, taskChanged } from "./edit-conflict";

const task = {
  version: 3,
  workflowStatus: {
    name: "IN_PROGRESS",
    category: "IN_PROGRESS",
    isDefault: true,
  },
} as Task;
beforeEach(() => {
  request.mockReset();
});

it("returns the current task only for a version conflict", async () => {
  request.mockResolvedValue(task);
  expect(await newerTask(new ApiError(409), "/task", 2)).toBe(task);
  // Same version: the 409 came from another rule, so nobody else edited it.
  expect(await newerTask(new ApiError(409), "/task", 3)).toBeNull();
});

it("does not refetch for other failures and tolerates a failed refetch", async () => {
  expect(await newerTask(new ApiError(403), "/task", 2)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  request.mockRejectedValue(new ApiError(404));
  expect(await newerTask(new ApiError(409), "/task", 2)).toBeNull();
});

it("names the current status in both languages", () => {
  expect(taskChanged(coreDictionary.vi, task)).toContain(
    coreDictionary.vi.IN_PROGRESS,
  );
  expect(taskChanged(coreDictionary.en, task)).toContain(
    coreDictionary.en.IN_PROGRESS,
  );
});

it("reports changed and unavailable rows of a bulk selection", async () => {
  request.mockImplementation(async (path: string) => {
    if (path === "/tasks/same")
      return { version: 1, title: "S", canEdit: true };
    if (path === "/tasks/new") return { version: 5, title: "N", canEdit: true };
    if (path === "/tasks/locked")
      return { version: 1, title: "L", canEdit: false };
    throw new ApiError(path === "/tasks/gone" ? 404 : 503);
  });
  const rows = ["same", "new", "locked", "gone", "offline"].map((id) => ({
    id,
    version: 1,
  }));
  expect(await currentRows("/tasks", rows)).toEqual({
    rows: [
      { id: "same", version: 1 },
      { id: "new", version: 5 },
      { id: "offline", version: 1 },
    ],
    changed: ["N"],
    unavailable: 2,
  });
});
