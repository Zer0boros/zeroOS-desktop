import { performance } from 'node:perf_hooks';
import { queryCodingRole, roleStringField, type RoleModel } from './codingRoles.js';

export type ExplorerReceipt = {
  readonly outcome: 'advice' | 'unavailable' | 'unconfirmed';
  readonly wallMs: number;
  readonly filesRead: number;
};

type ReadAction = 'LIST' | 'READ';
type Entry = { path: string; kind: 'file' | 'directory' };

const SCHEMA = {
  type: 'object', properties: { note: { type: 'string', maxLength: 1500 } },
  required: ['note'], additionalProperties: false,
};
const SOURCE_FILE = /\.(?:html?|[cm]?js|css|tsx?|json|md|py)$/i;

/** Fixed gathering sequence within a disposable fixture. Neither model output nor fixture data chooses a new capability. */
export async function exploreFixture(input: RoleModel & {
  task: string;
  read: (action: ReadAction, path: string) => Promise<unknown>;
  signal: AbortSignal;
}): Promise<{ receipt: ExplorerReceipt; note?: string }> {
  const started = performance.now();
  const files: { path: string; excerpt: string }[] = [];
  const receipt = (outcome: ExplorerReceipt['outcome']): ExplorerReceipt => ({
    outcome, wallMs: Math.round(performance.now() - started), filesRead: files.length,
  });
  if (Buffer.byteLength(input.task) > 2048) return { receipt: receipt('unavailable') };
  const list = async (dir: string): Promise<Entry[]> => {
    const result = await input.read('LIST', dir);
    if (!Array.isArray(result)) throw new Error('Explorer list unavailable.');
    return result.slice(0, 24) as Entry[];
  };
  const read = async (path: string) => {
    try {
      const text = await input.read('READ', path);
      if (typeof text === 'string') files.push({ path, excerpt: text.slice(0, 600) });
    } catch {
      input.signal.throwIfAborted();
      // A refused file is omitted. Worker remains responsible for its own supported reads.
    }
  };
  let entries: Entry[];
  try {
    entries = await list('.');
    for (const directory of entries.filter(entry => entry.kind === 'directory').slice(0, 2)) {
      entries = entries.concat(await list(directory.path));
    }
    const candidates = entries.filter(entry => entry.kind === 'file' && SOURCE_FILE.test(entry.path)).slice(0, 6);
    for (const entry of candidates) await read(entry.path);
    input.signal.throwIfAborted();
  } catch {
    input.signal.throwIfAborted();
    return { receipt: receipt('unavailable') };
  }
  const reply = await queryCodingRole({
    ...input, role: 'explorer', data: { task: input.task, entries: entries.slice(0, 24), files }, responseSchema: SCHEMA,
    maxTokens: 384, maxReplyBytes: 4096,
  });
  if (reply.state !== 'reply') return { receipt: receipt(reply.state) };
  const note = roleStringField(reply.value, 'note')?.trim();
  if (!note || Buffer.byteLength(note) > 1500) return { receipt: receipt('unavailable') };
  return { receipt: receipt('advice'), note };
}
