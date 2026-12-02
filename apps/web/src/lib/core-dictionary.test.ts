import { expect, it } from "vitest";
import { coreDictionary } from "./core-dictionary";
it("keeps core Vietnamese and English translations in parity", () => {
  expect(Object.keys(coreDictionary.vi).sort()).toEqual(
    Object.keys(coreDictionary.en).sort(),
  );
});
