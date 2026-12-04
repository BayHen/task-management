import { expect, it } from "vitest";
import { coreDictionary, message } from "./core-dictionary";
it("keeps core Vietnamese and English translations in parity", () => {
  expect(Object.keys(coreDictionary.vi).sort()).toEqual(
    Object.keys(coreDictionary.en).sort(),
  );
});
it("explains rate limiting in both locales", () => {
  for (const t of [coreDictionary.vi, coreDictionary.en])
    expect(message(t, { status: 429 })).toBe(t.rateLimited);
});
