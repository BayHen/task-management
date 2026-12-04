import { describe, expect, it } from "vitest";
import { foldSearch, searchText } from "./search";
import { reportText } from "./report-text";
describe("search and reporting labels", () => {
  it("folds Vietnamese accents, including decomposed characters and Đ", () => {
    expect(foldSearch("ĐỘ ƯU TIÊN")).toBe("do uu tien");
    expect(foldSearch("Công việc".normalize("NFD"))).toBe("cong viec");
  });
  it("treats markup and wildcards as literal text", () => {
    expect(foldSearch('<img onerror="alert(1)">%_')).toBe(
      '<img onerror="alert(1)">%_',
    );
  });
  it("keeps VI/EN labels in parity", () => {
    expect(Object.keys(searchText.vi).sort()).toEqual(
      Object.keys(searchText.en).sort(),
    );
    expect(Object.keys(reportText.vi).sort()).toEqual(
      Object.keys(reportText.en).sort(),
    );
  });
});
