// Análisis (business intelligence) per l'amministrazione: indicatori su un periodo, confronto con il
// periodo precedente, problemi, suggerimenti ed esportazione in Excel/CSV.

import { type Ctx, requireRole } from "../ctx.ts";
import { bad } from "../errors.ts";
import { toCsv } from "../export/csv.ts";
import { toXlsx } from "../export/xlsx.ts";
import { computeMetrics } from "./metrics.ts";
import { findProblems } from "./problems.ts";
import { parseRange } from "./range.ts";
import { CSV_DATASETS, buildTables, datasetKey } from "./sheets.ts";
import { suggest } from "./suggestions.ts";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV_TYPE = "text/csv; charset=utf-8";

export function dashboard(c: Ctx) {
  requireRole(c.user, "admin");
  const metrics = computeMetrics(c.db, c.features, parseRange(c.query));
  return { ...metrics, problems: findProblems(metrics, c.features), suggestions: suggest(metrics), datasets: CSV_DATASETS };
}

const attachment = (body: string | Uint8Array, type: string, filename: string) =>
  new Response(body, { headers: { "content-type": type, "content-disposition": `attachment; filename="${filename}"` } });

export function exportData(c: Ctx) {
  requireRole(c.user, "admin");
  const range = parseRange(c.query);
  const format = c.query.get("format") ?? "xlsx";
  if (format !== "xlsx" && format !== "csv") throw bad("Formato no válido (xlsx o csv)");

  const tables = buildTables({ db: c.db, features: c.features, range, metrics: computeMetrics(c.db, c.features, range) });
  const filename = `llave-${range.from}_${range.to}`;
  if (format === "xlsx") return attachment(new Uint8Array(toXlsx(tables)), XLSX_TYPE, `${filename}.xlsx`);

  const dataset = c.query.get("dataset") ?? "por-dia";
  const table = tables.find(({ name }) => datasetKey(name) === dataset);
  if (!table) throw bad(`Datos desconocidos. Opciones: ${tables.map(({ name }) => datasetKey(name)).join(", ")}`);
  return attachment(toCsv(table), CSV_TYPE, `${filename}_${dataset}.csv`);
}
