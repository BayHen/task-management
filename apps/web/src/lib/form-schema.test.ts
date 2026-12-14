import { expect, it } from "vitest";
import { authFormSchema, invitationToken } from "./form-schema";
it("rejects blank registration names and oversized input while allowing login-only fields", () => {
  const input = { email: "test@example.com", password: "password-123456" };
  expect(authFormSchema(true).safeParse(input).success).toBe(false);
  expect(
    authFormSchema(true).safeParse({
      ...input,
      name: "  ",
      workspaceName: "Team",
    }).success,
  ).toBe(false);
  expect(
    authFormSchema(true).safeParse({
      ...input,
      name: "Name",
      workspaceName: "Team",
      confirmation: input.password,
    }).success,
  ).toBe(true);
  expect(authFormSchema(false).safeParse(input).success).toBe(true);
});

it("requires matching confirmation only for registration", () => {
  const input = {
    email: "test@example.com",
    password: "password-123456",
    name: "Name",
    workspaceName: "Team",
  };
  for (const confirmation of [undefined, "", "different-password"]) {
    const result = authFormSchema(true).safeParse({ ...input, confirmation });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some((issue) => issue.path[0] === "confirmation"),
      ).toBe(true);
  }
  expect(
    authFormSchema(false).safeParse({
      email: input.email,
      password: input.password,
    }).success,
  ).toBe(true);
});
it("accepts a pasted invitation link or a bare token", () => {
  const token = "a-B_9".repeat(12);
  expect(invitationToken(` https://app.test/invitations#token=${token} `)).toBe(
    token,
  );
  expect(invitationToken(` ${token}\n`)).toBe(token);
});
