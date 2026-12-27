// Grafici nativi di Excel.

import type { Chart, Table } from "./table.ts";
import { XML_HEADER, columnName, escapeXml, sheetName, sheetRef } from "./xml.ts";

export type ChartRef = { relId: string; number: number };

/** Righe occupate da ogni grafico, spazio compreso. */
const CHART_ROWS = 22;

/** Colori dei grafici: stesso ordine validato della dashboard (blu, arancione, acqua, giallo). */
const SERIES_COLORS = ["257DE0", "F47230", "00B894", "F2A600"];

const solidFill = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;

function seriesStyle(kind: Chart["kind"], color: string): string {
  if (kind === "line") {
    return `<c:spPr><a:ln w="25400" cap="rnd">${solidFill(color)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`;
  }
  return `<c:spPr>${solidFill(color)}</c:spPr><c:invertIfNegative val="0"/>`;
}

function plotXml(kind: Chart["kind"], series: string): string {
  const axes = `<c:axId val="1001"/><c:axId val="1002"/>`;
  if (kind === "line") {
    return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${axes}</c:lineChart>`;
  }
  const direction = kind === "bar" ? "bar" : "col";
  return `<c:barChart><c:barDir val="${direction}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="60"/>${axes}</c:barChart>`;
}

/** Un grafico nativo che legge i dati dalle celle della tabella. */
export function chartXml(table: Table, chart: Chart): string {
  const sheet = sheetRef(sheetName(table.name));
  const lastRow = Math.min(chart.rows ?? table.rows.length, table.rows.length) + 1;
  const column = (key: string) => columnName(table.columns.findIndex((c) => c.key === key));
  const values = (key: string) => `${sheet}!$${column(key)}$2:$${column(key)}$${lastRow}`;
  const series = chart.series.map((key, i) => {
    const style = seriesStyle(chart.kind, SERIES_COLORS[i % SERIES_COLORS.length]);
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>${sheet}!$${column(key)}$1</c:f></c:strRef></c:tx>${style}
<c:cat><c:strRef><c:f>${values(chart.cat)}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${values(key)}</c:f></c:numRef></c:val>${chart.kind === "line" ? `<c:smooth val="0"/>` : ""}</c:ser>`;
  }).join("");
  const plot = plotXml(chart.kind, series);
  const horizontal = chart.kind === "bar";
  const isMoney = table.columns.find((c) => c.key === chart.series[0])?.type === "money";
  const valueFormat = isMoney ? "&quot;S/ &quot;#,##0" : "#,##0";
  return `${XML_HEADER}
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:roundedCorners val="0"/>
<c:chart>
<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="es-PE" sz="1200" b="1"/><a:t>${escapeXml(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
<c:autoTitleDeleted val="0"/>
<c:plotArea><c:layout/>${plot}
<c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="${horizontal ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "l" : "b"}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:solidFill><a:srgbClr val="C2C2C2"/></a:solidFill></a:ln></c:spPr><c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>
<c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "b" : "l"}"/><c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="E7E7E7"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="${valueFormat}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="1001"/><c:crosses val="${horizontal ? "max" : "autoZero"}"/><c:crossBetween val="between"/></c:valAx>
</c:plotArea>
${chart.series.length > 1 ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>` : ""}
<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/>
</c:chart>
</c:chartSpace>`;
}

/** Colloca i grafici uno sotto l'altro, a destra della tabella. */
export function drawingXml(charts: ChartRef[], firstCol: number): string {
  const anchors = charts.map((chart, i) => `<xdr:twoCellAnchor>
<xdr:from><xdr:col>${firstCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${1 + i * CHART_ROWS}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
<xdr:to><xdr:col>${firstCol + 10}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${21 + i * CHART_ROWS}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Gráfico ${chart.number}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${chart.relId}"/></a:graphicData></a:graphic>
</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`).join("");
  return `${XML_HEADER}
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`;
}
