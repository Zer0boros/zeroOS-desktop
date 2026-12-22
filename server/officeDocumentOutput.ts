import ExcelJS, { type Color, type DataBarRuleType } from 'exceljs';
import PptxGenJS from 'pptxgenjs';
import { GENERATED_DOCUMENT_BYTES } from '../shared/contracts/generatedDocument.js';
import { documentGraphicColors, isometricGraphic, pieGraphic } from './documentGraphics.js';
import { documentPalette as palette, parseStyledDocument, StyledDocumentError, type StyledDocument } from './styledDocuments.js';

const argb = (color: string) => ({ argb: `FF${color}` });
const font = 'Arial';
const badOutput = () => new StyledDocumentError('The rendered document exceeds its size limit.');
const png = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;

async function renderSpreadsheet(document: StyledDocument): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'zeroOS';
  const sheet = workbook.addWorksheet('Document', {
    properties: { defaultRowHeight: 19, tabColor: argb(palette.accent) },
    pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  sheet.columns = [48, 30, 24, 24, 24, 24].map(width => ({ width }));
  const fill = (color: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: argb(color) });
  const band = (text: string, kind: 'title' | 'subtitle' | 'heading' | 'body') => {
    const row = sheet.addRow([text]);
    sheet.mergeCells(row.number, 1, row.number, 6);
    const cell = row.getCell(1);
    cell.font = { name: font, size: kind === 'title' ? 24 : kind === 'heading' ? 14 : 11,
      color: argb(kind === 'title' ? palette.paper : kind === 'subtitle' ? palette.muted : palette.ink),
      bold: kind === 'title' || kind === 'heading' };
    cell.alignment = { vertical: 'middle', wrapText: true, indent: kind === 'body' ? 0 : 1 };
    if (kind === 'title' || kind === 'heading') cell.fill = fill(kind === 'title' ? palette.ink : palette.surface);
    const lines = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(Array.from(line).length / 124)), 0);
    row.height = (kind === 'title' ? 34 : kind === 'heading' ? 25 : 17) * lines + 3;
  };
  const dataRow = (values: (string | number)[], header: boolean, alternate = false) => {
    // All document strings stay string cells, including text beginning with '='.
    const row = sheet.addRow(values);
    const lines = values.reduce<number>((max, value, index) => Math.max(max, Math.ceil(Array.from(String(value)).length / (index === 0 ? 39 : 19))), 1);
    row.height = 16 * lines + 6;
    row.eachCell({ includeEmpty: true }, cell => {
      cell.font = { name: font, size: 11, bold: header, color: argb(header ? palette.paper : palette.ink) };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.fill = fill(header ? palette.accent : alternate ? palette.surface : palette.paper);
      cell.border = { bottom: { style: 'hair', color: argb(palette.line) } };
    });
    return row.number;
  };
  const image = (bytes: Buffer, width: number, height: number) => {
    const row = sheet.addRow([]);
    row.height = height * 0.75 + 10;
    const imageId = workbook.addImage({ base64: png(bytes), extension: 'png' });
    sheet.addImage(imageId, { tl: { col: 0, row: row.number - 1 }, ext: { width, height }, editAs: 'oneCell' });
  };
  let chartPriority = 0;
  band(document.title, 'title');
  if (document.subtitle) band(document.subtitle, 'subtitle');
  for (const block of document.blocks) {
    sheet.addRow([]);
    switch (block.kind) {
      case 'heading': band(block.text, 'heading'); break;
      case 'paragraph': band(block.text, 'body'); break;
      case 'list': block.items.forEach((item, index) => band(`${block.ordered ? `${index + 1}.` : '•'} ${item}`, 'body')); break;
      case 'table':
        dataRow(block.headers, true);
        block.rows.forEach((row, index) => dataRow(row, false, index % 2 === 1));
        break;
      case 'chart': {
        band(block.title, 'heading');
        const first = dataRow(['Category', 'Value'], true) + 1;
        block.values.forEach((point, index) => dataRow([point.label, point.value], false, index % 2 === 1));
        if (block.style === 'pie') {
          image(pieGraphic(block.values), 190, 190);
          break;
        }
        const values = block.values.map(point => point.value);
        const bars: DataBarRuleType & { color: Partial<Color> } = { type: 'dataBar', priority: ++chartPriority, gradient: true, showValue: true,
          cfvo: [{ type: 'num', value: Math.min(0, ...values) }, { type: 'num', value: Math.max(0, ...values) || 1 }],
          color: argb(palette.accent) };
        sheet.addConditionalFormatting({ ref: `B${first}:B${first + values.length - 1}`, rules: [bars] });
        break;
      }
      case 'calculation': {
        band(block.title, 'heading');
        const start = dataRow(['Input', 'Value'], true) + 1;
        block.values.forEach((value, index) => dataRow([index + 1, value], false, index % 2 === 1));
        const end = start + block.values.length - 1;
        const sum = block.values.reduce((total, value) => total + value, 0);
        const result = { SUM: sum, AVERAGE: sum / block.values.length, MIN: Math.min(...block.values), MAX: Math.max(...block.values) }[block.operation];
        const row = dataRow([block.operation, result], false, true);
        sheet.getCell(`B${row}`).value = { formula: `${block.operation}(B${start}:B${end})`, result };
        break;
      }
      case 'diagram':
        band(block.title, 'heading');
        dataRow(['Step', 'Detail'], true);
        block.steps.forEach((step, index) => dataRow([`${index + 1}. ${step.label}`, step.detail ?? ''], false, index % 2 === 1));
        break;
      case 'illustration':
        band(block.title, 'heading');
        image(isometricGraphic(block.labels.length), 380, 185);
        block.labels.forEach((label, index) => dataRow([`${index + 1}. ${label}`], false, index % 2 === 1));
        break;
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Split visually dense text before laying it on a slide, retaining every word. */
function textPages(text: string): string[] {
  const lines = text.split('\n').flatMap(line => {
    const chars = Array.from(line);
    if (!chars.length) return [''];
    const wrapped: string[] = [];
    for (let offset = 0; offset < chars.length;) {
      let end = Math.min(chars.length, offset + 78);
      if (end < chars.length) {
        const gap = chars.lastIndexOf(' ', end);
        if (gap > offset) end = gap + 1;
      }
      wrapped.push(chars.slice(offset, end).join(''));
      offset = end;
    }
    return wrapped;
  });
  const pages: string[] = [];
  for (let i = 0; i < lines.length; i += 10) pages.push(lines.slice(i, i + 10).join('\n'));
  return pages;
}

async function renderSlides(document: StyledDocument): Promise<Buffer> {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = document.title;
  deck.author = 'zeroOS';
  deck.theme = { headFontFace: font, bodyFontFace: font };
  const cover = deck.addSlide();
  cover.background = { color: palette.ink };
  cover.addText(document.title, { x: 0.78, y: 2, w: 11.75, h: 2.3, bold: true, fontFace: font, fontSize: 40,
    color: palette.paper, margin: 0, valign: 'middle', fit: 'shrink' });
  if (document.subtitle) cover.addText(document.subtitle, { x: 0.8, y: 4.45, w: 11.7, h: 1.65, fontFace: font,
    fontSize: 22, color: palette.line, margin: 0, valign: 'top', fit: 'shrink' });

  let section = document.title;
  function slide(title: string) {
    const page = deck.addSlide();
    page.background = { color: palette.paper };
    page.addShape(deck.ShapeType.rect, { x: 0.73, y: 0.63, w: 0.07, h: 0.82,
      fill: { color: palette.accent }, line: { color: palette.accent } });
    page.addText(title, { x: 1, y: 0.58, w: 11.7, h: 0.95, fontSize: 26, bold: true,
      fontFace: font, color: palette.ink, margin: 0, fit: 'shrink' });
    return page;
  }
  const body = (page: ReturnType<typeof slide>, text: string) => page.addText(text, { x: 1, y: 1.8, w: 11.4, h: 5.12,
    fontSize: 20, fontFace: font, color: palette.ink, margin: 0, valign: 'top', lineSpacingMultiple: 1.15 });

  for (const [index, block] of document.blocks.entries()) {
    switch (block.kind) {
      case 'heading':
        section = block.text;
        if (!document.blocks[index + 1] || document.blocks[index + 1].kind === 'heading') slide(section);
        break;
      case 'paragraph': textPages(block.text).forEach(text => body(slide(section), text)); break;
      case 'list': {
        const lines = block.items.map((item, index) => `${block.ordered ? `${index + 1}.` : '•'} ${item}`);
        textPages(lines.join('\n')).forEach(text => body(slide(section), text));
        break;
      }
      case 'table': {
        const fontSize = block.headers.length > 4 ? 10 : 12;
        const columnWidth = 11.45 / block.headers.length;
        const approximateCapacity = Math.floor(columnWidth * 72 / fontSize * 1.35);
        const rowHeight = (row: string[]) => {
          const lines = Math.max(1, ...row.map(cell => Math.ceil(Array.from(cell).length / approximateCapacity)));
          return Math.max(0.42, (lines * fontSize * 1.2 + 8) / 72);
        };
        const headerHeight = rowHeight(block.headers);
        const rowHeights = block.rows.map(rowHeight);
        const headings = block.headers.map(text => ({ text, options: { bold: true, color: palette.paper, fill: { color: palette.accent } } }));
        for (let start = 0; start < block.rows.length;) {
          let end = start + 1;
          let height = headerHeight + rowHeights[start];
          while (end < block.rows.length && height + rowHeights[end] <= 5.25) height += rowHeights[end++];
          const rows = block.rows.slice(start, end).map((record, i) => record.map(text => ({ text,
            options: { fill: { color: i % 2 === 0 ? palette.surface : palette.paper } } })));
          slide(section).addTable([headings, ...rows], { x: 0.95, y: 1.67, w: 11.45, colW: block.headers.map(() => columnWidth),
            rowH: [headerHeight, ...rowHeights.slice(start, end)], fontFace: font, fontSize, margin: 4,
            border: { color: palette.line, pt: 0.65 }, color: palette.ink, valign: 'middle', autoPage: false });
          start = end;
        }
        break;
      }
      case 'chart': {
        const pie = block.style === 'pie';
        // A horizontal PowerPoint category axis displays its first category at the bottom.
        const points = pie ? block.values : [...block.values].reverse();
        slide(block.title).addChart(pie ? deck.ChartType.pie : deck.ChartType.bar,
          [{ name: block.title, labels: points.map(point => point.label), values: points.map(point => point.value) }],
          { x: 1.12, y: 1.65, w: 11.1, h: 5.25, showTitle: false, showValue: true, dataLabelColor: palette.ink,
            ...(pie ? { showLegend: true, chartColors: documentGraphicColors, dataLabelPosition: 'bestFit' as const }
              : { barDir: 'bar' as const, chartColors: [palette.accent], invertedColors: [palette.negative],
                catAxisLabelPos: 'low' as const, catAxisLabelFontFace: font, catAxisLabelFontSize: 11, valAxisLabelFontSize: 10,
                valGridLine: { color: palette.line, size: 0.5 }, dataLabelPosition: 'outEnd' as const }) });
        break;
      }
      case 'diagram': {
        const page = slide(block.title);
        const height = Math.min(0.9, 5.35 / block.steps.length - 0.13);
        block.steps.forEach((step, i) => {
          const y = 1.67 + i * (height + 0.13);
          if (i > 0) page.addShape(deck.ShapeType.line, { x: 1.35, y: y - 0.13, w: 0, h: 0.13,
            line: { color: palette.accent, width: 1.4 } });
          page.addShape(deck.ShapeType.roundRect, { x: 1.02, y, w: 11.14, h: height,
            fill: { color: palette.surface }, line: { color: palette.line, width: 0.8 } });
          page.addText(`${i + 1}. ${step.label}${step.detail ? ` · ${step.detail}` : ''}`, { x: 1.27, y,
            w: 10.64, h: height, fontFace: font, fontSize: 14, color: palette.ink, margin: 0, fit: 'shrink' });
        });
        break;
      }
      case 'illustration': {
        const page = slide(block.title);
        page.addImage({ data: png(isometricGraphic(block.labels.length)), x: 1, y: 2, w: 6.4, h: 3.12, altText: block.title });
        page.addText(block.labels.map((label, index) => `${index + 1}. ${label}`).join('\n'), { x: 7.65, y: 2, w: 4.7, h: 4.8,
          fontFace: font, fontSize: 16, color: palette.ink, margin: 0, valign: 'top', fit: 'shrink' });
        break;
      }
    }
  }
  const output = await deck.write({ outputType: 'nodebuffer', compression: true });
  if (!(output instanceof Uint8Array)) throw badOutput();
  return Buffer.from(output);
}

export async function renderOfficeDocument(format: 'xlsx' | 'pptx', input: unknown): Promise<Buffer> {
  if (format !== 'xlsx' && format !== 'pptx') throw new StyledDocumentError('The Office document format is invalid.');
  const document = parseStyledDocument(input);
  if (format === 'pptx' && document.blocks.some(block => block.kind === 'calculation')) throw new StyledDocumentError('Editable calculations require an Excel document.');
  const bytes = format === 'xlsx' ? await renderSpreadsheet(document) : await renderSlides(document);
  if (bytes.length === 0 || bytes.length > GENERATED_DOCUMENT_BYTES) throw badOutput();
  return bytes;
}
