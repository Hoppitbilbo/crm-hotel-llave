// Foglio di Excel e stili delle celle.

import { type ColType, type Column, type Table, cellValue } from "./table.ts";
import { XML_HEADER, columnName, escapeXml } from "./xml.ts";

/** Righe guardate per scegliere la larghezza di una colonna. */
const WIDTH_SAMPLE_ROWS = 200;

// stili: 0 normale · 1 intestazione · 2 soles · 3 intero · 4 numero (formato generale)
export const STYLES = `${XML_HEADER}
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;S/ &quot;#,##0.00"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F0FB"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
const STYLE_OF: Record<ColType, number> = { text: 0, money: 2, int: 3, num: 4 };

function columnWidth({ key, label, width }: Column, rows: Table["rows"]): number {
  if (width) return width;
  const longest = Math.max(label.length, ...rows.slice(0, WIDTH_SAMPLE_ROWS).map((row) => String(row[key] ?? "").length));
  return Math.min(40, Math.max(10, longest + 2));
}

const headerCell = (column: Column, index: number) =>
  `<c r="${columnName(index)}1" t="inlineStr" s="1"><is><t>${escapeXml(column.label)}</t></is></c>`;

function dataCell(value: string | number | null, type: ColType | undefined, ref: string): string {
  if (value === null) return "";
  if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}" s="${STYLE_OF[type ?? "num"]}"><v>${value}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
}

export function sheetXml({ columns, rows }: Table, hasDrawing: boolean): string {
  const cols = columns.map((column, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${columnWidth(column, rows)}" customWidth="1"/>`).join("");
  const head = `<row r="1">${columns.map(headerCell).join("")}</row>`;
  const body = rows.map((row, i) => {
    const rowNumber = i + 2;
    const cells = columns.map(({ key, type }, col) => dataCell(cellValue(row[key], type), type, `${columnName(col)}${rowNumber}`));
    return `<row r="${rowNumber}">${cells.join("")}</row>`;
  }).join("");
  const lastCell = `${columnName(columns.length - 1)}${rows.length + 1}`;
  return `${XML_HEADER}
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${cols}</cols>
<sheetData>${head}${body}</sheetData>
${rows.length ? `<autoFilter ref="A1:${lastCell}"/>` : ""}
${hasDrawing ? `<drawing r:id="rId1"/>` : ""}
</worksheet>`;
}
