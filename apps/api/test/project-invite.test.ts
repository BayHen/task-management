import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { PermissionService } from "../src/permission.service";
import { WorkspaceService } from "../src/workspace.service";

it.each([null, { archivedAt: new Date() }])(
  "rejects unavailable project %j before creating an invitation",
  async (project) => {
    const create = vi.fn();
    const tx = {
      $queryRaw: vi.fn(),
      membership: { findUnique: async () => ({ role: "OWNER" }) },
      project: { findFirst: async () => project },
      invitation: { create },
    };
    const service = new WorkspaceService(
      {
        $transaction: (run: (client: typeof tx) => unknown) => run(tx),
      } as never,
      new PermissionService(),
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.invite(randomUUID(), randomUUID(), {
        email: "recipient@example.test",
        role: "MEMBER",
        projectId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: expect.toBeOneOf([403, 404]) });
    expect(create).not.toHaveBeenCalled();
  },
);
