import ExcelJS from "exceljs";

export type ReportCell = string | number | null;
export type ReportColumn = {
  key: string;
  en: string;
  vi: string;
  type?: "number" | "percent" | "date";
};
export type ReportData = {
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  total: number;
  page: number;
  pageSize: number;
};
export const exportRowLimit = 5000;

export function spreadsheetText(value: string) {
  let index = 0;
  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (value[index]!.trim() !== "" && code > 31 && (code < 127 || code > 159))
      break;
    index++;
  }
  return /^[=+\-@＝＋－＠]/u.test(value.slice(index)) ? `'${value}` : value;
}

export function reportingDate(value: string) {
  return new Date(new Date(value).getTime() + 7 * 3600000)
    .toISOString()
    .slice(0, 10);
}

export async function encodeReport(
  data: ReportData,
  format: "csv" | "xlsx",
  locale: "vi" | "en",
) {
  if (data.rows.length > exportRowLimit)
    throw new RangeError("Export row limit exceeded");
  const values = data.rows.map((row) =>
    data.columns.map((column) => {
      const value = row[column.key] ?? null;
      return typeof value === "string"
        ? column.type === "date"
          ? reportingDate(value)
          : spreadsheetText(value)
        : value;
    }),
  );
  if (format === "csv") {
    const quote = (value: ReportCell) =>
      `"${String(value ?? "").replaceAll('"', '""')}"`;
    const formatted = values.map((row) =>
      row.map((value, index) =>
        data.columns[index]!.type === "percent" && typeof value === "number"
          ? `${(value * 100).toFixed(2)}%`
          : value,
      ),
    );
    return Buffer.from(
      "\ufeff" +
        [data.columns.map((column) => column[locale]), ...formatted]
          .map((row) => row.map(quote).join(","))
          .join("\r\n") +
        "\r\n",
      "utf8",
    );
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("TaskFlow", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  sheet.columns = data.columns.map((column) => ({
    header: column[locale],
    key: column.key,
    width: column.type === "number" || column.type === "percent" ? 18 : 30,
  }));
  values.forEach((row) => sheet.addRow(row));
  data.columns.forEach((column, index) => {
    const cells = sheet.getColumn(index + 1);
    cells.numFmt =
      column.type === "percent"
        ? "0.00%"
        : column.type === "number"
          ? "0.##"
          : "@";
    if (column.type === "date") {
      cells.numFmt = "dd/mm/yyyy";
      cells.eachCell((cell, rowNumber) => {
        if (rowNumber > 1 && typeof cell.value === "string")
          cell.value = new Date(`${cell.value}T00:00:00Z`);
      });
    }
  });
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, sheet.rowCount), column: data.columns.length },
  };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
