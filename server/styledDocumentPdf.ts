import { PDFName, PDFHexString, PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { documentGraphicColors, isometricGraphic, pieGraphic } from './documentGraphics.js';
import { chartScale, documentPalette, StyledDocumentError, type StyledDocument, type StyledDocumentBlock } from './styledDocuments.js';
import { PDF_FONT_UNAVAILABLE_MESSAGE, embedDocumentUnicodeFonts, NOTDEF_MARKER_CODE_POINT, type EmbeddedPdfFontEntry } from './styledDocumentPdfFont.js';

const pageWidth = 595.28;
const pageHeight = 841.89;
const margin = 54;
const bottom = 66;
const contentWidth = pageWidth - 2 * margin;
const color = (hex: string) => rgb(...([0, 2, 4].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255) as [number, number, number]));
const ink = color(documentPalette.ink);
const muted = color(documentPalette.muted);
const accent = color(documentPalette.accent);
const negative = color(documentPalette.negative);
const paper = color(documentPalette.paper);
const surface = color(documentPalette.surface);
const alternate = color(documentPalette.alternate);
const rule = color(documentPalette.line);

function ignorableFormatCodepoint(ch: string): boolean {
  const cp = ch.codePointAt(0);
  return cp !== undefined && ((cp >= 0x200b && cp <= 0x200f)
    || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef));
}
const NOTDEF_MARKER = '\uFFFD';
// Out-of-scope shaped scripts are drawn unshaped (wrong joining or order) by the bundled fonts, so
// they are shown as the visible .notdef marker instead: Hebrew, Arabic (plus Syriac, Thaana, Arabic
// Supplement/Extended and presentation forms), Indic blocks (Devanagari..Sinhala), Thai, and Lao.
const OUT_OF_SCOPE_SHAPED_SCRIPT = /[\u0590-\u08FF\u0900-\u0EFF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;

type FontRun = { font: PDFFont; text: string };
type NotdefCounter = { count: number };

/** Split a line into per-font runs using the primary font first, then bundled fallback fonts.
 *  A code point that no bundled font can draw (private-use, unassigned, or an out-of-scope shaped
 *  script such as Arabic, Hebrew, Indic, or Thai) is drawn as the visible .notdef box: U+FFFD in the
 *  primary font, whose layout maps U+FFFD to glyph 0. Content is never skipped silently and '?' is
 *  never substituted. Missing or damaged bundled fonts fail earlier with a controlled error. */
function splitRuns(value: string, primary: EmbeddedPdfFontEntry, fallbacks: EmbeddedPdfFontEntry[], notdef?: NotdefCounter): FontRun[] {
  const runs: FontRun[] = [];
  const push = (font: PDFFont, ch: string) => {
    const last = runs.at(-1);
    if (last && last.font === font) last.text += ch;
    else runs.push({ font, text: ch });
  };
  const pickFont = (cp: number): PDFFont | undefined => {
    if (cp === NOTDEF_MARKER_CODE_POINT) return primary.font;
    if (primary.covered.has(cp)) return primary.font;
    for (const fb of fallbacks) {
      if (fb.covered.has(cp)) return fb.font;
    }
    return undefined;
  };
  const markNotdef = () => {
    push(primary.font, NOTDEF_MARKER);
    if (notdef) notdef.count++;
  };
  for (const ch of Array.from(value)) {
    const cp = ch.codePointAt(0)!;
    if (ignorableFormatCodepoint(ch)) continue;
    if (OUT_OF_SCOPE_SHAPED_SCRIPT.test(ch)) {
      markNotdef();
      continue;
    }
    const direct = pickFont(cp);
    if (direct) {
      push(direct, ch);
      if (cp === NOTDEF_MARKER_CODE_POINT && notdef) notdef.count++;
      continue;
    }
    const nfkd = ch.normalize('NFKD');
    const parts = nfkd !== ch ? Array.from(nfkd).filter(sub => !ignorableFormatCodepoint(sub)) : [];
    const partFonts = parts.map(sub => pickFont(sub.codePointAt(0)!));
    if (parts.length > 0 && partFonts.every(font => font !== undefined)) {
      parts.forEach((sub, index) => push(partFonts[index]!, sub));
      continue;
    }
    markNotdef();
  }
  return runs;
}

function measureRunsWidth(value: string, primary: EmbeddedPdfFontEntry, fallbacks: EmbeddedPdfFontEntry[], size: number): number {
  let width = 0;
  for (const run of splitRuns(value, primary, fallbacks)) {
    width += run.font.widthOfTextAtSize(run.text, size);
  }
  return width;
}

function drawRuns(
  page: ReturnType<PDFDocument['addPage']>,
  value: string,
  options: { x: number; y: number; size: number; primary: EmbeddedPdfFontEntry; fallbacks: EmbeddedPdfFontEntry[]; color: ReturnType<typeof rgb>; notdef?: NotdefCounter },
) {
  let cursorX = options.x;
  for (const run of splitRuns(value, options.primary, options.fallbacks, options.notdef)) {
    page.drawText(run.text, { x: cursorX, y: options.y, size: options.size, font: run.font, color: options.color });
    cursorX += run.font.widthOfTextAtSize(run.text, options.size);
  }
}

function wrap(text: string, primary: EmbeddedPdfFontEntry, fallbacks: EmbeddedPdfFontEntry[], size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let current = '';
    for (const word of paragraph.trim().split(/\s+/u)) {
      const next = current ? `${current} ${word}` : word;
      if (measureRunsWidth(next, primary, fallbacks, size) <= width) {
        current = next;
        continue;
      }
      if (current) lines.push(current);
      current = '';
      for (const character of Array.from(word)) {
        if (current && measureRunsWidth(current + character, primary, fallbacks, size) > width) {
          lines.push(current);
          current = '';
        }
        current += character;
      }
    }
    lines.push(current);
  }
  return lines;
}

export async function renderDocumentPdf(document: StyledDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const normalEncoding = await pdf.embedFont(StandardFonts.Helvetica);
  const covered = new Set(normalEncoding.getCharacterSet());
  const contentIdentity = JSON.stringify(document).normalize('NFC');
  const requiresUnicode = Array.from(contentIdentity).some(character => !covered.has(character.codePointAt(0)!));
  const embedded = requiresUnicode
    ? await embedDocumentUnicodeFonts(pdf, contentIdentity)
    : {
        normal: { font: normalEncoding, covered },
        bold: (() => { return undefined as unknown as EmbeddedPdfFontEntry; })(),
        fallbacks: [] as EmbeddedPdfFontEntry[],
      };
  if (!requiresUnicode) {
    const boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);
    embedded.bold = { font: boldFont, covered: new Set(boldFont.getCharacterSet()) };
  }
  const { normal, bold, fallbacks } = embedded;
  const notdef: NotdefCounter = { count: 0 };
  pdf.setTitle(document.title);
  pdf.setCreator('zeroOS');
  // Only visible chart data and its uniquely matching header. No prompt or conversation metadata.
  const series=document.blocks.filter(b=>b.kind==='chart');
  if(series.length===1){
    const chart=series[0];
    const tables=document.blocks.filter(b=>b.kind==='table').filter(t=>t.headers.length===2&&t.rows.length===chart.values.length&&
      t.rows.every(([label,n],i)=>label===chart.values[i].label&&n===String(chart.values[i].value)));
    const data=JSON.stringify({chart,headers:tables.length===1?tables[0].headers:undefined});
    if(data.length<=16000)pdf.catalog.set(PDFName.of('ZeroOSChartV1'),PDFHexString.fromText(data));
  }
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  const newPage = () => {
    if (pdf.getPageCount() >= 24) throw new StyledDocumentError('The document exceeds its PDF page limit.');
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - margin;
  };
  const need = (height: number) => { if (y - height < bottom) newPage(); };
  const measure = (value: string, font: EmbeddedPdfFontEntry, size: number, width: number) => {
    return wrap(value.normalize('NFC'), font, fallbacks, size, width);
  };
  const text = (value: string, font = normal, size = 11, tone = ink, options: { indent?: number; width?: number; leading?: number; after?: number } = {}) => {
    const leading = options.leading ?? size * 1.46;
    for (const line of measure(value, font, size, options.width ?? contentWidth)) {
      need(leading);
      if (line) drawRuns(page, line, { notdef, x: margin + (options.indent ?? 0), y: y - size, size, primary: font, fallbacks, color: tone });
      y -= leading;
    }
    y -= options.after ?? 0;
  };
  const headingHeight = (value: string) => measure(value, bold, 15, contentWidth).length * (15 * 1.46) + 7;
  const heading = (value: string, keep = 0) => {
    need(headingHeight(value) + keep);
    text(value, bold, 15, accent, { after: 7 });
  };
  const measureTableRow = (row: string[], font: EmbeddedPdfFontEntry, width: number) => {
    const cells = row.map(cell => measure(cell, font, 10, width - 14));
    return { font, cells, height: Math.max(...cells.map(cell => cell.length)) * 14 + 13 };
  };
  const measureStep = (step: { label: string; detail?: string }) => {
    const title = measure(step.label, bold, 12, contentWidth - 63);
    const detail = step.detail ? measure(step.detail, normal, 10, contentWidth - 63) : [];
    return { title, detail, height: 21 + title.length * 16 + detail.length * 14 };
  };
  const barHeight = (label: string) => measure(label, bold, 10, contentWidth - 120).length * 14 + 22;
  const graphicHeight = (height: number, firstLabel: string) =>
    height + measure(firstLabel, normal, 10, contentWidth - 17).length * (10 * 1.46) + 2;
  const keepWithStart = (block: StyledDocumentBlock) => {
    switch (block.kind) {
      case 'table': {
        const width = contentWidth / block.headers.length;
        return measureTableRow(block.headers, bold, width).height + measureTableRow(block.rows[0], normal, width).height;
      }
      case 'chart':
        return headingHeight(block.title) + (block.style === 'pie'
          ? graphicHeight(154, `${block.values[0].label} · ${block.values[0].value}`)
          : Math.max(44, barHeight(block.values[0].label)));
      case 'diagram':
        return headingHeight(block.title) + measureStep(block.steps[0]).height + 13;
      case 'illustration':
        return headingHeight(block.title) + graphicHeight(151, block.labels[0]);
      default:
        return 60;
    }
  };
  const graphicLegend = (labels: string[]) => {
    labels.forEach((label, index) => {
      need(graphicHeight(0, label));
      page.drawRectangle({ x: margin, y: y - 10, width: 8, height: 8, color: color(documentGraphicColors[index % documentGraphicColors.length]) });
      text(label, normal, 10, ink, { indent: 17, width: contentWidth - 17, after: 2 });
    });
    y -= 8;
  };

  page.drawRectangle({ x: margin, y: y - 4, width: 37, height: 4, color: accent });
  y -= 20;
  text(document.title, bold, 31, ink, { leading: 35, after: 4 });
  if (document.subtitle) text(document.subtitle, normal, 13, muted, { after: 7 });
  y -= 15;

  for (const [index, block] of document.blocks.entries()) {
    switch (block.kind) {
      case 'heading': {
        let keep = 0;
        for (const next of document.blocks.slice(index + 1)) {
          if (next.kind !== 'heading') {
            keep += keepWithStart(next);
            break;
          }
          keep += headingHeight(next.text);
        }
        heading(block.text, keep);
        break;
      }
      case 'paragraph':
        text(block.text, normal, 11, ink, { after: 11 });
        break;
      case 'list': {
        block.items.forEach((item, index) => {
          const bullet = block.ordered ? `${index + 1}.` : '•';
          need(16);
          page.drawText(bullet, { x: margin + 2, y: y - 11, size: 11, font: bold.font, color: accent });
          text(item, normal, 11, ink, { indent: 25, width: contentWidth - 25, after: 3 });
        });
        y -= 8;
        break;
      }
      case 'table': {
        const width = contentWidth / block.headers.length;
        const tableRows = [block.headers, ...block.rows].map((row, index) => measureTableRow(row, index === 0 ? bold : normal, width));
        const renderRow = (row: typeof tableRows[number], background: ReturnType<typeof rgb>, foreground: ReturnType<typeof rgb>) => {
          page.drawRectangle({ x: margin, y: y - row.height, width: contentWidth, height: row.height, color: background });
          row.cells.forEach((lines, column) => lines.forEach((line, index) => {
            if (line) drawRuns(page, line, { notdef, x: margin + width * column + 7, y: y - 16 - index * 14, size: 10, primary: row.font, fallbacks, color: foreground });
          }));
          y -= row.height;
        };
        const header = tableRows[0];
        need(header.height + tableRows[1].height);
        renderRow(header, accent, paper);
        tableRows.slice(1).forEach((row, index) => {
          if (y - row.height < bottom) {
            newPage();
            renderRow(header, accent, paper);
          }
          renderRow(row, index % 2 === 0 ? surface : alternate, ink);
        });
        y -= 16;
        break;
      }
      case 'chart': {
        if (block.style === 'pie') {
          const labels = block.values.map(point => `${point.label} · ${point.value}`);
          heading(block.title, graphicHeight(154, labels[0]));
          const graphic = await pdf.embedPng(pieGraphic(block.values));
          page.drawImage(graphic, { x: margin, y: y - 152, width: 152, height: 152 });
          y -= 154;
          graphicLegend(labels);
          break;
        }
        const scale = chartScale(block.values);
        heading(block.title, Math.max(44, barHeight(block.values[0].label)));
        for (const { label, value } of block.values) {
          need(barHeight(label));
          const numeric = String(value);
          page.drawText(numeric, { x: pageWidth - margin - normal.font.widthOfTextAtSize(numeric, 10), y: y - 10, size: 10, font: normal.font, color: muted });
          text(label, bold, 10, ink, { width: contentWidth - 120, leading: 14 });
          const railTop = y - 2;
          page.drawRectangle({ x: margin, y: railTop - 8, width: contentWidth, height: 8, color: alternate });
          const position = Math.min(1, Math.max(0, scale.position(value)));
          const start = Math.min(scale.zero, position);
          const bar = Math.abs(position - scale.zero) * contentWidth;
          if (bar > 0) page.drawRectangle({ x: margin + contentWidth * start, y: railTop - 8, width: bar, height: 8, color: value < 0 ? negative : accent });
          if (scale.zero > 0 && scale.zero < 1) page.drawLine({ start: { x: margin + contentWidth * scale.zero, y: railTop + 1 }, end: { x: margin + contentWidth * scale.zero, y: railTop - 10 }, thickness: 0.75, color: muted });
          y -= 22;
        }
        y -= 11;
        break;
      }
      case 'diagram': {
        heading(block.title, measureStep(block.steps[0]).height + 13);
        block.steps.forEach((step, index) => {
          const { title, detail, height } = measureStep(step);
          need(height + 13);
          page.drawRectangle({ x: margin, y: y - height, width: contentWidth, height, color: surface, borderColor: rule, borderWidth: 0.6 });
          const cy = y - 20;
          page.drawCircle({ x: margin + 22, y: cy, size: 10, color: accent });
          const number = String(index + 1);
          page.drawText(number, { x: margin + 22 - bold.font.widthOfTextAtSize(number, 9) / 2, y: cy - 3, size: 9, font: bold.font, color: paper });
          let baseline = y - 19;
          for (const line of title) {
            drawRuns(page, line, { notdef, x: margin + 43, y: baseline, size: 12, primary: bold, fallbacks, color: ink });
            baseline -= 16;
          }
          for (const line of detail) {
            drawRuns(page, line, { notdef, x: margin + 43, y: baseline, size: 10, primary: normal, fallbacks, color: muted });
            baseline -= 14;
          }
          y -= height;
          if (index < block.steps.length - 1) {
            page.drawLine({ start: { x: margin + 22, y }, end: { x: margin + 22, y: y - 10 }, thickness: 1.25, color: accent });
          }
          y -= 12;
        });
        y -= 5;
        break;
      }
      case 'illustration': {
        heading(block.title, graphicHeight(151, block.labels[0]));
        const graphic = await pdf.embedPng(isometricGraphic(block.labels.length));
        page.drawImage(graphic, { x: margin, y: y - 150, width: 308, height: 150 });
        y -= 151;
        graphicLegend(block.labels);
        break;
      }
    }
  }
  const pages = pdf.getPages();
  pages.forEach((item, index) => {
    item.drawLine({ start: { x: margin, y: 47 }, end: { x: pageWidth - margin, y: 47 }, color: rule, thickness: 0.65 });
    const label = `${index + 1} / ${pages.length}`;
    item.drawText(label, { x: pageWidth - margin - normal.font.widthOfTextAtSize(label, 9), y: 32, size: 9, font: normal.font, color: muted });
  });
  if (notdef.count > 0) {
    console.warn(`[PDF_GLYPH_NOTDEF] ${notdef.count} character(s) in a PDF export are not covered by any bundled document font ` +
      'and were drawn as the visible .notdef box (read back as U+FFFD). Note: private-use, unassigned, or out-of-scope shaped-script characters cannot be shown as written.');
  }
  // Font subsetting is deferred until serialization. Never surface the raw exception.
  try {
    return await pdf.save();
  } catch {
    console.error('[PDF_SAVE_FAILED] PDF export could not finish. Retry export and check the bundled document fonts.');
    throw new StyledDocumentError(PDF_FONT_UNAVAILABLE_MESSAGE);
  }
}
