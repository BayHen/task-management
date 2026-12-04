import { expect, it } from "vitest";
import { enterpriseText } from "./enterprise-text";

it("keeps enterprise navigation and empty-state copy available in both locales", () => {
  expect(Object.keys(enterpriseText.vi).sort()).toEqual(
    Object.keys(enterpriseText.en).sort(),
  );
  for (const text of Object.values(enterpriseText))
    expect(Object.values(text).every((value) => value.trim().length > 0)).toBe(
      true,
    );
});
