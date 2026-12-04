import { expect, it } from "vitest";
import { JwtService } from "@nestjs/jwt";
import { randomUUID } from "node:crypto";
import { workspaceRateTracker } from "../src/rate-limit.storage";

it("uses signed account identity across sessions, while public and invalid requests retain IP limits", async () => {
  const jwt = new JwtService();
  const secret = "synthetic-rate-limit-only-secret";
  const sub = randomUUID();
  const token = (user = sub, options = {}) =>
    jwt.sign(
      { sub: user, sid: randomUUID() },
      {
        secret,
        issuer: "taskflow-api",
        audience: "taskflow-web",
        expiresIn: 60,
        ...options,
      },
    );
  const request = (
    authorization: string,
    originalUrl = "/api/workspaces/w/projects",
  ) => ({
    originalUrl,
    ip: "127.0.0.1",
    headers: { authorization: `Bearer ${authorization}` },
  });
  expect(await workspaceRateTracker(request(token()), jwt, secret)).toBe(
    `user:${sub}`,
  );
  expect(await workspaceRateTracker(request(token()), jwt, secret)).toBe(
    `user:${sub}`,
  );
  const other = randomUUID();
  expect(await workspaceRateTracker(request(token(other)), jwt, secret)).toBe(
    `user:${other}`,
  );
  expect(
    await workspaceRateTracker(
      request(token(), "/api/auth/login"),
      jwt,
      secret,
    ),
  ).toBe("ip:127.0.0.1");
  expect(
    await workspaceRateTracker(
      request(token(), "/api/workspaces-spoof"),
      jwt,
      secret,
    ),
  ).toBe("ip:127.0.0.1");
  expect(
    await workspaceRateTracker(
      request(token(sub, { secret: "wrong-secret" })),
      jwt,
      secret,
    ),
  ).toBe("ip:127.0.0.1");
  expect(
    await workspaceRateTracker(
      request(token(sub, { expiresIn: -1 })),
      jwt,
      secret,
    ),
  ).toBe("ip:127.0.0.1");
  expect(
    await workspaceRateTracker(
      request(token(sub, { audience: "wrong" })),
      jwt,
      secret,
    ),
  ).toBe("ip:127.0.0.1");
});
