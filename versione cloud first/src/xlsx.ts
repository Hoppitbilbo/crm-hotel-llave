// Tabelle → CSV e → Excel (.xlsx) con grafici nativi, senza dipendenze: un .xlsx è uno zip di file XML.
// Gli importi arrivano in centesimi e si scrivono come numeri in soles, così Excel può sommarli.

import { crc32, deflateRawSync } from "node:zlib";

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

/** Colori dei grafici: stesso ordine validato della dashboard (blu, arancione, acqua, giallo). */
const SERIES_COLORS = ["257DE0", "F47230", "00B894", "F2A600"];

// ---------- CSV ----------

/** Testo che Excel eseguirebbe come formula (=, +, -, @): si neutralizza con un apostrofo (CSV injection). */
const defuse = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

function cellValue(v: unknown, type: ColType | undefined): string | number | null {
  if (v === null || v === undefined || v === "") return null;
  if (type === "money") return Math.round(Number(v)) / 100;
  if (type === "int" || type === "num") return Number(v);
  return String(v);
}

export function toCsv(t: Table): string {
  const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [t.columns.map((c) => q(c.label)).join(",")];
  for (const r of t.rows) {
    lines.push(t.columns.map((c) => {
      const v = cellValue(r[c.key], c.type);
      if (v === null) return "";
      return typeof v === "number" ? (c.type === "money" ? v.toFixed(2) : String(v)) : q(defuse(v));
    }).join(","));
  }
  // BOM: Excel apre l'UTF-8 (tildes, ñ) correttamente solo se c'è
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

// ---------- XLSX ----------

const xmlEsc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!))
    // caratteri di controllo non ammessi in XML
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

const colName = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
const sheetRef = (name: string) => `'${name.replace(/'/g, "''")}'`;
/** Nomi dei fogli: massimo 31 caratteri, senza []:*?/\ */
const sheetName = (s: string) => s.replace(/[[\]:*?/\\]/g, " ").slice(0, 31);

// stili: 0 normale · 1 intestazione · 2 soles · 3 intero · 4 numero (formato generale)
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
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

function sheetXml(t: Table, hasDrawing: boolean, plain: boolean): string {
  const cols = t.columns.map((c, i) => {
    const w = c.width ?? Math.min(40, Math.max(10, c.label.length + 2, ...t.rows.slice(0, 200).map((r) => String(r[c.key] ?? "").length + 2)));
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
  }).join("");
  const head = `<row r="1">${t.columns.map((c, i) => `<c r="${colName(i)}1" t="inlineStr" s="1"><is><t>${xmlEsc(c.label)}</t></is></c>`).join("")}</row>`;
  const body = t.rows.map((r, ri) => {
    const n = ri + 2;
    const cells = t.columns.map((c, i) => {
      const v = cellValue(r[c.key], c.type);
      if (v === null) return "";
      const ref = `${colName(i)}${n}`;
      if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}" s="${STYLE_OF[c.type ?? "num"]}"><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(String(v))}</t></is></c>`;
    }).join("");
    return `<row r="${n}">${cells}</row>`;
  }).join("");
  const last = `${colName(t.columns.length - 1)}${t.rows.length + 1}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:${last}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${cols}</cols>
<sheetData>${head}${body}</sheetData>
${t.rows.length && !plain ? `<autoFilter ref="A1:${last}"/>` : ""}
${hasDrawing ? `<drawing r:id="rId1"/>` : ""}
</worksheet>`;
}

function chartXml(t: Table, ch: Chart): string {
  const name = sheetRef(sheetName(t.name));
  const n = Math.min(ch.rows ?? t.rows.length, t.rows.length);
  const ci = t.columns.findIndex((c) => c.key === ch.cat);
  const range = (col: number) => `${name}!$${colName(col)}$2:$${colName(col)}$${n + 1}`;
  const sers = ch.series.map((key, k) => {
    const vi = t.columns.findIndex((c) => c.key === key);
    const color = SERIES_COLORS[k % SERIES_COLORS.length];
    const sp = ch.kind === "line"
      ? `<c:spPr><a:ln w="25400" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`
      : `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>`;
    return `<c:ser><c:idx val="${k}"/><c:order val="${k}"/><c:tx><c:strRef><c:f>${name}!$${colName(vi)}$1</c:f></c:strRef></c:tx>${sp}
<c:cat><c:strRef><c:f>${range(ci)}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${range(vi)}</c:f></c:numRef></c:val>${ch.kind === "line" ? `<c:smooth val="0"/>` : ""}</c:ser>`;
  }).join("");
  const horizontal = ch.kind === "bar";
  const plot = ch.kind === "line"
    ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/><c:axId val="1001"/><c:axId val="1002"/></c:lineChart>`
    : `<c:barChart><c:barDir val="${horizontal ? "bar" : "col"}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${sers}<c:gapWidth val="60"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart>`;
  const valFmt = t.columns.find((c) => c.key === ch.series[0])?.type === "money" ? "&quot;S/ &quot;#,##0" : "#,##0";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:roundedCorners val="0"/>
<c:chart>
<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="es-PE" sz="1200" b="1"/><a:t>${xmlEsc(ch.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
<c:autoTitleDeleted val="0"/>
<c:plotArea><c:layout/>${plot}
<c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="${horizontal ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "l" : "b"}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:solidFill><a:srgbClr val="C2C2C2"/></a:solidFill></a:ln></c:spPr><c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>
<c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "b" : "l"}"/><c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="E7E7E7"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="${valFmt}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="1001"/><c:crosses val="${horizontal ? "max" : "autoZero"}"/><c:crossBetween val="between"/></c:valAx>
</c:plotArea>
${ch.series.length > 1 ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>` : ""}
<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/>
</c:chart>
</c:chartSpace>`;
}

function drawingXml(charts: { rid: string; n: number }[], firstCol: number): string {
  const anchors = charts.map((ch, i) => `<xdr:twoCellAnchor>
<xdr:from><xdr:col>${firstCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${1 + i * 22}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
<xdr:to><xdr:col>${firstCol + 10}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${21 + i * 22}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Gráfico ${ch.n}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${ch.rid}"/></a:graphicData></a:graphic>
</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`;
}

const rels = (items: [string, string, string][]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;

/** plain: solo dati, per programmi che leggono il file (Power BI mostrerebbe i filtri come tabelle in più). */
export function toXlsx(tables: Table[], { plain = false } = {}): Buffer {
  const files: [string, string][] = [];
  const overrides: string[] = [];
  let chartN = 0, drawingN = 0;
  const names = tables.map((t) => sheetName(t.name));

  tables.forEach((t, i) => {
    const charts = t.rows.length && !plain ? t.charts ?? [] : [];
    const sheet = `xl/worksheets/sheet${i + 1}.xml`;
    files.push([sheet, sheetXml(t, charts.length > 0, plain)]);
    overrides.push(`<Override PartName="/${sheet}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    if (!charts.length) return;
    drawingN++;
    const refs = charts.map((ch, k) => {
      chartN++;
      files.push([`xl/charts/chart${chartN}.xml`, chartXml(t, ch)]);
      overrides.push(`<Override PartName="/xl/charts/chart${chartN}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      return { rid: `rId${k + 1}`, n: chartN };
    });
    files.push([`xl/drawings/drawing${drawingN}.xml`, drawingXml(refs, t.columns.length + 1)]);
    files.push([`xl/drawings/_rels/drawing${drawingN}.xml.rels`, rels(refs.map((r) => [r.rid, "chart", `../charts/chart${r.n}.xml`]))]);
    files.push([`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, rels([["rId1", "drawing", `../drawings/drawing${drawingN}.xml`]])]);
    overrides.push(`<Override PartName="/xl/drawings/drawing${drawingN}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
  });

  // i filtri delle intestazioni: Excel li vuole anche come nomi definiti
  const filters = tables.map((t, i) => t.rows.length && !plain
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xmlEsc(sheetRef(names[i]))}!$A$1:$${colName(t.columns.length - 1)}$${t.rows.length + 1}</definedName>` : "").join("");
  files.unshift(
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${overrides.join("\n")}
</Types>`],
    ["_rels/.rels", rels([["rId1", "officeDocument", "xl/workbook.xml"]])],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${names.map((n, i) => `<sheet name="${xmlEsc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
${filters ? `<definedNames>${filters}</definedNames>` : ""}
</workbook>`],
    ["xl/_rels/workbook.xml.rels", rels([
      ...names.map((_, i): [string, string, string] => [`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`]),
      [`rId${names.length + 1}`, "styles", "styles.xml"],
    ])],
    ["xl/styles.xml", STYLES],
  );
  return zip(files);
}

// ---------- ZIP (deflate) ----------

function zip(files: [string, string][]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  // data/ora DOS fissa (1980-01-01): il contenuto non dipende dall'orologio
  const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1;
  for (const [name, text] of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.from(text, "utf8");
    const data = deflateRawSync(raw);
    const crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(DOS_TIME, 10); h.writeUInt16LE(DOS_DATE, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(DOS_TIME, 12); c.writeUInt16LE(DOS_DATE, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
