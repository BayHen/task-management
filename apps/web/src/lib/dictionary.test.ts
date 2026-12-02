import { expect, it } from "vitest";
import { dictionary } from "./dictionary";
it("keeps Vietnamese and English message keys complete", () => {
  expect(Object.keys(dictionary.vi).sort()).toEqual(
    Object.keys(dictionary.en).sort(),
  );
  for (const lang of Object.values(dictionary))
    for (const text of Object.values(lang))
      expect(text.trim().length).toBeGreaterThan(0);
});
