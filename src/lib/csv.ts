/** RFC 4180 field; a leading =, +, - or @ is neutralised so spreadsheets do not run it. */
export function csvField(value: string | number | boolean | undefined): string {
  if (value === undefined) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** CSV with a UTF-8 BOM (so Excel reads accents) and CRLF line ends. */
export function toCsv(header: string[], rows: (string | number | boolean | undefined)[][]): string {
  const lines = [header, ...rows].map((r) => r.map(csvField).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}
