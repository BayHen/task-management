import { expect, it } from "vitest";
import {
  reorderProjects,
  useProjectNavigation,
} from "./project-navigation-store";

it("reorders in both directions without losing projects or accepting missing IDs", () => {
  expect(reorderProjects(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
  expect(reorderProjects(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
  expect(reorderProjects(["a", "b"], "missing", "a")).toEqual(["a", "b"]);
});

it("keeps personal navigation separate for each account and workspace", () => {
  const store = useProjectNavigation.getState();
  store.update("user:one", { starred: ["a"], collapsed: true });
  store.update("user:two", { hidden: ["b"] });
  expect(useProjectNavigation.getState().groups["user:two"]?.starred).toEqual(
    [],
  );
  expect(useProjectNavigation.getState().groups["user:one"]?.hidden).toEqual(
    [],
  );
  store.update("user:one", { order: ["a"] });
  expect(useProjectNavigation.getState().groups["user:one"]?.collapsed).toBe(
    true,
  );
});
