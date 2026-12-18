import { describe, expect, it } from "vitest";
import { parseCanonicalRoute, parseSlugRoute, prettyPath } from "./route-path";

const wid = "33b8397b-9025-4463-a5ee-6bad7e651f20";
const pid = "a01d5e69-276d-4bf2-b269-218162258f66";
const tid = "11111111-2222-4333-8444-555555555555";
const other = "99999999-9999-4999-8999-999999999999";
const maps = {
  workspaces: new Map([[wid, "lucky-sevens-workspace"]]),
  projects: new Map([[pid, "stg-final-acceptance"]]),
  projectWorkspace: wid,
};

describe("prettyPath", () => {
  it("maps workspace, project and task paths, keeping query and hash", () => {
    expect(prettyPath(`/workspaces/${wid}/settings`, maps)).toBe(
      "/w/lucky-sevens-workspace/settings",
    );
    expect(prettyPath(`/workspaces/${wid}/projects`, maps)).toBe(
      "/w/lucky-sevens-workspace/projects",
    );
    expect(
      prettyPath(`/workspaces/${wid}/projects/${pid}?view=board`, maps),
    ).toBe("/w/lucky-sevens-workspace/p/stg-final-acceptance?view=board");
    expect(
      prettyPath(`/workspaces/${wid}/projects/${pid}/tasks/${tid}#c`, maps),
    ).toBe(`/w/lucky-sevens-workspace/p/stg-final-acceptance/tasks/${tid}#c`);
  });

  it("keeps the id path when a slug is unknown, so the shell redirects it", () => {
    expect(prettyPath(`/workspaces/${other}/settings`, maps)).toBe(
      `/workspaces/${other}/settings`,
    );
    expect(prettyPath(`/workspaces/${wid}/projects/${other}`, maps)).toBe(
      `/workspaces/${wid}/projects/${other}`,
    );
    // A project map from another workspace is never applied.
    expect(
      prettyPath(`/workspaces/${wid}/projects/${pid}`, {
        ...maps,
        projectWorkspace: other,
      }),
    ).toBe(`/workspaces/${wid}/projects/${pid}`);
    expect(prettyPath("/dashboard", maps)).toBe("/dashboard");
    expect(prettyPath("/workspaces", maps)).toBe("/workspaces");
  });
});

describe("route parsing", () => {
  it("parses slug and id routes", () => {
    expect(parseSlugRoute("/w/lucky/p/stg/tasks/x")).toEqual({
      workspace: "lucky",
      project: "stg",
      rest: "/tasks/x",
    });
    expect(parseSlugRoute("/w/lucky/projects")).toEqual({
      workspace: "lucky",
      project: undefined,
      rest: "/projects",
    });
    expect(
      parseCanonicalRoute(`/workspaces/${wid.toUpperCase()}/my-tasks`),
    ).toEqual({
      workspaceId: wid,
      projectId: undefined,
      rest: "/my-tasks",
    });
  });

  it("rejects malformed routes", () => {
    // Malformed slugs still parse as slug routes, so the shell shows "missing"
    // instead of falling back to the active workspace.
    expect(parseSlugRoute("/w/BAD/settings")?.workspace).toBe("BAD");
    expect(parseSlugRoute("/w/team/p/BAD")?.project).toBe("BAD");
    expect(parseSlugRoute("/workspaces")).toBeNull();
    expect(parseCanonicalRoute("/workspaces/not-a-uuid/settings")).toBeNull();
    expect(parseCanonicalRoute(`/workspaces/${wid}x`)).toBeNull();
  });
});
