import "reflect-metadata";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { CertificateFormat } from "google-auth-library/build/src/auth/oauth2client";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { hashToken } from "../src/security";

config({ path: "../../.env", quiet: true });
async function run() {
  if (
    process.env.NODE_ENV === "production" ||
    !new URL(process.env.DATABASE_URL!).pathname.endsWith("_test")
  )
    throw new Error("Dedicated test database required");
  const clientId = "synthetic.apps.googleusercontent.com";
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    GOOGLE_CLIENT_ID: clientId,
  });
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const original = OAuth2Client.prototype.getFederatedSignonCertsAsync;
  OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => ({
    certs: {
      synthetic: keys.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
    },
    format: CertificateFormat.PEM,
  });
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const db = app.get(PrismaService),
    base = (await app.getUrl()) + "/api";
  const email = `${randomUUID()}@example.test`,
    passwordEmail = `${randomUUID()}@example.test`,
    subject = randomUUID();
  const nonces: string[] = [];
  function token(
    nonce: string,
    sub = subject,
    overrides: Record<string, unknown> = {},
  ) {
    const now = Math.floor(Date.now() / 1000);
    const message = [
      JSON.stringify({ alg: "RS256", kid: "synthetic" }),
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: clientId,
        sub,
        iat: now,
        exp: now + 3600,
        email,
        email_verified: true,
        nonce,
        name: "Google QA",
        ...overrides,
      }),
    ]
      .map((value) => Buffer.from(value).toString("base64url"))
      .join(".");
    return `${message}.${sign("RSA-SHA256", Buffer.from(message), keys.privateKey).toString("base64url")}`;
  }
  async function request(
    path: string,
    body?: unknown,
    cookie = "",
    origin = env.WEB_ORIGIN,
  ) {
    return fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function challenge() {
    const response = await request("/auth/google/challenge", {});
    assert.equal(response.status, 201);
    const { nonce } = (await response.json()) as { nonce: string };
    nonces.push(nonce);
    assert.match(response.headers.get("set-cookie")!, /HttpOnly/);
    return {
      nonce,
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    };
  }
  try {
    assert.equal(
      (
        await request(
          "/auth/google/challenge",
          {},
          "",
          "https://attacker.example",
        )
      ).status,
      403,
    );
    assert.equal(
      (await request("/auth/google", { credential: "invalid" })).status,
      401,
    );
    const first = await challenge();
    assert.equal(
      (
        await request(
          "/auth/google",
          { credential: token("b".repeat(64)) },
          first.cookie,
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await request(
          "/auth/google",
          {
            credential: token(first.nonce, subject, { email_verified: false }),
          },
          first.cookie,
        )
      ).status,
      401,
    );
    const login = await request(
      "/auth/google",
      { credential: token(first.nonce) },
      first.cookie,
    );
    assert.equal(login.status, 200);
    const { accessToken } = (await login.json()) as { accessToken: string };
    assert.match(login.headers.get("set-cookie")!, /taskflow_refresh=/);
    const me = await fetch(base + "/auth/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(me.status, 200);
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.googleSubject, subject);
    assert.equal(user.passwordHash, null);
    assert.equal(
      await db.membership.count({ where: { userId: user.id, role: "OWNER" } }),
      1,
    );
    assert.equal(
      (
        await request(
          "/auth/google",
          { credential: token(first.nonce) },
          first.cookie,
        )
      ).status,
      401,
    );
    const next = await challenge();
    assert.equal(
      (
        await request(
          "/auth/google",
          { credential: token(next.nonce) },
          next.cookie,
        )
      ).status,
      200,
    );
    assert.equal(await db.membership.count({ where: { userId: user.id } }), 1);
    const conflict = await challenge();
    await db.user.create({
      data: {
        email: passwordEmail,
        name: "Existing password user",
        passwordHash: "synthetic-existing-password-hash",
      },
    });
    assert.equal(
      (
        await request(
          "/auth/google",
          {
            credential: token(conflict.nonce, randomUUID(), {
              email: passwordEmail,
            }),
          },
          conflict.cookie,
        )
      ).status,
      409,
    );
    assert.equal(
      (await db.user.findUniqueOrThrow({ where: { email } })).googleSubject,
      subject,
    );
    const unchanged = await db.user.findUniqueOrThrow({
      where: { email: passwordEmail },
    });
    assert.equal(unchanged.googleSubject, null);
    assert.equal(unchanged.passwordHash, "synthetic-existing-password-hash");
    const expired = await challenge();
    await db.googleLoginChallenge.update({
      where: { tokenHash: hashToken(expired.nonce) },
      data: { expiresAt: new Date(0) },
    });
    assert.equal(
      (
        await request(
          "/auth/google",
          { credential: token(expired.nonce) },
          expired.cookie,
        )
      ).status,
      401,
    );
    const parallel = await challenge();
    const statuses = await Promise.all(
      [0, 1].map(
        async () =>
          (
            await request(
              "/auth/google",
              { credential: token(parallel.nonce) },
              parallel.cookie,
            )
          ).status,
      ),
    );
    assert.deepEqual(statuses.sort(), [200, 401]);
    delete env.GOOGLE_CLIENT_ID;
    assert.equal((await request("/auth/google/challenge", {})).status, 503);
    assert.deepEqual(await (await request("/auth/google/config")).json(), {
      clientId: null,
    });
    console.log(
      "PASS: Google RSA verification, nonce/cookie/origin binding, first signup/workspace, existing Google login, no email auto-link, replay, expiry, concurrent single-use and canonical protected sessions (synthetic keys, not live Google)",
    );
  } finally {
    const users = await db.user.findMany({
      where: { email },
      select: { id: true },
    });
    const memberships = await db.membership.findMany({
      where: { userId: { in: users.map((user) => user.id) } },
      select: { workspaceId: true },
    });
    await db.workspace.deleteMany({
      where: { id: { in: memberships.map((m) => m.workspaceId) } },
    });
    await db.user.deleteMany({
      where: { email: { in: [email, passwordEmail] } },
    });
    await db.googleLoginChallenge.deleteMany({
      where: { tokenHash: { in: nonces.map(hashToken) } },
    });
    OAuth2Client.prototype.getFederatedSignonCertsAsync = original;
    await app.close();
  }
}
void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
