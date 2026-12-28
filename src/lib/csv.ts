/**
 * Safe CSV export utilities with spreadsheet formula-injection protection.
 */

const FORMULA_PREFIX_RE = /^[\t\r\n ]*[=+\-@]/;

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let str = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return /[",\n\r]/.test(escaped) ? `"${escaped}"` : escaped;
}

export function rowsToCsv(
  rows: ReadonlyArray<Record<string, unknown>>,
  columns?: ReadonlyArray<string>,
): string {
  if (rows.length === 0) {
    return columns && columns.length > 0 ? columns.map(sanitizeCsvCell).join(",") : "";
  }
  const headers = columns && columns.length > 0 ? [...columns] : Object.keys(rows[0]);
  const lines = [
    headers.map(sanitizeCsvCell).join(","),
    ...rows.map((row) => headers.map((col) => sanitizeCsvCell(row[col])).join(",")),
  ];
  return lines.join("\n");
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
