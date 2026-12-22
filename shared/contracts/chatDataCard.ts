/** Versioned, inert data for a small fixed catalog of Chat components. */
export type ChatCardField = { id: string; label: string } & (
  { kind: 'text' } | { kind: 'choice'; choices: string[] }
);
export type ChatCardForm = { kind: 'form'; title: string; fields: ChatCardField[] };
export type ChatCardBlock =
  | { kind: 'text'; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'chart'; title: string; values: Array<{ label: string; value: number }> }
  | ChatCardForm;
export type ChatDataCardSpec = { version: 1; title: string; blocks: ChatCardBlock[] };

const invalid = (): never => { throw new Error('The interactive card is invalid or exceeds its limits.'); };
const controls = /[\u0000-\u001f\u007f\ufffe\uffff\p{Cs}]/u;
const header = '```zeroos-card-v1\n';
const footer = '\n```';
const maximumMessage = 16_000;

function record(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) return invalid();
  const object = input as Record<string, unknown>;
  if (Object.keys(object).length !== keys.length || keys.some(key => !Object.hasOwn(object, key))) return invalid();
  return object;
}

function list(input: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(input) || input.length < min || input.length > max) return invalid();
  return Array.from(input);
}

export function parseChatDataCard(input: unknown): ChatDataCardSpec {
  let budget = 8000;
  const text = (input: unknown, length: number, empty = false): string => {
    if (typeof input !== 'string' || input.length > length || controls.test(input)) return invalid();
    const value = input.trim();
    if (!value && !empty) return invalid();
    budget -= value.length;
    if (budget < 0) return invalid();
    return value;
  };
  const card = record(input, ['version', 'title', 'blocks']);
  if (card.version !== 1) return invalid();
  const block = (input: unknown): ChatCardBlock => {
    if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'kind')) return invalid();
    const kind = (input as { kind: unknown }).kind;
    switch (kind) {
      case 'text': {
        const row = record(input, ['kind', 'text']);
        return { kind, text: text(row.text, 800) };
      }
      case 'table': {
        const row = record(input, ['kind', 'headers', 'rows']);
        const headers = list(row.headers, 1, 5).map(value => text(value, 60));
        const rows = list(row.rows, 1, 20).map(cells => list(cells, headers.length, headers.length).map(value => text(value, 120, true)));
        return { kind, headers, rows };
      }
      case 'chart': {
        const row = record(input, ['kind', 'title', 'values']);
        const values = list(row.values, 1, 10).map(value => {
          const point = record(value, ['label', 'value']);
          if (typeof point.value !== 'number' || !Number.isFinite(point.value) || Math.abs(point.value) > 1e9) return invalid();
          return { label: text(point.label, 60), value: point.value === 0 ? 0 : point.value };
        });
        return { kind, title: text(row.title, 100), values };
      }
      case 'form': {
        const row = record(input, ['kind', 'title', 'fields']);
        const fields = list(row.fields, 1, 8).map((input): ChatCardField => {
          if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'kind')) return invalid();
          const kind = (input as { kind: unknown }).kind;
          if (kind !== 'text' && kind !== 'choice') return invalid();
          const field = record(input, kind === 'text' ? ['id', 'label', 'kind'] : ['id', 'label', 'kind', 'choices']);
          const id = text(field.id, 24);
          if (!/^[a-z][a-z0-9_-]*$/.test(id)) return invalid();
          const label = text(field.label, 80);
          if (kind === 'text') return { id, label, kind };
          const choices = list(field.choices, 2, 8).map(value => text(value, 80));
          if (new Set(choices).size !== choices.length) return invalid();
          return { id, label, kind, choices };
        });
        if (new Set(fields.map(field => field.id)).size !== fields.length) return invalid();
        return { kind, title: text(row.title, 100), fields };
      }
      default:
        return invalid();
    }
  };
  return { version: 1, title: text(card.title, 100), blocks: list(card.blocks, 1, 6).map(block) };
}

export function chatDataCardRequested(prompt: string): boolean {
  const text = prompt.trim();
  return /^(?:(?:please|hey zeroos)\b[\s,]+)?(?:(?:can|could|would) you\s+)?(?:show|make|create|display|present|build|generate|render)\b/i.test(text)
    && /\b(?:interactive (?:chat )?card|data card|interactive (?:form|bar chart))\b/i.test(text)
    && !/\b(?:no|not(?:\s+(?:as|in))?|without|avoid)\s+(?:an?\s+)?(?:interactive (?:chat )?card|data card|interactive (?:form|bar chart))\b/i.test(text);
}

export function encodeChatDataCard(input: unknown): string {
  const encoded = header + JSON.stringify(parseChatDataCard(input)) + footer;
  if (encoded.length > maximumMessage) return invalid();
  return encoded;
}

export function parseChatDataCardMessage(content: string): ChatDataCardSpec | undefined {
  if (content.length > maximumMessage || !content.startsWith(header) || !content.endsWith(footer)) return undefined;
  try {
    const card = parseChatDataCard(JSON.parse(content.slice(header.length, -footer.length)));
    return encodeChatDataCard(card) === content ? card : undefined;
  } catch { return undefined; }
}

export function chatDataCardText(spec: ChatDataCardSpec): string {
  const lines = [spec.title];
  for (const block of spec.blocks) {
    switch (block.kind) {
      case 'text': lines.push(block.text); break;
      case 'table': lines.push(block.headers.join(' | '), ...block.rows.map(row => row.join(' | '))); break;
      case 'chart': lines.push(block.title, ...block.values.map(({ label, value }) => `${label} ${value}`)); break;
      case 'form': lines.push(block.title, ...block.fields.map(field => field.kind === 'choice' ? `${field.label} (${field.choices.join(', ')})` : field.label)); break;
    }
  }
  return lines.join('\n');
}

export function summarizeChatCardForm(form: ChatCardForm, input: ReadonlyMap<string, string>) {
  const result: Array<{ label: string; value: string }> = [];
  if (input.size > form.fields.length || [...input.keys()].some(id => !form.fields.some(field => field.id === id))) return invalid();
  for (const field of form.fields) {
    const value = input.get(field.id)?.trim() ?? '';
    if (!value) continue;
    if (value.length > 120 || controls.test(value) || (field.kind === 'choice' && !field.choices.includes(value))) return invalid();
    result.push({ label: field.label, value });
  }
  return result;
}
