import "reflect-metadata";
import { generateKeyPairSync, sign } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { CertificateFormat } from "google-auth-library/build/src/auth/oauth2client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleIdentityService } from "../src/google-identity.service";
import { parseEnv } from "../src/config";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const clientId = "synthetic.apps.googleusercontent.com";
const env = parseEnv({
  WEB_ORIGIN: "http://localhost:3000",
  DATABASE_URL: "postgresql://localhost/google_test",
  REDIS_URL: "redis://localhost",
  JWT_SECRET: "synthetic-secret-at-least-32-characters",
  GOOGLE_CLIENT_ID: clientId,
});
function token(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const parts = [
    Buffer.from(JSON.stringify({ alg: "RS256", kid: "synthetic" })).toString(
      "base64url",
    ),
    Buffer.from(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: clientId,
        sub: "google-user",
        iat: now,
        exp: now + 3600,
        email: "Owner@example.test",
        email_verified: true,
        nonce: "a".repeat(64),
        name: "Google User",
        ...overrides,
      }),
    ).toString("base64url"),
  ];
  const message = parts.join(".");
  return `${message}.${sign("RSA-SHA256", Buffer.from(message), keys.privateKey).toString("base64url")}`;
}
afterEach(() => vi.restoreAllMocks());
describe("Google identity verification", () => {
  function service() {
    vi.spyOn(
      OAuth2Client.prototype,
      "getFederatedSignonCertsAsync",
    ).mockResolvedValue({
      certs: {
        synthetic: keys.publicKey
          .export({ type: "spki", format: "pem" })
          .toString(),
      },
      format: CertificateFormat.PEM,
    });
    return new GoogleIdentityService(env);
  }
  it("verifies a real RSA signature and normalizes the verified profile", async () => {
    expect(await service().verify(token())).toMatchObject({
      sub: "google-user",
      email: "owner@example.test",
      name: "Google User",
    });
  });
  it.each([
    { aud: "wrong-client" },
    { iss: "https://attacker.example" },
    { exp: Math.floor(Date.now() / 1000) - 3600 },
    { email_verified: false },
    { nonce: undefined },
  ])("rejects invalid token claims: %j", async (claims) => {
    await expect(service().verify(token(claims))).rejects.toThrow(
      "Invalid Google identity",
    );
  });
  it("rejects a tampered signature", async () => {
    const credential = token().split(".");
    credential[2] = Buffer.alloc(256).toString("base64url");
    await expect(service().verify(credential.join("."))).rejects.toThrow(
      "Invalid Google identity",
    );
  });
  it("keeps Google disabled without configuration", async () => {
    await expect(
      new GoogleIdentityService({ ...env, GOOGLE_CLIENT_ID: undefined }).verify(
        token(),
      ),
    ).rejects.toThrow("not configured");
  });
});
