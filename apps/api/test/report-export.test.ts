import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  encodeReport,
  spreadsheetText,
  ReportData,
} from "../src/report-export";
const data: ReportData = {
  columns: [
    { key: "title", vi: "Công việc", en: "Task" },
    { key: "rate", vi: "Hoàn thành", en: "Completion", type: "percent" },
    { key: "due", vi: "Hạn", en: "Due", type: "date" },
    { key: "estimate", vi: "Ước tính", en: "Estimate", type: "number" },
  ],
  rows: [
    {
      title: '=HYPERLINK("https://example.test")',
      rate: 0.25,
      due: "2026-12-02T17:00:00Z",
      estimate: null,
    },
    { title: "Tiếng Việt, có dấu\nDòng mới", rate: 0, due: null, estimate: 0 },
  ],
  total: 2,
  page: 1,
  pageSize: 100,
};
describe("secure report files", () => {
  it.each([
    "=SUM(1,1)",
    "+cmd",
    "-cmd",
    "@SUM(A1)",
    " \t=SUM(1,1)",
    "\u0000=CMD()",
    "\uFEFF＝CMD()",
  ])("neutralizes text formulas %j", (value) => {
    expect(spreadsheetText(value)).toBe(`'${value}`);
  });
  it("preserves normal Unicode text", () => {
    expect(spreadsheetText("Tiến độ dự án")).toBe("Tiến độ dự án");
  });
  it("writes BOM CSV with quoting, percentages and Vietnam calendar dates", async () => {
    const csv = (await encodeReport(data, "csv", "vi")).toString("utf8");
    expect(csv.startsWith('\ufeff"Công việc"')).toBe(true);
    expect(csv).toContain('"25.00%"');
    expect(csv).toContain('"2026-12-03"');
    expect(csv).toContain('"\'=HYPERLINK(""https://example.test"")"');
    expect(csv).toContain('"Tiếng Việt, có dấu\nDòng mới"');
  });
  it("writes a real XLSX with typed numbers, dates, empty estimates and no formulas", async () => {
    const bytes = await encodeReport(data, "xlsx", "en");
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
    const sheet = book.getWorksheet(1)!;
    expect(sheet.getCell("A1").value).toBe("Task");
    expect(sheet.getCell("A2").type).toBe(ExcelJS.ValueType.String);
    expect(sheet.getCell("B2").value).toBe(0.25);
    expect(sheet.getCell("B2").numFmt).toBe("0.00%");
    expect(sheet.getCell("C2").value).toEqual(new Date("2026-12-03T00:00:00Z"));
    expect(sheet.getCell("D2").value).toBeNull();
    expect(sheet.getCell("D3").value).toBe(0);
  });
  it("rejects oversized exports", async () => {
    await expect(
      encodeReport(
        { ...data, rows: Array.from({ length: 5001 }, () => data.rows[0]!) },
        "xlsx",
        "en",
      ),
    ).rejects.toThrow("limit");
  });
});
