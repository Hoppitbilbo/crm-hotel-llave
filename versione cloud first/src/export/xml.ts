// Pezzi comuni ai file XML di un .xlsx.

export const XML_HEADER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;

export const escapeXml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!))
    // caratteri di controllo non ammessi in XML
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

/** 0 → A, 25 → Z, 26 → AA */
export const columnName = (i: number): string =>
  (i < 26 ? String.fromCharCode(65 + i) : columnName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
/** Nome del foglio dentro una formula. */
export const sheetRef = (name: string) => `'${name.replace(/'/g, "''")}'`;
/** Nomi dei fogli: massimo 31 caratteri, senza []:*?/\ */
export const sheetName = (s: string) => s.replace(/[[\]:*?/\\]/g, " ").slice(0, 31);
