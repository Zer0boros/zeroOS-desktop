import {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, HeightRule, ImageRun, LevelFormat,
  Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow,
  TextRun, VerticalAlignTable, WidthType, type IParagraphOptions, type IRunOptions, type ITableBordersOptions,
} from 'docx';
import { documentGraphicColors, isometricGraphic, pieGraphic } from './documentGraphics.js';
import { chartScale, documentPalette as palette, type StyledDocument, type StyledDocumentBlock } from './styledDocuments.js';

const pageWidth = 11906;
const pageHeight = 16838;
const margin = 1080;
const bodyWidth = pageWidth - 2 * margin;
const none = { style: BorderStyle.NONE };
const noBorders = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
const padding = { top: 110, bottom: 110, left: 145, right: 145 };
const shading = (fill: string) => ({ type: ShadingType.CLEAR, fill, color: 'auto' });
const width = (size: number) => ({ size, type: WidthType.DXA });

function paragraph(text: string, run: Omit<IRunOptions, 'text' | 'break'> = {}, options: IParagraphOptions = {}) {
  return new Paragraph({
    ...options,
    children: text.split('\n').map((line, index) => new TextRun({ text: line, break: index === 0 ? undefined : 1, ...run })),
  });
}

function table(widths: number[], rows: TableRow[], borders: ITableBordersOptions = noBorders) {
  return new Table({ width: width(widths.reduce((sum, column) => sum + column, 0)), columnWidths: widths, layout: TableLayoutType.FIXED, rows, borders });
}

function cell(size: number, fill: string, children: Array<Paragraph | Table>, margins = padding) {
  return new TableCell({ width: width(size), verticalAlign: VerticalAlignTable.CENTER, shading: shading(fill), margins, children });
}

function documentTable(block: Extract<StyledDocumentBlock, { kind: 'table' }>) {
  const column = Math.floor(bodyWidth / block.headers.length);
  const sizes = block.headers.map((_, index) => index === block.headers.length - 1 ? bodyWidth - index * column : column);
  return table(sizes, [block.headers, ...block.rows].map((row, index) => new TableRow({
    tableHeader: index === 0,
    cantSplit: true,
    children: row.map((value, columnIndex) => cell(sizes[columnIndex], index === 0 ? palette.accent : index % 2 === 1 ? palette.surface : palette.alternate, [
      paragraph(value, { color: index === 0 ? palette.paper : palette.ink, bold: index === 0, size: 20 }, { spacing: { after: 0 } }),
    ])),
  })));
}

function documentChart(block: Extract<StyledDocumentBlock, { kind: 'chart' }>) {
  const labelsWidth = 2750;
  const valuesWidth = 1800;
  const graphWidth = bodyWidth - labelsWidth - valuesWidth;
  const railWidth = graphWidth - 2 * padding.left;
  const scale = chartScale(block.values);
  return table([labelsWidth, graphWidth, valuesWidth], block.values.map(({ label, value }) => {
    const position = scale.position(value);
    const start = Math.round(railWidth * Math.min(scale.zero, position));
    const end = Math.round(railWidth * Math.max(scale.zero, position));
    const pieces = [
      { width: start, color: palette.alternate },
      { width: end - start, color: value < 0 ? palette.negative : palette.accent },
      { width: railWidth - end, color: palette.alternate },
    ].filter(piece => piece.width > 0);
    const margins = { top: 0, bottom: 0, left: 0, right: 0 };
    const rail = table(pieces.map(piece => piece.width), [new TableRow({
      height: { value: 150, rule: HeightRule.EXACT },
      children: pieces.map(piece => cell(piece.width, piece.color, [paragraph('', { size: 2 }, { spacing: { after: 0 } })], margins)),
    })]);
    return new TableRow({
      cantSplit: true,
      children: [
        cell(labelsWidth, palette.paper, [paragraph(label, { bold: true, size: 20 }, { spacing: { after: 0 } })]),
        cell(graphWidth, palette.paper, [rail, paragraph('', { size: 2 }, { spacing: { after: 0 } })]),
        cell(valuesWidth, palette.paper, [paragraph(String(value), { color: palette.muted, size: 20 }, { alignment: AlignmentType.RIGHT, spacing: { after: 0 } })]),
      ],
    });
  }));
}

function documentDiagram(block: Extract<StyledDocumentBlock, { kind: 'diagram' }>) {
  const number = 620;
  const content = bodyWidth - number;
  const borders = { ...noBorders, insideHorizontal: { style: BorderStyle.SINGLE, size: 19, color: palette.paper } };
  return table([number, content], block.steps.map((step, index) => new TableRow({
    cantSplit: true,
    children: [
      cell(number, palette.accent, [paragraph(String(index + 1), { bold: true, color: palette.paper, size: 24 }, { alignment: AlignmentType.CENTER, spacing: { after: 0 } })]),
      cell(content, palette.surface, [
        paragraph(step.label, { bold: true, color: palette.ink, size: 22 }, { spacing: { after: step.detail ? 65 : 0 } }),
        ...(step.detail ? [paragraph(step.detail, { color: palette.muted, size: 20 }, { spacing: { after: 0 } })] : []),
      ]),
    ],
  })), borders);
}

export function renderDocumentWord(document: StyledDocument, omitPageFooter = false): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];
  const graphic = (title: string, data: Buffer, width: number, height: number) => new Paragraph({
    keepNext: true,
    children: [new ImageRun({ type: 'png', data, transformation: { width, height }, altText: { title, description: title, name: title } })],
  });
  const legend = (labels: string[]) => labels.map((text, index) => new Paragraph({
    spacing: { after: 80 },
    children: [new TextRun({ text: '■  ', color: documentGraphicColors[index % documentGraphicColors.length] }), new TextRun(text)],
  }));
  const spacer = () => paragraph('', { size: 6 }, { spacing: { after: 120 } });
  const heading = (title: string) => paragraph(title, { bold: true, color: palette.accent, size: 31 }, {
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 230, after: 115 },
    keepNext: true,
    keepLines: true,
  });
  children.push(paragraph(document.title, { bold: true, size: 65, color: palette.ink }, {
    heading: HeadingLevel.TITLE, spacing: { before: 135, after: 130 }, keepNext: true, keepLines: true,
  }));
  if (document.subtitle) children.push(paragraph(document.subtitle, { size: 26, color: palette.muted }, { keepNext: true, spacing: { after: 260 } }));
  let orderedList = 0;
  for (const block of document.blocks) {
    switch (block.kind) {
      case 'heading':
        children.push(heading(block.text));
        break;
      case 'paragraph':
        children.push(paragraph(block.text));
        break;
      case 'list': {
        const list: IParagraphOptions = block.ordered
          ? { numbering: { reference: 'zeroos-ordered', level: 0, instance: orderedList++ } }
          : { bullet: { level: 0 } };
        children.push(...block.items.map(item => paragraph(item, {}, { ...list, keepLines: true, spacing: { after: 85 } })), spacer());
        break;
      }
      case 'table':
        children.push(documentTable(block), spacer());
        break;
      case 'chart':
        children.push(heading(block.title));
        if (block.style === 'pie') {
          children.push(graphic(block.title, pieGraphic(block.values), 170, 170), ...legend(block.values.map(point => `${point.label} · ${point.value}`)));
        } else {
          children.push(documentChart(block));
        }
        children.push(spacer());
        break;
      case 'diagram':
        children.push(heading(block.title), documentDiagram(block), spacer());
        break;
      case 'illustration':
        children.push(heading(block.title), graphic(block.title, isometricGraphic(block.labels.length), 380, 185), ...legend(block.labels), spacer());
        break;
    }
  }
  const word = new Document({
    title: document.title,
    creator: 'zeroOS',
    styles: { default: { document: { run: { font: 'Aptos', size: 22, color: palette.ink }, paragraph: { spacing: { after: 145, line: 293 } } } } },
    numbering: { config: [{ reference: 'zeroos-ordered', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 320 } } } }] }] },
    sections: [{
      properties: { page: { size: { width: pageWidth, height: pageHeight }, margin: { top: margin, bottom: margin, left: margin, right: margin, footer: 560 } } },
      ...(!omitPageFooter && { footers: { default: new Footer({ children: [new Paragraph({
        alignment: AlignmentType.RIGHT,
        border: { top: { style: BorderStyle.SINGLE, size: 3, color: palette.line, space: 8 } },
        children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: palette.muted })],
      })] }) } }),
      children,
    }],
  });
  return Packer.toBuffer(word);
}
