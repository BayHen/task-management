import { expect, it } from "vitest";
import { authFormSchema } from "./form-schema";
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
    }).success,
  ).toBe(true);
  expect(authFormSchema(false).safeParse(input).success).toBe(true);
});
