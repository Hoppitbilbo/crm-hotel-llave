// Tabelle → Excel (.xlsx) con grafici nativi, senza dipendenze: un .xlsx è uno zip di file XML.

import { type ChartRef, chartXml, drawingXml } from "./chart.ts";
import { STYLES, sheetXml } from "./sheet.ts";
import type { Table } from "./table.ts";
import { XML_HEADER, columnName, escapeXml, sheetName, sheetRef } from "./xml.ts";
import { type ZipEntry, zip } from "./zip.ts";

const OFFICE = "application/vnd.openxmlformats-officedocument";

type Relation = [id: string, type: string, target: string];
const relationsXml = (relations: Relation[]) => `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relations.map(([id, type, target]) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;

const contentType = (path: string, type: string) => `<Override PartName="/${path}" ContentType="${OFFICE}.${type}+xml"/>`;

/** I file dei fogli, con i loro grafici, e le dichiarazioni per [Content_Types].xml. */
function sheetFiles(tables: Table[]): { files: ZipEntry[]; contentTypes: string[] } {
  const files: ZipEntry[] = [];
  const contentTypes: string[] = [];
  const add = (path: string, type: string, xml: string) => {
    files.push([path, xml]);
    contentTypes.push(contentType(path, type));
  };
  let chartCount = 0;
  let drawingCount = 0;

  tables.forEach((table, i) => {
    const charts = table.rows.length ? table.charts ?? [] : [];
    add(`xl/worksheets/sheet${i + 1}.xml`, "spreadsheetml.worksheet", sheetXml(table, charts.length > 0));
    if (!charts.length) return;

    const chartRefs: ChartRef[] = charts.map((chart, k) => {
      const number = ++chartCount;
      add(`xl/charts/chart${number}.xml`, "drawingml.chart", chartXml(table, chart));
      return { relId: `rId${k + 1}`, number };
    });
    const drawing = `drawing${++drawingCount}.xml`;
    add(`xl/drawings/${drawing}`, "drawing", drawingXml(chartRefs, table.columns.length + 1));
    files.push([`xl/drawings/_rels/${drawing}.rels`, relationsXml(chartRefs.map((ref) => [ref.relId, "chart", `../charts/chart${ref.number}.xml`]))]);
    files.push([`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, relationsXml([["rId1", "drawing", `../drawings/${drawing}`]])]);
  });
  return { files, contentTypes };
}

/** I filtri delle intestazioni: Excel li vuole anche come nomi definiti. */
function filterName({ name, columns, rows }: Table, index: number): string {
  if (!rows.length) return "";
  const range = `${escapeXml(sheetRef(sheetName(name)))}!$A$1:$${columnName(columns.length - 1)}$${rows.length + 1}`;
  return `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">${range}</definedName>`;
}

function workbookXml(tables: Table[]): string {
  const sheets = tables.map((table, i) => `<sheet name="${escapeXml(sheetName(table.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
  const filters = tables.map(filterName).join("");
  return `${XML_HEADER}
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheets}</sheets>
${filters ? `<definedNames>${filters}</definedNames>` : ""}
</workbook>`;
}

const contentTypesXml = (contentTypes: string[]) => `${XML_HEADER}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${contentTypes.join("\n")}
</Types>`;

export function toXlsx(tables: Table[]): Buffer {
  const sheets = sheetFiles(tables);
  const contentTypes = [
    contentType("xl/workbook.xml", "spreadsheetml.sheet.main"),
    contentType("xl/styles.xml", "spreadsheetml.styles"),
    ...sheets.contentTypes,
  ];
  const workbookRelations: Relation[] = [
    ...tables.map((_, i): Relation => [`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`]),
    [`rId${tables.length + 1}`, "styles", "styles.xml"],
  ];
  return zip([
    ["[Content_Types].xml", contentTypesXml(contentTypes)],
    ["_rels/.rels", relationsXml([["rId1", "officeDocument", "xl/workbook.xml"]])],
    ["xl/workbook.xml", workbookXml(tables)],
    ["xl/_rels/workbook.xml.rels", relationsXml(workbookRelations)],
    ["xl/styles.xml", STYLES],
    ...sheets.files,
  ]);
}
