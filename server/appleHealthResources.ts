import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

export type AppleHealthImportLimits = Readonly<{
  expandedXmlBytes: number;
  xmlTagBytes: number;
  parsedTags: number;
  retainedObjects: number;
  zipEntries: number;
  zipListingBytes: number;
  ecgFiles: number;
  ecgFileBytes: number;
  ecgTotalBytes: number;
  stderrBytes: number;
  importMs: number;
  terminateGraceMs: number;
  killGraceMs: number;
}>;

/** Fixed product bounds. Factory callers may lower them only in isolated tests. */
export const APPLE_HEALTH_IMPORT_LIMITS: AppleHealthImportLimits = Object.freeze({
  expandedXmlBytes: 2 * 1024 * 1024 * 1024,
  xmlTagBytes: 64 * 1024,
  parsedTags: 5_000_000,
  retainedObjects: 1_000_000,
  zipEntries: 20_000,
  zipListingBytes: 8 * 1024 * 1024,
  ecgFiles: 2_000,
  ecgFileBytes: 20 * 1024 * 1024,
  ecgTotalBytes: 256 * 1024 * 1024,
  stderrBytes: 32 * 1024,
  importMs: 20 * 60 * 1000,
  terminateGraceMs: 1_000,
  killGraceMs: 1_000,
});

export type AppleHealthChild = {
  stdout: Readable;
  stderr: Readable;
  pid?: number;
  exitCode: number | null;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
};

export type AppleHealthSpawn = (args: readonly string[]) => AppleHealthChild;

export type AppleHealthChildDiagnostic = {
  args: readonly string[];
  retainedStderrBytes: number;
  discardedStderrBytes: number;
  terminationSignals: readonly NodeJS.Signals[];
  settled: boolean;
};

export type AppleHealthResourceOptions = {
  limits?: Partial<AppleHealthImportLimits>;
  spawnUnzip?: AppleHealthSpawn;
  childDiagnostic?: (diagnostic: AppleHealthChildDiagnostic) => void;
};

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid Apple Health ${name} limit.`);
  return value;
}

export function resolveAppleHealthLimits(overrides: Partial<AppleHealthImportLimits> = {}): AppleHealthImportLimits {
  const merged = { ...APPLE_HEALTH_IMPORT_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(merged)) positiveInteger(value, name);
  return Object.freeze(merged);
}

export class AppleHealthImportBudget {
  readonly limits: AppleHealthImportLimits;
  private readonly deadline: number;

  constructor(limits: AppleHealthImportLimits, now = Date.now(), private readonly checkAdmission?: () => void) {
    this.limits = limits;
    this.deadline = now + limits.importMs;
  }

  remainingMs(): number {
    return Math.max(0, this.deadline - Date.now());
  }

  check(): void {
    this.checkAdmission?.();
    if (this.remainingMs() === 0) throw new Error("Apple Health import exceeded its time limit.");
  }

  async wait<T>(operation: Promise<T>): Promise<T> {
    const remaining = this.remainingMs();
    if (remaining === 0) throw new Error("Apple Health import exceeded its time limit.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Apple Health import exceeded its time limit.")), remaining);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function productionSpawn(args: readonly string[]): AppleHealthChild {
  return spawn("unzip", [...args], { stdio: ["ignore", "pipe", "pipe"] }) as AppleHealthChild;
}

async function drainStderr(stream: Readable, maximum: number) {
  const chunks: Buffer[] = [];
  let retainedBytes = 0;
  let discarded = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const accepted = Math.max(0, Math.min(bytes.length, maximum - retainedBytes));
    if (accepted) chunks.push(bytes.subarray(0, accepted));
    retainedBytes += accepted;
    discarded += bytes.length - accepted;
  }
  return { retained: Buffer.concat(chunks, retainedBytes), discarded };
}

async function waitBounded<T>(operation: Promise<T>, milliseconds: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), milliseconds); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runUnzip<T>(
  args: readonly string[],
  budget: AppleHealthImportBudget,
  consume: (stdout: Readable) => Promise<T>,
  options: AppleHealthResourceOptions,
): Promise<T> {
  const child = (options.spawnUnzip ?? productionSpawn)(args);
  const signals: NodeJS.Signals[] = [];
  let settled = false;
  let spawnError: Error | undefined;
  const settlement = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("error", (error) => {
      spawnError = error;
      if (child.pid === undefined) {
        settled = true;
        resolve({ code: null, signal: null });
      }
    });
    child.once("close", (code, signal) => {
      settled = true;
      resolve({ code, signal });
    });
  });
  const stderr = drainStderr(child.stderr, budget.limits.stderrBytes);
  const consumed = consume(child.stdout);

  const retire = async () => {
    if (settled) return;
    signals.push("SIGTERM");
    child.kill("SIGTERM");
    if (await waitBounded(settlement, budget.limits.terminateGraceMs)) return;
    signals.push("SIGKILL");
    child.kill("SIGKILL");
    if (!await waitBounded(settlement, budget.limits.killGraceMs)) {
      throw new Error("Apple Health unzip termination could not be confirmed.");
    }
  };

  try {
    const [value, exit] = await budget.wait(Promise.all([consumed, settlement]));
    const diagnostic = await stderr;
    if (spawnError) throw new Error("Apple Health unzip could not start.");
    if (exit.code !== 0) throw new Error(`Apple Health unzip failed with exit ${exit.code ?? "unknown"}.`);
    options.childDiagnostic?.({ args, retainedStderrBytes: diagnostic.retained.length, discardedStderrBytes: diagnostic.discarded, terminationSignals: signals, settled });
    return value;
  } catch (error) {
    child.stdout.destroy();
    let retirementError: unknown;
    try { await retire(); } catch (failure) { retirementError = failure; }
    if (retirementError) {
      child.stderr.destroy();
      await Promise.allSettled([stderr, consumed]);
      throw retirementError;
    }
    const [diagnostic] = await Promise.all([stderr, Promise.allSettled([consumed])]);
    options.childDiagnostic?.({ args, retainedStderrBytes: diagnostic.retained.length, discardedStderrBytes: diagnostic.discarded, terminationSignals: signals, settled });
    throw error;
  }
}

async function collectBounded(stream: Readable, maximum: number, message: string, budget: AppleHealthImportBudget): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const iterator = stream[Symbol.asyncIterator]();
  for (;;) {
    const next = await budget.wait(iterator.next());
    if (next.done) break;
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    bytes += chunk.length;
    if (bytes > maximum) throw new Error(message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

export async function listAppleHealthZipEntries(file: string, budget: AppleHealthImportBudget, options: AppleHealthResourceOptions = {}) {
  return runUnzip(["-Z1", file], budget, async (stdout) => {
    const entries: string[] = [];
    const decoder = new StringDecoder("utf8");
    const iterator = stdout[Symbol.asyncIterator]();
    let bytes = 0;
    let carry = "";
    const add = (value: string) => {
      const entry = value.replace(/\r$/, "").trim();
      if (!entry) return;
      entries.push(entry);
      if (entries.length > budget.limits.zipEntries) throw new Error("Apple Health zip contains too many entries.");
    };
    for (;;) {
      const next = await budget.wait(iterator.next());
      if (next.done) break;
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      bytes += chunk.length;
      if (bytes > budget.limits.zipListingBytes) throw new Error("Apple Health zip listing exceeds its byte limit.");
      carry += decoder.write(chunk);
      const lines = carry.split("\n");
      carry = lines.pop() ?? "";
      for (const line of lines) add(line);
    }
    carry += decoder.end();
    add(carry);
    return entries;
  }, options);
}

export async function parseAppleHealthZipXml<T>(
  file: string,
  entry: string,
  budget: AppleHealthImportBudget,
  consume: (stdout: Readable) => Promise<T>,
  options: AppleHealthResourceOptions = {},
) {
  return runUnzip(["-p", file, entry], budget, consume, options);
}

export async function extractAppleHealthZipEntry(
  file: string,
  entry: string,
  maximum: number,
  budget: AppleHealthImportBudget,
  options: AppleHealthResourceOptions = {},
) {
  return runUnzip(["-p", file, entry], budget,
    (stdout) => collectBounded(stdout, maximum, "Apple Health ECG extraction exceeds its byte limit.", budget), options);
}
