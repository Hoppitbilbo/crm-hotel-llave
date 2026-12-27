// Tabella da esportare, uguale per CSV ed Excel.
// Gli importi arrivano in centesimi e si scrivono come numeri in soles, così Excel può sommarli.

export type ColType = "text" | "money" | "int" | "num";
export type Column = { key: string; label: string; type?: ColType; width?: number };
export type Chart = {
  kind: "line" | "bar" | "column";
  title: string;
  /** chiave della colonna con le categorie (asse X) e delle colonne con i valori */
  cat: string;
  series: string[];
  /** righe usate (dall'inizio della tabella); di default tutte */
  rows?: number;
};
export type Table = { name: string; columns: Column[]; rows: Record<string, unknown>[]; charts?: Chart[] };

export function cellValue(v: unknown, type: ColType | undefined): string | number | null {
  if (v === null || v === undefined || v === "") return null;
  if (type === "money") return Math.round(Number(v)) / 100;
  if (type === "int" || type === "num") return Number(v);
  return String(v);
}
