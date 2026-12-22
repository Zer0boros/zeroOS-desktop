import { mermaidFlowSteps } from './documentMermaid.js';
import { generatedDocumentByteLimit } from '../shared/contracts/generatedDocument.js';
/** Closed data-only document contract shared by the local PDF and Word renderers. */
export type StyledDocumentFormat = 'pdf' | 'docx';
export type StyledDocumentBlock =
  | { kind: 'heading' | 'paragraph'; text: string }
  | { kind: 'list'; items: string[]; ordered?: boolean }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'chart'; title: string; style?: 'pie'; values: Array<{ label: string; value: number }> }
  | { kind: 'calculation'; title: string; operation: 'SUM' | 'AVERAGE' | 'MIN' | 'MAX'; values: number[] }
  | { kind: 'diagram'; title: string; steps: Array<{ label: string; detail?: string }> }
  | { kind: 'illustration'; title: string; labels: string[] };
export type StyledDocument = { title: string; subtitle?: string; blocks: StyledDocumentBlock[] };

export class StyledDocumentError extends Error {}

const invalid = (): never => { throw new StyledDocumentError('The document content is invalid or exceeds its limits.'); };
const operations = ['SUM', 'AVERAGE', 'MIN', 'MAX'] as const;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff\p{Cs}]/u;

function record(input: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) return invalid();
  const object = input as Record<string, unknown>;
  if (required.some(key => !Object.hasOwn(object, key)) || Object.keys(object).some(key => !required.includes(key) && !optional.includes(key))) return invalid();
  return object;
}

function array(input: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(input) || input.length < min || input.length > max) return invalid();
  return Array.from(input);
}

export function parseStyledDocument(input: unknown): StyledDocument {
  let budget = 20_000;
  const text = (input: unknown, max: number, options: { multiline?: boolean; empty?: boolean } = {}): string => {
    if (typeof input !== 'string' || input.length > max || controls.test(input)) return invalid();
    const normalized = input.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').trim();
    if ((!options.empty && !normalized) || (options.multiline ? normalized.split('\n').length > 32 : normalized.includes('\n'))) return invalid();
    budget -= normalized.length;
    if (budget < 0) return invalid();
    return normalized;
  };
  const document = record(input, ['title', 'blocks'], ['subtitle']);
  const parseBlock = (input: unknown): StyledDocumentBlock => {
    if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'kind')) return invalid();
    const kind = (input as { kind: unknown }).kind;
    switch (kind) {
      case 'heading':
      case 'paragraph': {
        const block = record(input, ['kind', 'text']);
        return { kind, text: text(block.text, kind === 'heading' ? 100 : 1800, { multiline: kind === 'paragraph' }) };
      }
      case 'list': {
        const block = record(input, ['kind', 'items'], ['ordered']);
        if (Object.hasOwn(block, 'ordered') && typeof block.ordered !== 'boolean') return invalid();
        return { kind, items: array(block.items, 1, 16).map(item => text(item, 220)), ordered: block.ordered === true };
      }
      case 'table': {
        const block = record(input, ['kind', 'headers', 'rows']);
        const headers = array(block.headers, 1, 6).map(cell => text(cell, 70));
        const rows = array(block.rows, 1, 24).map(row => array(row, headers.length, headers.length).map(cell => text(cell, 140, { empty: true })));
        return { kind, headers, rows };
      }
      case 'chart': {
        const block = record(input, ['kind', 'title', 'values'], ['style']);
        const values = array(block.values, 1, 10).map(input => {
          const point = record(input, ['label', 'value']);
          if (typeof point.value !== 'number' || !Number.isFinite(point.value) || Math.abs(point.value) > 1e9) return invalid();
          return { label: text(point.label, 60), value: point.value };
        });
        if (block.style !== undefined && block.style !== 'pie') return invalid();
        if (block.style === 'pie' && (values.length < 2 || values.length > 6 || !values.some(p => p.value > 0) || values.some(p => p.value < 0))) return invalid();
        return { kind, title: text(block.title, 100), values, ...(block.style === 'pie' ? { style: 'pie' as const } : {}) };
      }
      case 'calculation': {
        const block = record(input, ['kind', 'title', 'operation', 'values']);
        const operation = operations.find(candidate => candidate === block.operation);
        if (!operation) return invalid();
        const values = array(block.values, 1, 24).map(value =>
          typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9 ? value : invalid());
        return { kind, title: text(block.title, 100), operation, values };
      }
      case 'diagram': {
        const block = record(input, ['kind', 'title'], ['steps', 'mermaid']);
        if (Object.hasOwn(block, 'steps') === Object.hasOwn(block, 'mermaid')) return invalid();
        const ordered = block.mermaid === undefined ? block.steps : mermaidFlowSteps(block.mermaid);
        const steps = array(ordered, 2, 6).map(input => {
          const step = record(input, ['label'], ['detail']);
          return { label: text(step.label, 65), ...(Object.hasOwn(step, 'detail') ? { detail: text(step.detail, 200) } : {}) };
        });
        return { kind, title: text(block.title, 100), steps };
      }
      case 'illustration': {
        const block = record(input, ['kind', 'title', 'labels']);
        return { kind, title: text(block.title, 100), labels: array(block.labels, 1, 5).map(label => text(label, 60)) };
      }
      default:
        return invalid();
    }
  };
  return {
    title: text(document.title, 110),
    ...(Object.hasOwn(document, 'subtitle') ? { subtitle: text(document.subtitle, 160) } : {}),
    blocks: array(document.blocks, 1, 30).map(parseBlock),
  };
}

export const documentPalette = {
  ink: '123047', muted: '446172', accent: '086C70', negative: 'A3443D',
  paper: 'FFFFFF', surface: 'F1F7F8', alternate: 'E7F0F1', line: 'C9DBDE',
} as const;

/** One shared scale keeps negative and positive bars comparable in both outputs. */
export function chartScale(values: ReadonlyArray<{ value: number }>) {
  const min = Math.min(0, ...values.map(point => point.value));
  const max = Math.max(0, ...values.map(point => point.value));
  const span = max - min || 1;
  return { zero: -min / span, position: (value: number) => (value - min) / span };
}

/** Pure formatting boundary. Save, naming, identity and permissions belong to the caller. */
export async function renderStyledDocument(format: StyledDocumentFormat, input: unknown, options?: { omitPageFooter?: true }): Promise<Buffer> {
  if (format !== 'pdf' && format !== 'docx') return invalid();
  const document = parseStyledDocument(input);
  if (document.blocks.some(block => block.kind === 'calculation')) throw new StyledDocumentError('Editable calculations require an Excel document.');
  const bytes = format === 'pdf'
    ? await (await import('./styledDocumentPdf.js')).renderDocumentPdf(document)
    : await (await import('./styledDocumentWord.js')).renderDocumentWord(document, options?.omitPageFooter);
  if (bytes.length === 0 || bytes.length > generatedDocumentByteLimit(format)) throw new StyledDocumentError('The rendered document exceeds its size limit.');
  return Buffer.from(bytes);
}
