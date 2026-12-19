import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { hashToken, newToken } from "../src/security";
import { EmailOutboxService } from "../src/email-outbox.service";
import { NotificationService } from "../src/notification.service";
import { EmailService, Mail } from "../src/email.service";
config({ path: "../../.env", quiet: true });
async function run() {
  if (process.env.NODE_ENV === "production")
    throw new Error("No production integration tests");
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated _test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  await app.get(NotificationService).onModuleDestroy();
  const emailOutbox = app.get(EmailOutboxService);
  const base = (await app.getUrl()) + "/api";
  const db = app.get(PrismaService);
  const users: string[] = [];
  const wids: string[] = [];
  const suffix = randomUUID();
  async function req(
    path: string,
    token: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) {
    return fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: env.WEB_ORIGIN,
        Authorization: "Bearer " + token,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function register(index: number) {
    const res = await req("/auth/register", "", {
      email: `workspace-${index}-${suffix}@example.test`,
      password: "test-password-12345",
      name: "Person " + index,
      workspaceName: "Workspace " + index,
    });
    assert.equal(res.status, 201);
    const { accessToken } = (await res.json()) as { accessToken: string };
    const user = await db.user.findUniqueOrThrow({
      where: { email: `workspace-${index}-${suffix}@example.test` },
    });
    users.push(user.id);
    const memberships = await db.membership.findMany({
      where: { userId: user.id },
    });
    wids.push(memberships[0]!.workspaceId);
    return { token: accessToken, user };
  }
  try {
    const owner = await register(0);
    const manager = await register(1);
    const member = await register(2);
    const viewer = await register(3);
    const outsider = await register(4);
    const wid = wids[0]!;
    const path = "/workspaces/" + wid;
    for (const [person, role] of [
      [manager, "MANAGER"],
      [member, "MEMBER"],
      [viewer, "VIEWER"],
    ] as const)
      await db.membership.create({
        data: { userId: person.user.id, workspaceId: wid, role },
      });
    const created = await req("/workspaces", owner.token, {
      name: "Created workspace",
      description: "Description",
    });
    assert.equal(created.status, 201);
    const newWorkspace = (await created.json()) as { id: string };
    wids.push(newWorkspace.id);
    assert.equal(
      (await req("/workspaces/" + newWorkspace.id, owner.token)).status,
      200,
    );
    assert.equal((await req(path, outsider.token)).status, 404);
    assert.equal((await req(path + "/members", outsider.token)).status, 404);
    for (const [viewerAccount, seesAll] of [
      [owner, true],
      [manager, true],
      [member, false],
      [viewer, false],
    ] as const) {
      const people = (await (
        await req(path + "/members", viewerAccount.token)
      ).json()) as { userId: string; user: { name: string; email?: string } }[];
      assert.equal(people.length, 4);
      for (const person of people) {
        assert.ok(person.user.name);
        assert.equal(
          "email" in person.user,
          seesAll || person.userId === viewerAccount.user.id,
        );
      }
    }
    assert.equal(
      (
        await req(
          path,
          viewer.token,
          { name: "Denied", description: "" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path,
          member.token,
          { name: "Denied", description: "" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path,
          manager.token,
          { name: "Updated", description: "Updated" },
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await req(
          path + "/members/" + owner.user.id,
          manager.token,
          { role: "MEMBER" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path + "/members/" + member.user.id,
          manager.token,
          { role: "MANAGER" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path + "/members/" + manager.user.id,
          manager.token,
          { role: "MEMBER" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal((await req(path + "/leave", owner.token, {})).status, 409);
    assert.equal(
      (
        await req(
          path + "/members/" + owner.user.id,
          owner.token,
          undefined,
          "DELETE",
        )
      ).status,
      403,
    );
    const invitation = await req(path + "/invitations", owner.token, {
      email: outsider.user.email,
      role: "MEMBER",
    });
    assert.equal(invitation.status, 201);
    const invite = (await invitation.json()) as { id: string; link: string };
    const token = new URLSearchParams(new URL(invite.link).hash.slice(1)).get(
      "token",
    )!;
    assert.ok(token);
    const stored = await db.invitation.findUniqueOrThrow({
      where: { id: invite.id },
    });
    assert.equal(stored.tokenHash, hashToken(token));
    assert.notEqual(stored.tokenHash, token);
    assert.equal(
      (await req("/invitations/accept", member.token, { token })).status,
      400,
    );
    const acceptance = await Promise.all([
      req("/invitations/accept", outsider.token, { token }),
      req("/invitations/accept", outsider.token, { token }),
    ]);
    assert.deepEqual(acceptance.map((r) => r.status).sort(), [201, 400]);
    assert.equal((await req(path, outsider.token)).status, 200);
    const list = await req(path + "/invitations", owner.token);
    assert.equal((await list.text()).includes(token), false);
    const expiryToken = newToken();
    await db.invitation.create({
      data: {
        workspaceId: wid,
        email: outsider.user.email,
        role: "MEMBER",
        createdBy: owner.user.id,
        tokenHash: hashToken(expiryToken),
        expiresAt: new Date(0),
      },
    });
    assert.equal(
      (await req("/invitations/accept", outsider.token, { token: expiryToken }))
        .status,
      400,
    );
    const revokedToken = newToken();
    await db.invitation.create({
      data: {
        workspaceId: wid,
        email: outsider.user.email,
        role: "MEMBER",
        createdBy: owner.user.id,
        tokenHash: hashToken(revokedToken),
        expiresAt: new Date(Date.now() + 100000),
        revokedAt: new Date(),
      },
    });
    assert.equal(
      (
        await req("/invitations/accept", outsider.token, {
          token: revokedToken,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(
          path + "/members/" + outsider.user.id,
          manager.token,
          undefined,
          "DELETE",
        )
      ).status,
      200,
    );
    assert.equal((await req(path, outsider.token)).status, 404);
    assert.equal(
      (
        await req(path + "/invitations", manager.token, {
          email: outsider.user.email,
          role: "MANAGER",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(path + "/invitations", viewer.token, {
          email: outsider.user.email,
          role: "MEMBER",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path,
          owner.token,
          { name: "Bad", description: "", role: "OWNER" },
          "PATCH",
        )
      ).status,
      400,
    );
    const mail = app.get(EmailService);
    const originalSend = mail.send.bind(mail);
    const originalAvailable = mail.available.bind(mail);
    const sent: Mail[] = [];
    mail.available = () => true;
    mail.send = async (m) => {
      sent.push(m);
      return `test-provider-id-${sent.length}`;
    };
    const emailInvite = await req(path + "/invitations", owner.token, {
      email: outsider.user.email,
      role: "VIEWER",
      delivery: "EMAIL",
    });
    assert.equal(emailInvite.status, 201);
    await emailOutbox.deliver();
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /invitations#token=/);
    assert.equal((await emailInvite.text()).includes("#token="), false);
    // A failing notification-email stage must not starve invitation delivery.
    const notifications = app.get(NotificationService) as unknown as {
      dispatchEmail: () => Promise<void>;
      deliver: () => Promise<void>;
    };
    const originalDispatch = notifications.dispatchEmail;
    notifications.dispatchEmail = async () => {
      throw new Error("Synthetic notification email failure");
    };
    const stageInvite = await req(path + "/invitations", owner.token, {
      email: `stage-${suffix}@example.test`,
      role: "VIEWER",
      delivery: "EMAIL",
    });
    assert.equal(stageInvite.status, 201);
    const { id: stageInviteId } = (await stageInvite.json()) as { id: string };
    await assert.rejects(
      notifications.deliver(),
      /Synthetic notification email failure/,
    );
    notifications.dispatchEmail = originalDispatch;
    assert.equal(sent.length, 2);
    assert.equal(
      (await db.invitation.findUniqueOrThrow({ where: { id: stageInviteId } }))
        .deliveryStatus,
      "ACCEPTED_BY_PROVIDER",
    );
    mail.send = originalSend;
    mail.available = originalAvailable;
    // Current issuer role must remain authoritative after creation.
    const issuerInvite = await req(path + "/invitations", manager.token, {
      email: `issuer-${suffix}@example.test`,
      role: "MEMBER",
    });
    assert.equal(issuerInvite.status, 201);
    const issuerLink = (await issuerInvite.json()) as {
      id: string;
      link: string;
    };
    await db.invitation.update({
      where: { id: issuerLink.id },
      data: { email: outsider.user.email },
    });
    assert.equal(
      (
        await req(
          path + "/members/" + manager.user.id,
          owner.token,
          { role: "MEMBER" },
          "PATCH",
        )
      ).status,
      200,
    );
    const issuerToken = new URLSearchParams(
      new URL(issuerLink.link).hash.slice(1),
    ).get("token")!;
    assert.equal(
      (await req("/invitations/accept", outsider.token, { token: issuerToken }))
        .status,
      403,
    );
    assert.equal(
      (
        await req(
          path + "/members/" + manager.user.id,
          owner.token,
          { role: "MANAGER" },
          "PATCH",
        )
      ).status,
      200,
    );
    const duplicates = await Promise.all([
      req(path + "/invitations", owner.token, {
        email: `dupe-${suffix}@example.test`,
        role: "MEMBER",
      }),
      req(path + "/invitations", owner.token, {
        email: `dupe-${suffix}@example.test`,
        role: "MEMBER",
      }),
    ]);
    assert.deepEqual(duplicates.map((r) => r.status).sort(), [201, 409]);
    // Revoke and accept serialize; no accepted membership can be created after revocation.
    const existingPending = await db.invitation.findMany({
      where: {
        workspaceId: wid,
        email: outsider.user.email,
        acceptedAt: null,
        revokedAt: null,
      },
    });
    await db.invitation.updateMany({
      where: { id: { in: existingPending.map((i) => i.id) } },
      data: { revokedAt: new Date() },
    });
    const racingInvite = await req(path + "/invitations", owner.token, {
      email: outsider.user.email,
      role: "MEMBER",
    });
    assert.equal(racingInvite.status, 201);
    const raceData = (await racingInvite.json()) as {
      id: string;
      link: string;
    };
    const raceToken = new URLSearchParams(
      new URL(raceData.link).hash.slice(1),
    ).get("token")!;
    const [revokeResult, acceptResult] = await Promise.all([
      req(path + `/invitations/${raceData.id}/revoke`, owner.token, {}),
      req("/invitations/accept", outsider.token, { token: raceToken }),
    ]);
    assert.ok(
      (revokeResult.status === 201 && acceptResult.status === 400) ||
        (revokeResult.status === 409 && acceptResult.status === 201),
    );
    const acceptedMembership = await db.membership.findUnique({
      where: {
        userId_workspaceId: { userId: outsider.user.id, workspaceId: wid },
      },
    });
    assert.equal(!!acceptedMembership, acceptResult.status === 201);
    if (acceptedMembership)
      await db.membership.delete({
        where: {
          userId_workspaceId: { userId: outsider.user.id, workspaceId: wid },
        },
      });
    // Removal and a privileged update serialize on the same workspace lock.
    const [removal, update] = await Promise.all([
      req(
        path + "/members/" + manager.user.id,
        owner.token,
        undefined,
        "DELETE",
      ),
      req(
        path,
        manager.token,
        { name: "Raced update", description: "" },
        "PATCH",
      ),
    ]);
    assert.equal(removal.status, 200);
    assert.ok([200, 404].includes(update.status));
    assert.equal(
      (
        await req(
          path,
          manager.token,
          { name: "After removal", description: "" },
          "PATCH",
        )
      ).status,
      404,
    );
    await db.membership.create({
      data: { workspaceId: wid, userId: manager.user.id, role: "MANAGER" },
    });
    const actions = await db.auditLog.findMany({
      where: { workspaceId: wid },
      select: { action: true },
    });
    for (const action of [
      "workspace.updated",
      "invitation.created",
      "invitation.accepted",
      "member.removed",
    ])
      assert.ok(actions.some((a) => a.action === action));
    mail.available = () => true;
    mail.send = async () => {
      throw new Error("Revoked invitations must not be sent");
    };
    const revokedDelivery = await req(path + "/invitations", owner.token, {
      email: `provider-${suffix}@example.test`,
      role: "MEMBER",
      delivery: "EMAIL",
    });
    assert.equal(revokedDelivery.status, 201);
    const queuedInvitation = (await revokedDelivery.json()) as {
      id: string;
      deliveryStatus: string;
    };
    assert.equal(queuedInvitation.deliveryStatus, "PENDING");
    assert.equal(
      (
        await req(
          path + `/invitations/${queuedInvitation.id}/revoke`,
          owner.token,
          {},
        )
      ).status,
      201,
    );
    await emailOutbox.deliver();
    assert.equal(
      (
        await db.emailOutbox.findUniqueOrThrow({
          where: { key: `invitation-${queuedInvitation.id}` },
        })
      ).status,
      "FAILED",
    );
    mail.send = originalSend;
    mail.available = originalAvailable;
    assert.ok(
      await db.auditLog.count({
        where: { workspaceId: wid, action: "invitation.revoked" },
      }),
    );
    // Project invitations: invitee joins the workspace and the project on accept.
    const projectInvitee = await register(5);
    const staleInvitee = await register(6);
    async function createProject(name: string) {
      const res = await req(path + "/projects", owner.token, { name });
      assert.equal(res.status, 201);
      return ((await res.json()) as { id: string }).id;
    }
    async function inviteToken(res: Response) {
      assert.equal(res.status, 201);
      const body = (await res.json()) as { id: string; link: string };
      return {
        id: body.id,
        token: new URLSearchParams(new URL(body.link).hash.slice(1)).get(
          "token",
        )!,
      };
    }
    const invitedProject = await createProject("Invited project");
    assert.equal(
      (
        await req(path + "/invitations", member.token, {
          email: projectInvitee.user.email,
          role: "MEMBER",
          projectId: invitedProject,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(path + "/invitations", owner.token, {
          email: projectInvitee.user.email,
          role: "MEMBER",
          projectId: randomUUID(),
        })
      ).status,
      404,
    );
    const versionBefore = (
      await db.project.findUniqueOrThrow({ where: { id: invitedProject } })
    ).version;
    const projectInvite = await inviteToken(
      await req(path + "/invitations", owner.token, {
        email: projectInvitee.user.email,
        role: "MEMBER",
        projectId: invitedProject,
      }),
    );
    assert.equal(
      (
        await db.invitation.findUniqueOrThrow({
          where: { id: projectInvite.id },
        })
      ).projectId,
      invitedProject,
    );
    const projectAccept = await req(
      "/invitations/accept",
      projectInvitee.token,
      {
        token: projectInvite.token,
      },
    );
    assert.equal(projectAccept.status, 201);
    assert.deepEqual(await projectAccept.json(), {
      workspaceId: wid,
      projectId: invitedProject,
    });
    assert.ok(
      await db.projectMember.findUnique({
        where: {
          projectId_userId_workspaceId: {
            projectId: invitedProject,
            userId: projectInvitee.user.id,
            workspaceId: wid,
          },
        },
      }),
    );
    assert.equal(
      (await db.project.findUniqueOrThrow({ where: { id: invitedProject } }))
        .version,
      versionBefore + 1,
    );
    assert.equal(
      await db.auditLog.count({
        where: {
          projectId: invitedProject,
          actorId: projectInvitee.user.id,
          action: "project.member_added",
        },
      }),
      1,
    );
    // An archived project no longer admits invitees; workspace access still applies.
    const staleProject = await createProject("Stale project");
    const staleInvite = await inviteToken(
      await req(path + "/invitations", owner.token, {
        email: staleInvitee.user.email,
        role: "MEMBER",
        projectId: staleProject,
      }),
    );
    await db.project.update({
      where: { id: staleProject },
      data: { archivedAt: new Date() },
    });
    const staleAccept = await req("/invitations/accept", staleInvitee.token, {
      token: staleInvite.token,
    });
    assert.equal(staleAccept.status, 201);
    assert.deepEqual(await staleAccept.json(), {
      workspaceId: wid,
      projectId: null,
    });
    assert.ok(
      await db.membership.findUnique({
        where: {
          userId_workspaceId: {
            userId: staleInvitee.user.id,
            workspaceId: wid,
          },
        },
      }),
    );
    assert.equal(
      await db.projectMember.count({
        where: { projectId: staleProject, userId: staleInvitee.user.id },
      }),
      0,
    );
    // A demoted issuer's old project-invite link admits nobody.
    const demotedInvitee = await register(7);
    const demotedInvite = await inviteToken(
      await req(path + "/invitations", manager.token, {
        email: demotedInvitee.user.email,
        role: "MEMBER",
        projectId: invitedProject,
      }),
    );
    assert.equal(
      (
        await req(
          path + "/members/" + manager.user.id,
          owner.token,
          { role: "MEMBER" },
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await req("/invitations/accept", demotedInvitee.token, {
          token: demotedInvite.token,
        })
      ).status,
      403,
    );
    assert.equal(
      await db.membership.count({
        where: { workspaceId: wid, userId: demotedInvitee.user.id },
      }),
      0,
    );
    assert.equal(
      await db.projectMember.count({
        where: { projectId: invitedProject, userId: demotedInvitee.user.id },
      }),
      0,
    );
    assert.equal(
      (
        await req(
          path + "/members/" + manager.user.id,
          owner.token,
          { role: "MANAGER" },
          "PATCH",
        )
      ).status,
      200,
    );
    const transfers = await Promise.all([
      req(path + "/transfer-ownership", owner.token, {
        userId: manager.user.id,
      }),
      req(path + "/transfer-ownership", owner.token, {
        userId: member.user.id,
      }),
    ]);
    assert.deepEqual(transfers.map((r) => r.status).sort(), [201, 403]);
    assert.equal(
      await db.membership.count({ where: { workspaceId: wid, role: "OWNER" } }),
      1,
    );
    assert.equal((await req(path + "/leave", viewer.token, {})).status, 201);
    assert.equal((await req(path, viewer.token)).status, 404);
    console.log(
      "PASS: workspace creation/switching/settings, current-role policy, owner invariant, concurrent ownership transfer, invitations hashed/one-use/expiry/revoke/email mismatch, project invitations join workspace+project, skip archived projects and die with issuer authority, provider contract mock, cross-workspace denials, membership removal and leave",
    );
  } finally {
    await db.workspace.deleteMany({ where: { id: { in: wids } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
