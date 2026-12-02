import { afterEach, expect, it, vi } from "vitest";
import { recoveryFormSchema, recoveryRequest } from "./recovery";
afterEach(() => vi.unstubAllGlobals());
it("validates recovery email, password bounds and matching confirmation", () => {
  expect(recoveryFormSchema(false).safeParse({ email: "bad" }).success).toBe(
    false,
  );
  expect(
    recoveryFormSchema(false).safeParse({ email: "qa@example.test" }).success,
  ).toBe(true);
  expect(
    recoveryFormSchema(true).safeParse({
      password: "short",
      confirmation: "short",
    }).success,
  ).toBe(false);
  expect(
    recoveryFormSchema(true).safeParse({
      password: "valid-password-123",
      confirmation: "different",
    }).success,
  ).toBe(false);
  expect(
    recoveryFormSchema(true).safeParse({
      password: "valid-password-123",
      confirmation: "valid-password-123",
    }).success,
  ).toBe(true);
});
it("sends recovery without cookies or access tokens and does not retry invalid links", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 400 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    recoveryRequest("/auth/reset-password", {
      token: "synthetic",
      password: "test-password-123",
    }),
  ).rejects.toMatchObject({ status: 400 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0]![1]).toMatchObject({
    credentials: "omit",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
  });
  expect(fetchMock.mock.calls[0]![1].headers).not.toHaveProperty(
    "Authorization",
  );
});
