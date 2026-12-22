import { CHAT_DOCUMENT_LIMITS } from '../shared/contracts/chatAttachments.js';
import { checkExtraction } from './documentExtraction.js';
import {
  assertOfficeMainType, badOfficeAttachment, checkWorkbenchOfficeMarkup, DOCUMENT_RELATIONSHIP_NAMESPACES,
  officeAttachmentLimit, officeXmlChildren, officeXmlText, PACKAGE_RELATIONSHIP_NAMESPACES,
  parseOfficeXml, readOfficeAttachmentParts, rejectLossyWorkbenchSource, type OfficeXmlElement,
} from './officeAttachmentXml.js';

const PRESENTATION_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main',
]);
const DRAWING_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main',
]);
const CHART_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/chart', 'http://purl.oclc.org/ooxml/drawingml/chart',
]);
const PRESENTATION_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  'application/vnd.ms-powerpoint.presentation.main+xml',
]);
const SLIDE_RELATIONSHIPS = new Set([...DOCUMENT_RELATIONSHIP_NAMESPACES].map(uri => `${uri}/slide`));
const CHART_RELATIONSHIPS = new Set([...DOCUMENT_RELATIONSHIP_NAMESPACES].map(uri => `${uri}/chart`));
const METADATA_PARTS = new Set(['[Content_Types].xml', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels']);
const SLIDE_PART = /^ppt\/slides\/slide[1-9]\d{0,4}\.xml$/;
const SLIDE_RELS_PART = /^ppt\/slides\/_rels\/slide[1-9]\d{0,4}\.xml\.rels$/;
const CHART_PART = /^ppt\/charts\/chart[1-9]\d{0,4}\.xml$/;
const MAX_SLIDES = 128;
const MAX_CHARTS = 64;

const localName = (element: OfficeXmlElement) => element.name.split(':').at(-1);

// Shape order alone says nothing about which box is the title. Keep explicit
// roles, or a uniform font size when the writer supplied only text boxes.
function textBoxDetails(shape: OfficeXmlElement, body: OfficeXmlElement) {
  const props = officeXmlChildren(officeXmlChildren(shape, 'nvSpPr')[0], 'nvPr')[0];
  const type = officeXmlChildren(props, 'ph')[0]?.attributes.get('type');
  const role = type === 'title' || type === 'ctrTitle' ? 'Title' : type === 'subTitle' ? 'Subtitle' : undefined;
  const sizes = new Set<string | undefined>();
  for (const paragraph of body.content) {
    if (typeof paragraph === 'string' || !DRAWING_NAMESPACES.has(paragraph.namespace) || localName(paragraph) !== 'p') continue;
    for (const run of officeXmlChildren(paragraph, 'r')) sizes.add(officeXmlChildren(run, 'rPr')[0]?.attributes.get('sz'));
  }
  const raw = sizes.size === 1 ? sizes.values().next().value : undefined;
  const size = raw && /^[1-9]\d{2,5}$/.test(raw) && Number(raw) <= 400000 ? Number(raw) / 100 : undefined;
  return { role, size };
}

function slideParagraphs(slide: OfficeXmlElement, workbench: boolean): string[] {
  const result: string[] = [];
  let textLength = 0;
  function drawingText(element: OfficeXmlElement, parts: string[]) {
    for (const child of element.content) {
      if (typeof child === 'string' || !DRAWING_NAMESPACES.has(child.namespace)) continue;
      const name = localName(child);
      if (name === 't') parts.push(officeXmlText(child));
      else if (name === 'br') parts.push('\n');
      else if (name === 'r' || name === 'fld') drawingText(child, parts);
    }
  }
  const boxes: Array<{ start: number; role?: string; size?: number }> = [];
  function visit(element: OfficeXmlElement) {
    // Any unrelated extension, embedded content, slide notes or hyperlink instructions remain inert.
    const name = localName(element);
    if (!workbench && PRESENTATION_NAMESPACES.has(element.namespace) && name === 'sp') {
      const body = officeXmlChildren(element, 'txBody')[0];
      if (body) {
        const start = result.length;
        visit(body);
        if (result.length > start) boxes.push({ start, ...textBoxDetails(element, body) });
        return;
      }
    }
    if (DRAWING_NAMESPACES.has(element.namespace) && name === 'p') {
      const parts: string[] = [];
      drawingText(element, parts);
      const paragraph = parts.join('').trim();
      if (paragraph) {
        textLength += paragraph.length + 1;
        if (textLength > CHAT_DOCUMENT_LIMITS.textChars) officeAttachmentLimit();
        result.push(paragraph);
      }
      return;
    }
    if (!PRESENTATION_NAMESPACES.has(element.namespace) && !DRAWING_NAMESPACES.has(element.namespace)) return;
    for (const child of element.content) if (typeof child !== 'string') visit(child);
  }
  visit(slide);
  boxes.forEach(({start, role, size}, index) => {
    if (!role && boxes.length === 1) return;
    const label = role ?? `Text box ${index + 1}${size ? ` (${size} pt)` : ''}`;
    result[start] = `${label}: ${result[start]}`;
  });
  return result;
}

function chartIndexedValues(container: OfficeXmlElement): Map<number, string> {
  const values = new Map<number, string>();
  function visit(element: OfficeXmlElement) {
    if (!CHART_NAMESPACES.has(element.namespace)) return;
    const name = localName(element);
    if (name === 'pt') {
      const idx = Number(element.attributes.get('idx'));
      if (Number.isInteger(idx) && idx >= 0) {
        const v = officeXmlChildren(element, 'v')[0];
        if (v) {
          const text = officeXmlText(v).trim();
          if (text) values.set(idx, text);
        }
      }
      return;
    }
    for (const child of element.content) if (typeof child !== 'string') visit(child);
  }
  visit(container);
  return values;
}

function chartTextValue(container: OfficeXmlElement): string {
  const parts: string[] = [];
  function visit(element: OfficeXmlElement) {
    const name = localName(element);
    if (CHART_NAMESPACES.has(element.namespace) && name === 'v') {
      const text = officeXmlText(element).trim();
      if (text) parts.push(text);
      return;
    }
    if (DRAWING_NAMESPACES.has(element.namespace) && name === 't') {
      const text = officeXmlText(element).trim();
      if (text) parts.push(text);
      return;
    }
    if (!CHART_NAMESPACES.has(element.namespace) && !DRAWING_NAMESPACES.has(element.namespace)) return;
    for (const child of element.content) if (typeof child !== 'string') visit(child);
  }
  visit(container);
  return parts.join(' ').trim();
}

// Surface the exact phrase, never a unit inferred from a series name.
// Only annotate a simple one-chart slide with one matching measurement
// phrase. Keep ambiguous, multi-series and axis-labelled charts verbatim.
function measurementPhrase(slide: string[], name: string): string | undefined {
  if (slide.length > 2 || slide.some(line => /[\r\n]/u.test(line))) return;
  const lines = slide.filter(line => /\bin\b/iu.test(line));
  // Exclude other unit captions and parenthetical qualifiers (apart from
  // the font size in the extractor's text box prefix).
  if (lines.length !== 1 || slide.some(line => line !== lines[0] &&
    /[()%]|\b(?:unit|units|percent|votes|people|respondents|vehicles)\b/iu.test(line.replace(/^Text box \d+ \([\d.]+ pt\): /u, '')))) return;
  const label = /^(Subtitle|Text box \d+)(?: \(\d+(?:\.\d+)? pt\))?: ([a-z ]{1,80}) (in ([a-z]+))\.?$/iu.exec(lines[0]);
  if (!label || label[4].toLowerCase() !== name.toLowerCase()) return;
  // Require a compatible quantity. “Weight in people” describes a
  // population, even if the series happens to be called “People”.
  const quantity = label[2].replace(/^(?:total|average|annual|monthly|daily) /iu, '');
  const supported =
    (/^(?:counts?|preferred [a-z]+ (?:format|method|type))$/iu.test(quantity) && /^(?:people|persons|respondents|participants|votes|items|samples)$/iu.test(name)) ||
    (/^(?:[a-z]+ )?fleet(?: count)?$/iu.test(quantity) && /^vehicles$/iu.test(name)) ||
    (/^(?:weight|mass)$/iu.test(quantity) && /^(?:kilograms|grams)$/iu.test(name)) ||
    (/^(?:distance|length|rainfall)$/iu.test(quantity) && /^(?:metres|meters|millimetres|millimeters)$/iu.test(name)) ||
    (/^duration$/iu.test(quantity) && /^(?:hours|minutes|seconds)$/iu.test(name)) ||
    (/^(?:revenue|cost)$/iu.test(quantity) && /^(?:dollars|euros)$/iu.test(name));
  return supported ? 'Unit phrase (' + label[1] + ', “' + label[3] + '”): ' + label[4] : undefined;
}

function extractChartLines(chartSpace: OfficeXmlElement, slide?: string[]): string[] {
  const lines: string[] = [];
  let textLength = 0;
  const push = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    textLength += trimmed.length + 1;
    if (textLength > CHAT_DOCUMENT_LIMITS.textChars) officeAttachmentLimit();
    lines.push(trimmed);
  };
  const chart = officeXmlChildren(chartSpace, 'chart')[0];
  if (!chart) return lines;
  const titleEl = officeXmlChildren(chart, 'title')[0];
  if (titleEl) {
    const title = chartTextValue(titleEl);
    if (title) push('Chart title: ' + title);
  }
  const plotArea = officeXmlChildren(chart, 'plotArea')[0];
  if (!plotArea) return lines;
  // Preserve explicit labels and local format evidence at axis scope. A
  // series name is not necessarily a unit, especially on a dual-axis plot.
  for (const axis of officeXmlChildren(plotArea, 'valAx')) {
    const title = officeXmlChildren(axis, 'title')[0];
    const label = title && chartTextValue(title);
    if (label) push('Value axis: ' + label);
    const format = officeXmlChildren(axis, 'numFmt')[0];
    const code = format?.attributes.get('formatCode')?.trim();
    if (code && /^(?:0|false)$/.test(format.attributes.get('sourceLinked') ?? '')) push('Value axis format: ' + code);
  }
  const simple = slide && !lines.length && !officeXmlChildren(plotArea, 'valAx').length &&
    plotArea.content.reduce((n, child) => n + (typeof child === 'string' ? 0 : officeXmlChildren(child, 'ser').length), 0) === 1;
  for (const plotChild of plotArea.content) {
    if (typeof plotChild === 'string' || !CHART_NAMESPACES.has(plotChild.namespace)) continue;
    const seriesList = officeXmlChildren(plotChild, 'ser');
    for (const ser of seriesList) {
      const tx = officeXmlChildren(ser, 'tx')[0];
      const seriesName = tx ? chartTextValue(tx) : '';
      const catEl = officeXmlChildren(ser, 'cat')[0] ?? officeXmlChildren(ser, 'xVal')[0];
      const valEl = officeXmlChildren(ser, 'val')[0] ?? officeXmlChildren(ser, 'yVal')[0];
      const cats = catEl ? chartIndexedValues(catEl) : new Map<number, string>();
      const vals = valEl ? chartIndexedValues(valEl) : new Map<number, string>();
      const indices = [...new Set([...cats.keys(), ...vals.keys()])].sort((a, b) => a - b);
      // A lone series can be the only place a slide specifies the unit.
      if (seriesName) push(`Chart series: ${seriesName}`);
      if (simple && slide && vals.size) {
        const phrase = measurementPhrase(slide, seriesName);
        if (phrase) push(phrase);
      }
      for (const idx of indices) {
        const label = cats.get(idx);
        const value = vals.get(idx);
        if (label && value !== undefined) push(`${label}: ${value}`);
        else if (label) push(label);
        else if (value !== undefined) push(value);
      }
    }
  }
  return lines;
}

function slideChartTargets(slideTarget: string, files: Map<string, Buffer>): string[] {
  const slideFile = slideTarget.slice('ppt/slides/'.length);
  const relsPath = `ppt/slides/_rels/${slideFile}.rels`;
  const relsBytes = files.get(relsPath);
  if (!relsBytes) return [];
  const rels = parseOfficeXml(relsBytes, 'Relationships', PACKAGE_RELATIONSHIP_NAMESPACES);
  const targets: string[] = [];
  const seen = new Set<string>();
  for (const rel of officeXmlChildren(rels, 'Relationship')) {
    if (!CHART_RELATIONSHIPS.has(rel.attributes.get('Type') ?? '')) continue;
    const mode = rel.attributes.get('TargetMode');
    if (mode && mode !== 'Internal') continue;
    const raw = rel.attributes.get('Target') ?? '';
    const normalized = raw.startsWith('/ppt/')
      ? raw.slice(1)
      : raw.startsWith('../')
        ? `ppt/${raw.slice(3)}`
        : `ppt/slides/${raw}`;
    if (!CHART_PART.test(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    targets.push(normalized);
  }
  return targets;
}

/** Read text in ordered embedded slides and embedded slide charts; never load notes or follow external links. */
export async function extractChatPresentation(bytes: Buffer, signal: AbortSignal | undefined, deadline: number, workbench = false): Promise<string> {
  const { files, names, end } = await readOfficeAttachmentParts(
    bytes,
    file => METADATA_PARTS.has(file) || SLIDE_PART.test(file) || (!workbench && (SLIDE_RELS_PART.test(file) || CHART_PART.test(file))),
    METADATA_PARTS.size + (workbench ? MAX_SLIDES : MAX_SLIDES * 2 + MAX_CHARTS),
    signal,
    deadline,
  );
  if (workbench && names.some(name => /^ppt\/(?:media|charts|diagrams)\//i.test(name))) rejectLossyWorkbenchSource('presentation images, charts or diagrams');
  assertOfficeMainType(files, '/ppt/presentation.xml', PRESENTATION_TYPES, 'PPTX');
  const presentation = parseOfficeXml(files.get('ppt/presentation.xml'), 'presentation', PRESENTATION_NAMESPACES);
  const relations = parseOfficeXml(files.get('ppt/_rels/presentation.xml.rels'), 'Relationships', PACKAGE_RELATIONSHIP_NAMESPACES);
  const slideIds = officeXmlChildren(officeXmlChildren(presentation, 'sldIdLst')[0], 'sldId');
  if (!slideIds.length) badOfficeAttachment();
  if (slideIds.length > MAX_SLIDES) officeAttachmentLimit();
  const outputs: Array<{ slide: number; text: string }> = [];
  const selected = new Set<string>();
  let outputChars = 2;
  for (const [index, slide] of slideIds.entries()) {
    checkExtraction(signal, end);
    if (!slide.relationshipId) badOfficeAttachment();
    const matches = officeXmlChildren(relations, 'Relationship').filter(entry => entry.attributes.get('Id') === slide.relationshipId);
    if (matches.length !== 1) badOfficeAttachment();
    const relation = matches[0];
    const mode = relation.attributes.get('TargetMode');
    const raw = relation.attributes.get('Target') ?? '';
    const target = raw.startsWith('/ppt/') ? raw.slice(1) : `ppt/${raw}`;
    if ((mode && mode !== 'Internal') || !SLIDE_RELATIONSHIPS.has(relation.attributes.get('Type') ?? '') || !SLIDE_PART.test(target)) {
      throw new Error('Only embedded slide parts can be read from a presentation.');
    }
    if (selected.has(target)) badOfficeAttachment();
    selected.add(target);
    const slideXml = parseOfficeXml(files.get(target), 'sld', PRESENTATION_NAMESPACES);
    if (workbench) checkWorkbenchOfficeMarkup(slideXml, element => {
      const local = localName(element);
      if (DRAWING_NAMESPACES.has(element.namespace) && ['buChar', 'buAutoNum', 'buBlip', 'lstStyle'].includes(local ?? '') &&
          (local !== 'lstStyle' || element.content.length > 0)) return 'presentation lists';
      if (PRESENTATION_NAMESPACES.has(element.namespace)) {
        if (local === 'pic' || local === 'graphicFrame') return 'presentation images or embedded figures';
        if (local === 'hf' || local === 'ph' && /^(?:hdr|ftr|dt|sldNum)$/.test(element.attributes.get('type') ?? ''))
          return 'presentation headers or footers';
        if (local === 'ph' && /^(?:body|obj)$/.test(element.attributes.get('type') ?? 'obj'))
          return 'presentation placeholders with inherited list formatting';
      }
    });
    const slideLines = slideParagraphs(slideXml, workbench);
    if (!workbench) {
      const targets = slideChartTargets(target, files);
      for (const chartTarget of targets) {
        const chartBytes = files.get(chartTarget);
        if (!chartBytes) continue;
        const chartXml = parseOfficeXml(chartBytes, 'chartSpace', CHART_NAMESPACES);
        const lines = extractChartLines(chartXml, targets.length === 1 ? slideLines : undefined);
        if (targets.length > 1 && lines.length) slideLines.push('Embedded chart');
        // The same row can occur in multiple series. Deduplicating across a
        // slide removes the value from every series after the first.
        for (const line of lines) slideLines.push(line);
      }
    }
    const slideText = slideLines.join('\n');
    const record = { slide: index + 1, text: slideText };
    outputChars += JSON.stringify(record).length + (index ? 1 : 0);
    if (outputChars > CHAT_DOCUMENT_LIMITS.textChars) officeAttachmentLimit();
    outputs.push(record);
  }
  checkExtraction(signal, end);
  if (!outputs.some(output => output.text)) throw new Error('The presentation contains no extractable slide text.');
  return JSON.stringify(outputs);
}
