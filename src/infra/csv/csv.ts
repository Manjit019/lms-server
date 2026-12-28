// Excel needs the byte order mark to read UTF-8 correctly
const BOM = '\uFEFF';

// A cell starting with one of these is treated as a formula by spreadsheets. Names and
// titles come from users, so neutralize them.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(columns: string[], rows: (string | number | null)[][]): string {
  const lines = [columns, ...rows].map((row) => row.map(csvCell).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
