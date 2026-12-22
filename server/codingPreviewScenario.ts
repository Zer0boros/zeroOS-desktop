import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { CodingSeedFile } from './codingCandidate.js';

const ENTRY = 'app/index.html';
const MAX_FILES = 64;
const MAX_ASSET_BYTES = 128 * 1024;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_STEPS = 12;
const ASSET = /^app\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:html|css|js|mjs|json)$/;
const ELEMENT_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TASK_ID = /^task_[a-f0-9-]{8,64}$/;
const DIGEST = /^[a-f0-9]{64}$/;

type Step = Readonly<{ action: 'click'; elementId: string } | { action: 'expect-text'; elementId: string; text: string }>;
type ScenarioRequest = Readonly<{ id: string; candidateDigest: string; name: string; steps: readonly Step[] }>;
type PreviewSnapshot = Readonly<{ entry: typeof ENTRY; digest: string; assets: readonly Readonly<{ path: string; text: string }>[] }>;
type PreviewFrame = Readonly<{ width: number; height: number; rgb: Buffer }>;
type PreviewPage = {
  /** A missing or ambiguous element cannot be acted on or observed. */
  click(elementId: string, signal: AbortSignal): Promise<boolean>;
  text(elementId: string, signal: AbortSignal): Promise<string | null>;
  capture?(signal: AbortSignal): Promise<PreviewFrame | null>;
  /** Resolves only when the trusted renderer has verified its cleanup. */
  close(): Promise<void>;
};
export type CodingPreviewRenderer = (snapshot: PreviewSnapshot, signal: AbortSignal) => Promise<PreviewPage>;
type PreviewTransport = {
  exchange(command: object, signal: AbortSignal): Promise<unknown>;
  /** The future launcher owns the process group and verifies absence before it resolves. */
  retire(): Promise<void>;
};

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validText(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && Buffer.byteLength(value) <= maxBytes
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(value) && !/\p{Cs}/u.test(value);
}

/** Closed pipe adapter for the separate helper. The launcher must already have qualified the sandbox and custody. */
export function codingPreviewPipeRenderer(launch: (signal: AbortSignal) => Promise<PreviewTransport>): CodingPreviewRenderer {
  return async (snapshot, signal) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    deadline.throwIfAborted();
    const transport = await launch(deadline);
    const request = async (command: object, fields: string[]) => {
      deadline.throwIfAborted();
      const reply = await transport.exchange(command, deadline);
      deadline.throwIfAborted();
      if (!exact(reply, ['ok', ...fields]) || reply.ok !== true) throw new Error('The isolated preview helper did not settle the request.');
      return reply;
    };
    try {
      await request({operation:'open',assets:snapshot.assets},[]);
    } catch (error) {
      await transport.retire();
      throw error;
    }
    let steps = 0;
    let capturedFrame = false;
    const startStep = () => {
      if (capturedFrame || steps >= MAX_STEPS) throw new Error('The preview reached its step limit.');
      steps++;
    };
    return {
      click: async elementId => {
        startStep();
        const reply = await request({operation:'click',elementId},['clicked']);
        if (typeof reply.clicked !== 'boolean') throw new Error('Invalid preview click result.');
        return reply.clicked;
      },
      text: async elementId => {
        startStep();
        const reply = await request({operation:'text',elementId},['text']);
        if (reply.text !== null && !validText(reply.text, 512)) throw new Error('Invalid preview text result.');
        return reply.text;
      },
      capture: async () => {
        if (capturedFrame || !steps) throw new Error('The preview frame needs completed steps and can only be taken once.');
        capturedFrame = true;
        const reply = await request({operation:'frame'},['width','height','rgb']);
        if (typeof reply.width !== 'number' || typeof reply.height !== 'number' || typeof reply.rgb !== 'string'
            || reply.rgb.length > 4 * Math.ceil(640 * 480 * 3 / 3)) throw new Error('Invalid preview frame result.');
        const rgb = Buffer.from(reply.rgb,'base64');
        if (rgb.toString('base64') !== reply.rgb) throw new Error('Invalid preview frame encoding.');
        return {width:reply.width,height:reply.height,rgb};
      },
      close: async () => {
        try { if (!deadline.aborted) await request({operation:'close'},[]); }
        finally { await transport.retire(); }
        deadline.throwIfAborted();
      },
    };
  };
}

export function parseCodingPreviewScenario(value: unknown): ScenarioRequest {
  if (!exact(value, ['version', 'id', 'candidateDigest', 'name', 'steps', 'confirm'])
      || value.version !== 1 || value.confirm !== true || typeof value.id !== 'string' || !TASK_ID.test(value.id)
      || typeof value.candidateDigest !== 'string' || !DIGEST.test(value.candidateDigest)
      || !validText(value.name, 96) || !value.name.trim() || /[\r\n\t]/.test(value.name)
      || !Array.isArray(value.steps) || !value.steps.length || value.steps.length > MAX_STEPS) {
    throw new Error('Choose a current draft and a short preview scenario.');
  }
  const steps = Array.from(value.steps, (step: unknown): Step => {
    if (exact(step, ['action', 'elementId']) && step.action === 'click'
        && typeof step.elementId === 'string' && ELEMENT_ID.test(step.elementId)) {
      return Object.freeze({ action: 'click', elementId: step.elementId });
    }
    if (exact(step, ['action', 'elementId', 'text']) && step.action === 'expect-text'
        && typeof step.elementId === 'string' && ELEMENT_ID.test(step.elementId) && validText(step.text, 512)) {
      return Object.freeze({ action: 'expect-text', elementId: step.elementId, text: step.text });
    }
    throw new Error('A preview step must click an element ID or check its exact text.');
  });
  if (!steps.some(step => step.action === 'expect-text')) throw new Error('Add a text check to the preview scenario.');
  return Object.freeze({ id: value.id, candidateDigest: value.candidateDigest, name: value.name.trim(), steps: Object.freeze(steps) });
}

/** Receives only the already verified complete app image from the Coding owner. */
export function buildCodingPreviewSnapshot(files: readonly CodingSeedFile[]): PreviewSnapshot {
  if (!files.length || files.length > MAX_FILES) throw new Error('The app has too many files for this preview.');
  const paths = new Set<string>();
  let bytes = 0;
  const assets = files.map(file => {
    const canonical = file.path.toLowerCase();
    if (file.path.length > 180 || !ASSET.test(file.path) || paths.has(canonical)
        || file.mode !== '100644' || !validText(file.text, MAX_ASSET_BYTES)) {
      throw new Error('The app uses a file this offline preview does not support.');
    }
    paths.add(canonical);
    bytes += Buffer.byteLength(file.path) + Buffer.byteLength(file.text);
    return Object.freeze({ path: file.path, text: file.text });
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (bytes > MAX_SNAPSHOT_BYTES || !assets.some(asset => asset.path === ENTRY)) {
    throw new Error('The preview needs a small app with an app/index.html entry.');
  }
  const digest = createHash('sha256').update(JSON.stringify(['coding-preview-v1', ENTRY, assets])).digest('hex');
  return Object.freeze({ entry: ENTRY, digest, assets: Object.freeze(assets) });
}

function pngChunk(type: string, payload: Buffer) {
  const bytes = Buffer.alloc(payload.length + 12);
  bytes.writeUInt32BE(payload.length);
  bytes.write(type, 4, 'ascii');
  payload.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

/** Encode only bounded pixel data. Page-provided bytes, URLs and metadata never become a screenshot. */
function encodePreviewFrame({width,height,rgb}: PreviewFrame) {
  if (!Number.isSafeInteger(width) || width < 1 || width > 640
      || !Number.isSafeInteger(height) || height < 1 || height > 480
      || !Buffer.isBuffer(rgb) || rgb.length !== width * height * 3) {
    throw new Error('The renderer returned an invalid preview frame.');
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Bits per channel.
  header[9] = 2; // RGB without metadata or alpha.
  const rowBytes = width * 3;
  const rows = Buffer.alloc(height * (rowBytes + 1));
  for (let row = 0; row < height; row++) rgb.copy(rows, row * (rowBytes + 1) + 1, row * rowBytes, (row + 1) * rowBytes);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), pngChunk('IHDR',header),
    pngChunk('IDAT',deflateSync(rows)), pngChunk('IEND',Buffer.alloc(0))]);
}

/** Only observed operations on the closed page interface can satisfy a scenario. */
export async function runCodingPreviewSteps(snapshot: PreviewSnapshot, steps: readonly Step[], renderer: CodingPreviewRenderer,
    signal: AbortSignal, checkpoint: () => Promise<void>) {
  await checkpoint();
  signal.throwIfAborted();
  const page = await renderer(snapshot, signal);
  let completedSteps = 0;
  try {
    for (const step of steps) {
      await checkpoint();
      signal.throwIfAborted();
      const passed = step.action === 'click'
        ? await page.click(step.elementId, signal) === true
        : await page.text(step.elementId, signal) === step.text;
      await checkpoint();
      if (!passed) break;
      completedSteps++;
    }
    signal.throwIfAborted();
    const frame = await page.capture?.(signal);
    await checkpoint();
    signal.throwIfAborted();
    return { outcome: completedSteps === steps.length ? 'passed' as const : 'failed' as const, completedSteps,
      ...(frame ? {screenshot:encodePreviewFrame(frame)} : {}) };
  } finally {
    await page.close();
    signal.throwIfAborted();
  }
}
