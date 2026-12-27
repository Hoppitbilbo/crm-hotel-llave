// Tabella → CSV leggibile da Excel.

import { type Column, type Table, cellValue } from "./table.ts";

/** Testo che Excel eseguirebbe come formula (=, +, -, @): si neutralizza con un apostrofo (CSV injection). */
const defuse = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

function csvCell(row: Table["rows"][number], { key, type }: Column): string {
  const value = cellValue(row[key], type);
  if (value === null) return "";
  if (typeof value === "string") return quote(defuse(value));
  return type === "money" ? value.toFixed(2) : String(value);
}

export function toCsv({ columns, rows }: Table): string {
  const lines = [
    columns.map((column) => quote(column.label)),
    ...rows.map((row) => columns.map((column) => csvCell(row, column))),
  ].map((cells) => cells.join(","));
  // BOM: Excel apre l'UTF-8 (tildes, ñ) correttamente solo se c'è
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
