import { RELEASE_NODE_SHA256 } from './releaseNodeDigest.js';
import { qualificationConfigurationDirectory } from './qualification.js';
import {parseTreeScope,type RepositoryTreeScope} from '../shared/contracts/scopedAccess.js';
/** Build-only contained RUN. A thin adapter over the qualified D-JOB launch
 * mechanism (native gate → D-JOB watchdog → Seatbelt runner). Custody records
 * live in the Coding task's `build.runs`; Coding's controlled writer publishes
 * them. No C5 store, PE grant, Runtime role or new process manager. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify, isDeepStrictEqual as equal } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sealCodingCheckJob, fileHash, type CheckReceipt, type SealedCheckJob } from './codingCheckRunner.js';
import { DjobFrames, sendDjobFrame } from './codingDjobPipe.js';
import { durableWrite, read } from './lifecycleStoreIO.js';
import { observeWorkspaceIdentities, workspaceKernelAbsent, workspaceRecoveryObserverProfile, workspaceRecoveryProducer } from './codingWorkspaceRecoveryObservation.js';
import { verifyWorkspaceHelper } from './codingWorkspaceWrite.js';
import type { BuildRun, BuildRunResult } from './codingBuild.js';

const exec = promisify(execFile);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const here = path.dirname(fileURLToPath(import.meta.url));

/** The only Node image RUN may execute: the qualified release Node 24.19.0. */
export const BUILD_NODE_SHA256 = RELEASE_NODE_SHA256;
export const BUILD_RUN_PROFILE = 'build-node-run/v1';
export const BUILD_RUN_LIMITS = Object.freeze({ argv: 18, scriptArgs: 16, argBytes: 512,
  snapshotFiles: 2000, snapshotBytes: 16 * 1024 * 1024, snapshotFileBytes: 4 * 1024 * 1024, tailBytes: 2048 });
const SKIPPED_SEGMENTS = new Set(['.git', 'node_modules']);
const TERMINAL: BuildRun['state'][] = ['settled', 'released'];

export class BuildRunRefusal extends Error {
  constructor(code: string, readonly argumentIndex?: number) { super(code); }
}
const refuse = (code: string, argumentIndex?: number): never => { throw new BuildRunRefusal(code, argumentIndex); };
function require(ok: unknown, code: string): asserts ok { if (!ok) throw new Error(code); }

type Identity = { pid: number; sec: number; usec: number };
type Producer = Identity & { pgid: number; incarnation: string };
const same = (a: Identity, b: Identity) => a.pid === b.pid && a.sec === b.sec && a.usec === b.usec;

export function buildRunResolved(run: BuildRun) { return TERMINAL.includes(run.state); }

/** Closed argv grammar. The model never selects the executable, cwd, env,
 * snapshot or profile. Paths are relative files inside approved roots. */
export function parseRunArgv(argv: unknown, allowed: (relative: string) => boolean): string[] {
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > BUILD_RUN_LIMITS.argv) refuse('BUILD_RUN_ARGV');
  const values = argv as unknown[];
  for (const [index, value] of values.entries()) {
    if (typeof value !== 'string' || !value || Buffer.byteLength(value) > BUILD_RUN_LIMITS.argBytes
      || /[\x00-\x1f\x7f]/.test(value)) refuse('BUILD_RUN_ARGV', index);
  }
  const strings = values as string[];
  const file = (value: string, index: number) => {
    if (value.startsWith('-') || value.startsWith('/') || value.includes('\\')
      || value.split('/').some(part => !part || part === '.' || part === '..')
      || !/\.(c|m)?js$/.test(value) || !allowed(value)) refuse('BUILD_RUN_PATH', index);
  };
  if (strings[0] === '--test') {
    if (strings.length < 2 || strings.length > BUILD_RUN_LIMITS.scriptArgs + 1) refuse('BUILD_RUN_ARGV');
    for (let index = 1; index < strings.length; index++) file(strings[index], index);
    return [...strings];
  }
  file(strings[0], 0);
  if (strings.length - 1 > BUILD_RUN_LIMITS.scriptArgs) refuse('BUILD_RUN_ARGV');
  return [...strings];
}

export type BuildRunTools = { node: { path: string; sha256: string }; gate: { path: string; sha256: string };
  helper: { path: string; sha256: string }; watchdog: { path: string; sha256: string }; workParent: string };

async function privateExecutable(file: string) {
  const st = await fs.lstat(file);
  require(path.isAbsolute(file) && st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && (st.mode & 0o111)
    && await fs.realpath(file) === file, 'BUILD_RUN_TOOL_UNSAFE');
}

let cachedTools: { key: string; tools: BuildRunTools } | undefined;
/** Trusted launcher configuration only. Any mismatch makes RUN unavailable;
 * there is never an unsandboxed or alternative-Node fallback. */
export async function resolveBuildRunTools(): Promise<BuildRunTools | null> {
  const node = process.env.ZEROOS_BUILD_NODE_PATH, gate = process.env.ZEROOS_BUILD_GATE_PATH,
    gateSha = process.env.ZEROOS_BUILD_GATE_SHA256;
  if (!node || !gate || !gateSha || !/^[a-f0-9]{64}$/.test(gateSha)) return null;
  try {
    const helper = workspaceRecoveryObserverProfile();
    const key = JSON.stringify([node, gate, gateSha, helper, process.execPath]);
    if (cachedTools?.key === key) return cachedTools.tools;
    for (const file of [node, gate, helper.path]) await privateExecutable(file);
    await verifyWorkspaceHelper(helper);
    require(await fileHash(node) === BUILD_NODE_SHA256, 'BUILD_RUN_NODE');
    // The sealed runner job binds the host executable; it must be the same image.
    require(await fileHash(process.execPath) === BUILD_NODE_SHA256, 'BUILD_RUN_HOST_NODE');
    require(await fileHash(gate) === gateSha, 'BUILD_RUN_GATE');
    const watchdog = path.join(here, 'codingDjobWatchdog.ts');
    const workParent = path.join(qualificationConfigurationDirectory(), 'coding-build-runs');
    await fs.mkdir(workParent, { recursive: true, mode: 0o700 });
    const parent = await fs.lstat(workParent);
    require(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid?.()
      && !(parent.mode & 0o077) && await fs.realpath(workParent) === workParent, 'BUILD_RUN_WORK_PARENT');
    const tools: BuildRunTools = { node: { path: node, sha256: BUILD_NODE_SHA256 }, gate: { path: gate, sha256: gateSha },
      helper, watchdog: { path: watchdog, sha256: await fileHash(watchdog) }, workParent };
    cachedTools = { key, tools };
    return tools;
  } catch {
    return null;
  }
}

/** Copy the approved roots of the live worktree into a private snapshot and
 * prove the source did not change while copying. */
type SnapshotAccess = { checkpoint: () => Promise<void>; allowed: (relative: string) => boolean };

export function buildRunSnapshotDigest(worktree: string, roots: string[], scope: RepositoryTreeScope | undefined,
  managedRootEntry: 'index.html' | undefined, checkpoint: SnapshotAccess['checkpoint'], allowed: SnapshotAccess['allowed']) {
  return snapshotWorktree(worktree, roots, undefined, scope, managedRootEntry, { checkpoint, allowed });
}

async function snapshotWorktree(worktree: string, roots: string[], target: string | undefined,
  scope?: RepositoryTreeScope, managedRootEntry?: 'index.html', access?: SnapshotAccess) {
  const entries: Array<{ relative: string; size: number; sha256: string }> = [];
  const stamps: Array<{ file: string; stamp: string }> = [];
  let absentEntry:string|undefined;
  let bytes = 0;
  const stampOf = (st: import('node:fs').Stats) => JSON.stringify([st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs, st.mode]);
  const directories: string[] = [];
  async function visit(relative: string) {
    if (access && !access.allowed(relative)) return;
    await access?.checkpoint();
    const source = path.join(worktree, relative);
    const exactFile=relative===managedRootEntry;
    const st=await fs.lstat(source).catch(error=>{if(exactFile&&error.code==='ENOENT')return null;throw error;});
    if(!st){absentEntry=source;return;}
    if (st.isSymbolicLink() || (access && await fs.realpath(source) !== source)) refuse('BUILD_RUN_SNAPSHOT_LINK');
    if(exactFile&&!st.isFile())refuse('BUILD_RUN_SNAPSHOT_FILE');
    if (access && directories.length + entries.length >= BUILD_RUN_LIMITS.snapshotFiles) refuse('BUILD_RUN_SNAPSHOT_LIMIT');
    if (st.isDirectory()) {
      if (target) await fs.mkdir(path.join(target, relative), { mode: 0o700 });
      if (access) directories.push(relative);
      for (const name of (await fs.readdir(source)).sort()) {
        if (!SKIPPED_SEGMENTS.has(name)&&(!scope||!['Library'].includes(name)&&!name.startsWith('.')&&!/(?:^|[._-])(?:secret|secrets|credential|credentials|token|tokens|private-key|id_rsa|id_ed25519)(?:[._-]|$)/i.test(name))) await visit(path.join(relative, name));
      }
      stamps.push({ file: source, stamp: stampOf(st) });
      return;
    }
    if (!st.isFile() || st.nlink !== 1 || st.size > BUILD_RUN_LIMITS.snapshotFileBytes) refuse('BUILD_RUN_SNAPSHOT_FILE');
    if (entries.length >= BUILD_RUN_LIMITS.snapshotFiles || (bytes += st.size) > BUILD_RUN_LIMITS.snapshotBytes) refuse('BUILD_RUN_SNAPSHOT_LIMIT');
    const handle = await fs.open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
    let content: Buffer;
    try {
      if (stampOf(await handle.stat()) !== stampOf(st)) refuse('BUILD_RUN_SNAPSHOT_CHANGED');
      content = await handle.readFile();
    } finally { await handle.close(); }
    require(content.length === st.size, 'BUILD_RUN_SNAPSHOT_CHANGED');
    if (target) await fs.writeFile(path.join(target, relative), content, { mode: 0o600, flag: 'wx' });
    entries.push({ relative, size: st.size, sha256: createHash('sha256').update(content).digest('hex') });
    stamps.push({ file: source, stamp: stampOf(st) });
  }
  if (access) {
    await access.checkpoint();
    const root = await fs.lstat(worktree);
    if (!root.isDirectory() || await fs.realpath(worktree) !== worktree) refuse('BUILD_RUN_SNAPSHOT_LINK');
    stamps.push({file:worktree, stamp:stampOf(root)});
  }
  if(scope){parseTreeScope(scope);roots=(await fs.readdir(worktree)).filter(n=>!SKIPPED_SEGMENTS.has(n)&&n!=='Library'&&!n.startsWith('.')&&!/(?:^|[._-])(?:secret|secrets|credential|credentials|token|tokens|private-key|id_rsa|id_ed25519)(?:[._-]|$)/i.test(n));}
  for (const root of [...roots].sort()) {
    const parts = root.split('/');
    if (target) for (let i = 1; i < parts.length; i++) await fs.mkdir(path.join(target, ...parts.slice(0, i)), { recursive: true, mode: 0o700 });
    await visit(root);
  }
  for (const { file, stamp } of stamps) {
    if (stampOf(await fs.lstat(file)) !== stamp) refuse('BUILD_RUN_SNAPSHOT_CHANGED');
  }
  if(absentEntry&&await fs.lstat(absentEntry).catch(error=>{if(error.code==='ENOENT')return null;throw error;}))
    refuse('BUILD_RUN_SNAPSHOT_CHANGED');
  await access?.checkpoint();
  const snapshot = access ? ['build-typescript-inputs/v1', directories, entries] : entries;
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function tail(text: string, limit = BUILD_RUN_LIMITS.tailBytes) {
  const clean = text.replace(/\0/g, '\\0');
  const buffer = Buffer.from(clean, 'utf8');
  if (buffer.length <= limit) return clean;
  let start = buffer.length - limit;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}

/** B4 structured test results. The engine (never the model) adds this pinned
 * reporter to a `--test` RUN and writes its JSON lines to the job's output
 * directory, outside the draft and the snapshot. Spec stays on stdout for the
 * human tail. Results are parsed from that file, so the 2 KiB tail cut never
 * affects counts. A missing end line is 'did-not-complete', never passed. */
export const BUILD_TEST_REPORTER_SHA256 = '014dee3cbcfd8261cf46607c3f88faf31f3c1694f69841b8ea879517eca33580';
export const BUILD_TEST_REPORT_FILE = 'zeroos-test-results.jsonl';
/** Bounded so 40 persisted runs stay well inside the task history budget: a result is at most `resultBytes`. */
export const BUILD_TEST_RESULT_LIMITS = Object.freeze({ reportBytes: 8 * 1024 * 1024, resultBytes: 4096, moreFailures: 20, moreFailureName: 64,
  name: 200, file: 256, message: 640, value: 384,
  /** The pinned reporter clips every field, so a genuine line is a few KiB; a longer line is malformed and is never JSON-parsed. */
  lineBytes: 16 * 1024,
  /** Lines (blank ones included) scanned in one report; beyond this the report is did-not-complete/report_too_large, never passed. */
  lines: 200_000 });
const BUILD_TEST_REPORTER_NAME = 'zeroos-test-reporter.mjs';
const BUILD_TEST_REPORTER_SOURCE = path.join(here, 'codingBuildTestReporter.mjs');
export type BuildTestCounts = { tests: number; passed: number; failed: number; skipped: number; todo: number; cancelled: number };
export type BuildTestFailure = { name: string; file: string | null; line: number | null; failureType: string | null; message: string;
  code: string | null; expected?: string; actual?: string; operator?: string | null };
export type BuildTestResults = { version: 1; commandKey: string; status: 'passed' | 'failed' | 'did-not-complete';
  reason: 'complete' | 'no_end_line' | 'no_report' | 'report_unsafe' | 'report_too_large' | 'run_not_settled' | 'reporter_changed';
  counts: BuildTestCounts; countsFrom: 'summary' | 'lines'; firstFailure: BuildTestFailure | null; moreFailures: string[];
  omittedFailures: number; malformedLines: number; reportBytes: number; reporterSha256: string };

/** Stable key for one command, so reruns of the same argv can fold into one row. */
export function buildTestCommandKey(argv: readonly string[]) {
  return 'cmd_' + createHash('sha256').update(JSON.stringify(['zeroos-build-test-command', 1, argv])).digest('hex').slice(0, 32);
}

/** The staged reporter: its path, the results destination, and the identity of the exact file the pin was checked on. */
export type StagedBuildTestReporter = { reporter: string; destination: string; dev: number; ino: number;
  /** Set by lockBuildRunRuntime: identity of the read-only (0500) runtime directory that holds the reporter. */
  runtime?: { dev: number; ino: number } };

/** Open without following links and check the file the engine staged: same inode, regular, single link, 0400, owned by
 * the engine user, bounded, and bytes equal to the pin. Any difference is BUILD_RUN_REPORTER. */
async function checkStagedReporter(reporter: string, identity?: { dev: number; ino: number }) {
  let handle: import('node:fs/promises').FileHandle;
  try { handle = await fs.open(reporter, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return refuse('BUILD_RUN_REPORTER'); }
  try {
    const st = await handle.stat();
    const uid = process.getuid?.();
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o7777) !== 0o400 || (uid !== undefined && st.uid !== uid) || st.size > 64 * 1024
      || (identity && (st.dev !== identity.dev || st.ino !== identity.ino))) refuse('BUILD_RUN_REPORTER');
    if (createHash('sha256').update(await handle.readFile()).digest('hex') !== BUILD_TEST_REPORTER_SHA256) refuse('BUILD_RUN_REPORTER');
    return { dev: st.dev, ino: st.ino };
  } finally { await handle.close(); }
}

/** Copy the pinned reporter into the job runtime directory. Any byte change refuses RUN. */
export async function stageBuildTestReporter(runtime: string, output: string, source = BUILD_TEST_REPORTER_SOURCE): Promise<StagedBuildTestReporter> {
  if (!path.isAbsolute(runtime) || !path.isAbsolute(output)) refuse('BUILD_RUN_REPORTER');
  const bytes = await fs.readFile(source);
  if (createHash('sha256').update(bytes).digest('hex') !== BUILD_TEST_REPORTER_SHA256) refuse('BUILD_RUN_REPORTER');
  const reporter = path.join(runtime, BUILD_TEST_REPORTER_NAME);
  await fs.writeFile(reporter, bytes, { mode: 0o400, flag: 'wx' });
  const identity = await checkStagedReporter(reporter);
  return { reporter, destination: path.join(output, BUILD_TEST_REPORT_FILE), ...identity };
}

/** Exec-time re-check of a staged reporter (B4 follow-up): `job/runtime` may be sandbox-writable, so a pin checked only
 * at stage time could be swapped before Node loads it. Call immediately before spawn (buildRunVerifiedExecArgv does),
 * and again when reading results (readBuildTestResults with `staged`). Refuses BUILD_RUN_REPORTER on any change,
 * including same bytes in a different file. */
export async function verifyStagedBuildTestReporter(staged: StagedBuildTestReporter) {
  if (!path.isAbsolute(staged.reporter) || !path.isAbsolute(staged.destination) || path.basename(staged.reporter) !== BUILD_TEST_REPORTER_NAME
    || path.basename(staged.destination) !== BUILD_TEST_REPORT_FILE || !Number.isSafeInteger(staged.dev) || !Number.isSafeInteger(staged.ino)) refuse('BUILD_RUN_REPORTER');
  if (staged.runtime) await checkLockedRuntime(path.dirname(staged.reporter), staged.runtime);
  await checkStagedReporter(staged.reporter, staged);
}

/** The locked runtime directory: same inode, a real directory owned by the engine user, mode exactly 0500. */
async function checkLockedRuntime(runtime: string, identity?: { dev: number; ino: number }) {
  let st: import('node:fs').Stats;
  try { st = await fs.lstat(runtime); } catch { return refuse('BUILD_RUN_REPORTER'); }
  const uid = process.getuid?.();
  if (!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o7777) !== 0o500 || (uid !== undefined && st.uid !== uid)
    || (identity && (st.dev !== identity.dev || st.ino !== identity.ino))) refuse('BUILD_RUN_REPORTER');
  return { dev: st.dev, ino: st.ino };
}

/** Reporter TOCTOU (CR LOW, option a): make the staged reporter's directory unwritable before the exec argv is built.
 * Every entry in `job/runtime` loses its write bits (the reporter is already 0400; the 0755 Node copy becomes 0555) and the
 * directory becomes 0500, so the 0400 reporter can no longer be unlinked, renamed over or replaced through the
 * directory. Inside the macOS sandbox the Seatbelt profile already denies file-write* (including mode changes, unlink
 * and rename) outside job/scratch and job/output (codingCheckRunner.ts codingCheckProfile), which is the read-only
 * view; there is no unprivileged per-process read-only mount on macOS. The pin is re-checked AFTER locking, and the
 * returned identity makes every later verifyStagedBuildTestReporter (exec time and post-run) re-check the lock. */
export async function lockBuildRunRuntime(staged: StagedBuildTestReporter): Promise<StagedBuildTestReporter> {
  const runtime = path.dirname(staged.reporter);
  if (!path.isAbsolute(staged.reporter) || path.basename(staged.reporter) !== BUILD_TEST_REPORTER_NAME) refuse('BUILD_RUN_REPORTER');
  const before = await fs.lstat(runtime).catch(() => refuse('BUILD_RUN_REPORTER'));
  if (!before.isDirectory() || before.isSymbolicLink()) refuse('BUILD_RUN_REPORTER');
  for (const entry of await fs.readdir(runtime, { withFileTypes: true })) {
    if (!entry.isFile()) refuse('BUILD_RUN_REPORTER');
    const file = path.join(runtime, entry.name), st = await fs.lstat(file);
    if (!st.isFile() || st.nlink !== 1) refuse('BUILD_RUN_REPORTER');
    await fs.chmod(file, st.mode & 0o555 & 0o7777);
  }
  await fs.chmod(runtime, 0o500);
  const locked = { ...staged, runtime: await checkLockedRuntime(runtime, before) };
  // Re-check after locking: the bytes Node will load are the pinned bytes in the locked directory.
  await verifyStagedBuildTestReporter(locked);
  return locked;
}

/** The executed argv: model argv (already closed by parseRunArgv) plus engine-only reporter flags for `--test`.
 * Not exported (CR LOW): callers must use buildRunVerifiedExecArgv, which re-checks the staged pin first. */
function buildRunExecArgv(argv: readonly string[], staged: { reporter: string; destination: string }, coordinatorReport = false): string[] {
  if (argv[0] !== '--test') return [...argv];
  if (!path.isAbsolute(staged.reporter) || !path.isAbsolute(staged.destination)) refuse('BUILD_RUN_REPORTER');
  if (coordinatorReport) {
    return ['--test-isolation=process', '--test-reporter=spec', '--test-reporter-destination=stderr',
      '--test-reporter=' + pathToFileURL(staged.reporter).href, '--test-reporter-destination=stdout', ...argv];
  }
  return ['--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=' + pathToFileURL(staged.reporter).href, '--test-reporter-destination=' + staged.destination, ...argv];
}

/** buildRunExecArgv after the exec-time pin re-check. The form wiring should use. */
export async function buildRunVerifiedExecArgv(argv: readonly string[], staged: StagedBuildTestReporter, coordinatorReport = false): Promise<string[]> {
  if (argv[0] === '--test') await verifyStagedBuildTestReporter(staged);
  return buildRunExecArgv(argv, staged, coordinatorReport);
}

const clip = (value: unknown, limit: number) => {
  const text = String(value).replace(/\0/g, '\\0'), buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= limit) return text;
  let end = limit;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString('utf8') + '…';
};
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const reportFile = (value: unknown) => {
  if (typeof value !== 'string' || !value) return null;
  const relative = value.split('/').some(part => part === '..') || path.isAbsolute(value) ? path.basename(value) : value;
  return clip(relative, BUILD_TEST_RESULT_LIMITS.file);
};

/** Incremental reporter-line scanner (B4 wiring): fed whole lines or chunks, it keeps at most one line of at most
 * `lineBytes` in memory. Longer lines are counted malformed and never decoded or parsed; more than `lines` lines is
 * did-not-complete/report_too_large. Cancelled tests are counted, never named. */
class BuildTestReportScanner {
  constructor(private readonly requiredTestFile?: string, private readonly registeredTestsOnly = false) {}
  private tally: BuildTestCounts = { tests: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0 };
  private end: { counts: BuildTestCounts; success: boolean } | null = null;
  private malformedLines = 0; private omittedFailures = 0; private lines = 0; private tooManyLines = false;
  private firstFailure: BuildTestFailure | null = null;
  private moreFailures: string[] = [];
  private carry: Buffer[] = []; private carryBytes = 0; private overlong = false;
  get full() { return this.tooManyLines; }
  /** Feed raw bytes; lines end at 0x0a. */
  push(chunk: Buffer) {
    for (let start = 0; start < chunk.length && !this.tooManyLines;) {
      const newline = chunk.indexOf(0x0a, start), stop = newline === -1 ? chunk.length : newline;
      if (!this.overlong) {
        if (this.carryBytes + (stop - start) > BUILD_TEST_RESULT_LIMITS.lineBytes) { this.overlong = true; this.carry = []; this.carryBytes = 0; }
        // Copy: the caller may reuse its chunk buffer for the next read.
        else if (stop > start) { this.carry.push(Buffer.from(chunk.subarray(start, stop))); this.carryBytes += stop - start; }
      }
      if (newline === -1) return;
      this.finishLine();
      start = newline + 1;
    }
  }
  /** End of input: a last line without a newline still counts. */
  close() { if (!this.tooManyLines && (this.carryBytes || this.overlong)) this.finishLine(); }
  private finishLine() {
    const overlong = this.overlong, raw = overlong ? '' : Buffer.concat(this.carry, this.carryBytes).toString('utf8');
    this.carry = []; this.carryBytes = 0; this.overlong = false;
    if (++this.lines > BUILD_TEST_RESULT_LIMITS.lines) { this.tooManyLines = true; return; }
    if (overlong) { this.malformedLines++; return; }
    this.line(raw);
  }
  private line(raw: string) {
    if (!raw.trim()) return;
    if ((this.requiredTestFile || this.registeredTestsOnly) && this.end) { this.malformedLines++; return; }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { this.malformedLines++; return; }
    if (!isObject(value)) { this.malformedLines++; return; }
    if (value.k === 'end') {
      const c = isObject(value.counts) ? value.counts : {};
      const counts = { tests: count(c.tests), passed: count(c.passed), failed: count(c.failed), skipped: count(c.skipped), todo: count(c.todo), cancelled: count(c.cancelled) };
      if (Object.values(counts).some(v => v === null) || typeof value.success !== 'boolean') { this.malformedLines++; return; }
      if (this.registeredTestsOnly) {
        const passed = count(value.registeredPassed);
        if (passed === null || passed > counts.passed! || counts.passed! > counts.tests!) { this.malformedLines++; return; }
        counts.tests = counts.tests! - (counts.passed! - passed);
        counts.passed = passed;
      }
      this.end = { counts: counts as BuildTestCounts, success: value.success };
      return;
    }
    if (value.k !== 'test' || typeof value.name !== 'string' || !['pass', 'fail', 'skip', 'todo', 'cancelled'].includes(value.r as string)) { this.malformedLines++; return; }
    if (value.suite !== true) {
      // An empty Node test module also produces a passing file-wrapper event.
      if (this.requiredTestFile && (value.file !== this.requiredTestFile || !value.name.trim()
        || path.basename(value.name) === this.requiredTestFile || !Number.isSafeInteger(value.line) || Number(value.line) < 1)) {
        this.malformedLines++; return;
      }
      this.tally.tests++;
      this.tally[({ pass: 'passed', fail: 'failed', skip: 'skipped', todo: 'todo', cancelled: 'cancelled' } as const)[value.r as 'pass']]++;
    }
    // Cancelled tests are counted, not named: they must not crowd real failure names out of moreFailures.
    if (value.r !== 'fail') return;
    const name = clip(value.name, BUILD_TEST_RESULT_LIMITS.name);
    if (!this.firstFailure) {
      const e = isObject(value.error) ? value.error : {};
      const str = (v: unknown, limit: number) => typeof v === 'string' ? clip(v, limit) : null;
      this.firstFailure = { name, file: reportFile(value.file), line: count(value.line), failureType: str(e.failureType, 64),
        message: str(e.message, BUILD_TEST_RESULT_LIMITS.message) ?? '', code: str(e.code, 64),
        ...(typeof e.expected === 'string' || typeof e.actual === 'string' ? { expected: str(e.expected, BUILD_TEST_RESULT_LIMITS.value) ?? '',
          actual: str(e.actual, BUILD_TEST_RESULT_LIMITS.value) ?? '', operator: str(e.operator, 64) } : {}) };
    } else if (this.moreFailures.length < BUILD_TEST_RESULT_LIMITS.moreFailures) this.moreFailures.push(clip(value.name, BUILD_TEST_RESULT_LIMITS.moreFailureName));
    else this.omittedFailures++;
  }
  result(options: { argv: readonly string[]; runStatus?: BuildRunResult['status'] }, reportBytes: number): BuildTestResults {
    const end = this.tooManyLines ? null : this.end;
    const settled = options.runStatus === undefined || options.runStatus === 'passed' || options.runStatus === 'failed';
    if (this.requiredTestFile && end && (this.malformedLines || !this.tally.tests
      || !equal(this.tally, end.counts) || end.success !== (options.runStatus === 'passed'))) {
      return { ...parseBuildTestReport('', options), status:'did-not-complete', reason:'report_unsafe', reportBytes };
    }
    if (this.registeredTestsOnly && this.malformedLines)
      return { ...parseBuildTestReport('', options), status:'did-not-complete', reason:'report_unsafe', reportBytes };
    const counts = end ? end.counts : this.tally;
    const passed = !!end && settled && end.success && counts.failed === 0 && counts.cancelled === 0 && options.runStatus !== 'failed';
    return boundBuildTestResults({ version: 1, commandKey: buildTestCommandKey(options.argv),
      status: !end || !settled ? 'did-not-complete' : passed ? 'passed' : 'failed',
      reason: !settled ? 'run_not_settled' : this.tooManyLines ? 'report_too_large' : end ? 'complete' : 'no_end_line',
      counts: { ...counts }, countsFrom: end ? 'summary' : 'lines', firstFailure: this.firstFailure, moreFailures: [...this.moreFailures],
      omittedFailures: this.omittedFailures, malformedLines: this.malformedLines, reportBytes, reporterSha256: BUILD_TEST_REPORTER_SHA256 });
  }
}

/** CR MED-1: the persisted record is capped by its *serialized* size (JSON escaping inflates control characters 6x
 * and quotes/backslashes 2x). Shrinks in a fixed order until it fits and never throws: moreFailures names (counted
 * into omittedFailures), then expected/actual/operator, then message and name, then file/code/failureType. If it
 * still does not fit, the record becomes did-not-complete/report_unsafe with no names. */
const serializedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const shortenText = (text: string) => { const cps = [...text]; return cps.length <= 1 ? '' : cps.slice(0, Math.floor((cps.length - 1) * 3 / 4)).join('') + '…'; };
export function unsafeBuildTestResults(tests: BuildTestResults): BuildTestResults {
  return { ...tests, status: 'did-not-complete', reason: 'report_unsafe', counts: { ...tests.counts }, firstFailure: null, moreFailures: [], omittedFailures: 0 };
}
export function boundBuildTestResults(tests: BuildTestResults, limit: number = BUILD_TEST_RESULT_LIMITS.resultBytes): BuildTestResults {
  const t: BuildTestResults = { ...tests, counts: { ...tests.counts }, moreFailures: [...tests.moreFailures], firstFailure: tests.firstFailure ? { ...tests.firstFailure } : null };
  const fits = () => serializedBytes(t) <= limit;
  while (!fits() && t.moreFailures.length) { t.moreFailures.pop(); t.omittedFailures++; }
  const f = t.firstFailure;
  if (f && !fits()) { delete f.expected; delete f.actual; delete f.operator; }
  for (const key of ['message', 'name'] as const) while (f && !fits() && f[key]) f[key] = shortenText(f[key]);
  for (const key of ['file', 'code', 'failureType'] as const) if (f && !fits()) f[key] = null;
  // The fallback has no free text, so it is a few hundred bytes whatever the input.
  return fits() ? t : unsafeBuildTestResults(tests);
}

/** CR MED-1 defence in depth: if the store refuses the run record because of its tests (BUILD_RUN_TESTS), record it
 * again with tests did-not-complete/report_unsafe, so the settled receipt (and later cleanup) is never lost. */
export async function recordBuildRunWithTests(record: (run: BuildRun) => Promise<void>, next: BuildRun): Promise<void> {
  const tests = next.result?.tests;
  if (!tests || !next.result) return record(next);
  try { await record(next); } catch (error) {
    if (!(error instanceof Error) || error.message !== 'BUILD_RUN_TESTS') throw error;
    await record({ ...next, result: { ...next.result, tests: unsafeBuildTestResults(tests) } });
  }
}

/** Pure parser for the reporter's JSON lines. Malformed lines are tolerated and counted. */
export function parseBuildTestReport(text: string | Buffer, options: { argv: readonly string[]; runStatus?: BuildRunResult['status']; reportBytes?: number }): BuildTestResults {
  const bytes = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
  const scanner = new BuildTestReportScanner();
  scanner.push(bytes); scanner.close();
  return scanner.result(options, options.reportBytes ?? bytes.length);
}

// The watchdog captures this stream from the pinned Node coordinator. Worker
// stdout/stderr events are handled by the separate spec reporter. No project
// file, stdout text emitted by a test, or unterminated report supplies counts.
async function readCoordinatorTestResults(receipt: CheckReceipt, argv: string[], staged: StagedBuildTestReporter, registeredTestsOnly: boolean) {
  await verifyStagedBuildTestReporter(staged);
  const empty = (reason:BuildTestResults['reason']):BuildTestResults => ({
    ...parseBuildTestReport('', {argv}), status:'did-not-complete', reason,
  });
  if (receipt.settlement !== 'confirmed_foreground' || !['passed','failed'].includes(receipt.status)
    || receipt.exitCode !== (receipt.status === 'passed' ? 0 : 1)) return empty('run_not_settled');
  const stream = receipt.stdout;
  if (stream.omittedBytes || stream.retainedBytes !== stream.bytes) return empty('report_too_large');
  const bytes = Buffer.from(stream.text);
  if (bytes.length !== stream.bytes || createHash('sha256').update(bytes).digest('hex') !== stream.sha256)
    return empty('report_unsafe');
  const scanner = registeredTestsOnly ? new BuildTestReportScanner(undefined, true) : new BuildTestReportScanner('test.test.mjs');
  scanner.push(bytes); scanner.close();
  return scanner.result({argv,runStatus:receipt.status}, bytes.length);
}

/** Read chunk for the streamed report scan; peak memory is one chunk plus one bounded line. */
export const BUILD_TEST_REPORT_CHUNK = 64 * 1024;

/** Read the reporter file from the job output directory: regular, unlinked-elsewhere, bounded, no symlinks.
 * Streamed in `BUILD_TEST_REPORT_CHUNK` reads (never the whole 8 MiB at once); stops at the line cap. */
export async function readBuildTestResults(file: string, argv: readonly string[], runStatus?: BuildRunResult['status'],
  staged?: StagedBuildTestReporter): Promise<BuildTestResults> {
  const empty = (reason: BuildTestResults['reason'], reportBytes = 0): BuildTestResults =>
    ({ ...parseBuildTestReport('', { argv, runStatus, reportBytes }), status: 'did-not-complete', reason });
  if (!path.isAbsolute(file)) refuse('BUILD_RUN_REPORTER');
  // Post-run re-check: a reporter changed during the run makes its report untrustworthy, whatever it says.
  if (staged) {
    try { await verifyStagedBuildTestReporter(staged); } catch (error) {
      if (error instanceof BuildRunRefusal) return empty('reporter_changed');
      throw error;
    }
  }
  let handle: import('node:fs/promises').FileHandle;
  try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (error) {
    return empty((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no_report' : 'report_unsafe');
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.nlink !== 1) return empty('report_unsafe');
    if (st.size > BUILD_TEST_RESULT_LIMITS.reportBytes) return empty('report_too_large', st.size);
    const scanner = new BuildTestReportScanner();
    const chunk = Buffer.alloc(BUILD_TEST_REPORT_CHUNK);
    let read = 0;
    // Never read past the size checked above, even if the file grows meanwhile.
    while (read < st.size && !scanner.full) {
      const got = await handle.read(chunk, 0, Math.min(chunk.length, st.size - read), read);
      if (!got.bytesRead) break;
      read += got.bytesRead;
      scanner.push(chunk.subarray(0, got.bytesRead));
    }
    scanner.close();
    return scanner.result({ argv, runStatus }, scanner.full ? st.size : read);
  } finally { await handle.close(); }
}

function resultFrom(receipt: CheckReceipt): BuildRunResult {
  return { status: receipt.status, settlement: receipt.settlement, exitCode: receipt.exitCode, exitSignal: receipt.exitSignal,
    durationMs: receipt.durationMs, stdout: tail(receipt.stdout.text), stderr: tail(receipt.stderr.text),
    receiptSha: createHash('sha256').update(JSON.stringify(receipt)).digest('hex') };
}

/** Trusted qualification seam: tests may observe/interrupt after a durable
 * record. Not reachable from routes, models or persisted data. */
export const buildRunTestHooks: { afterRecord?: (run: BuildRun) => void | Promise<void> } = {};

export type ExecuteBuildRunInput = { taskId: string; worktree: string; roots: string[]; scope?:RepositoryTreeScope; argv: string[];
  managedRootEntry?:'index.html';
  /** Official Node-test benchmark requires a registered case, using the sealed coordinator stream. */
  registeredTestsOnly?: boolean;
  typeScriptCheck?: SnapshotAccess & {kind:'typescript'|'react-test'; expectedSnapshotSha:string; changedTypeScriptPaths:readonly string[]};
  tools: BuildRunTools; signal: AbortSignal; record: (run: BuildRun) => Promise<void>;
  /** Trusted callers may only lower the runner's fixed ceilings. */
  limits?: { wallMs?: number } };

let inFlight = false;
export async function executeBuildRun(input: ExecuteBuildRunInput): Promise<BuildRun> {
  // One live RUN per process; the durable global block covers other incarnations.
  if (inFlight) throw new BuildRunRefusal('BUILD_RUN_BLOCKED');
  inFlight = true;
  try { return await executeOwnedRun(input); } finally { inFlight = false; }
}

async function executeOwnedRun(input: ExecuteBuildRunInput): Promise<BuildRun> {
  const { tools, typeScriptCheck } = input;
  if (typeScriptCheck) {
    const expected = typeScriptCheck.kind === 'typescript' ? ['tsc', '--noEmit'] : ['--test', 'test.test.mjs'];
    require(['typescript', 'react-test'].includes(typeScriptCheck.kind) && equal(input.argv, expected)
      && /^[a-f0-9]{64}$/.test(typeScriptCheck.expectedSnapshotSha), 'BUILD_RUN_TYPESCRIPT_RECIPE');
  }
  const checkpoint = async () => {
    input.signal.throwIfAborted();
    await typeScriptCheck?.checkpoint();
    input.signal.throwIfAborted();
  };
  const observer = tools.helper;
  const producer: Producer = await workspaceRecoveryProducer();
  const id = 'br_' + randomUUID();
  const bundle = path.join(tools.workParent, id);
  let run: BuildRun = { id, argv: [...input.argv], state: 'claimed', at: Date.now(),
    producer: { pid: producer.pid, sec: producer.sec, usec: producer.usec, pgid: producer.pgid, incarnation: producer.incarnation },
    bundle };
  const record = async (next: BuildRun) => { await input.record(next); run = next; await buildRunTestHooks.afterRecord?.(next); };

  let child: ChildProcessWithoutNullStreams | undefined;
  let bootstrap: Identity | undefined;
  let privateGroup: number | undefined;
  let runSent = false;
  let stagingDirectory: import('node:fs/promises').FileHandle | undefined;

  async function observe(identity: Identity, group: number) {
    const sample = await observeWorkspaceIdentities(observer, group, [identity.pid]);
    const got = sample.identities.find(p => p.pid === identity.pid);
    require(got && same(got, identity) && got.group === group && got.status !== 5, 'BUILD_RUN_NATIVE_IDENTITY');
  }
  async function retirement() {
    if (!child?.pid) return true;
    if (!bootstrap) {
      for (let n = 0; n < 40; n++) {
        const sample = await observeWorkspaceIdentities(observer, producer.pgid, [child.pid]);
        if ((child.exitCode !== null || child.signalCode !== null) && workspaceKernelAbsent(child.pid)
          && !sample.identities.some(p => p.pid === child!.pid)) {
          const second = await observeWorkspaceIdentities(observer, producer.pgid, [child.pid]);
          if (workspaceKernelAbsent(child.pid) && !second.identities.some(p => p.pid === child!.pid)) return true;
        }
        await pause(25);
      }
      return false;
    }
    const known = bootstrap;
    const group = privateGroup ?? producer.pgid;
    const quiet = async () => {
      const sample = await observeWorkspaceIdentities(observer, group, [known.pid]);
      const live = sample.identities.some(p => same(p, known) && p.status !== 5);
      const members = privateGroup ? sample.members.filter(p => p.pid !== sample.observerPid && p.status !== 5) : [];
      return !live && !members.length;
    };
    for (let n = 0; n < 80; n++) {
      if ((child.exitCode !== null || child.signalCode !== null) && await quiet() && await quiet()) return true;
      await pause(25);
    }
    return false;
  }
  async function cancelOwned() {
    child?.stdin.end();
    if (bootstrap) {
      const known = bootstrap;
      for (const signal of [15, 9]) {
        try {
          const sample = await observeWorkspaceIdentities(observer, privateGroup ?? producer.pgid, [known.pid]);
          const got = sample.identities.find(p => same(p, known) && p.status !== 5);
          if (!got) break;
          await verifyWorkspaceHelper(observer);
          await exec(observer.path, ['signal', String(known.pid), String(known.sec), String(known.usec), String(signal)],
            { timeout: 1000, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
          await pause(signal === 15 ? 2000 : 200);
        } catch {
          return false;
        }
      }
    }
    return retirement();
  }

  // Durable launch claim before any process can exist.
  await record(run);
  try {
    input.signal.throwIfAborted();
    const job = path.join(bundle, 'job'), control = path.join(bundle, 'control');
    const parts = { candidate: path.join(job, 'candidate'), dependencies: path.join(job, 'node_modules'),
      runtime: path.join(job, 'runtime'), scratch: path.join(job, 'scratch'), output: path.join(job, 'output') };
    await fs.mkdir(bundle, { mode: 0o700 });
    if (typeScriptCheck) {
      stagingDirectory = await fs.open(bundle, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    }
    for (const dir of [job, control, ...Object.values(parts)]) await fs.mkdir(dir, { mode: 0o700 });
    const snapshotSha = await snapshotWorktree(input.worktree, input.roots, parts.candidate, input.scope,
      input.managedRootEntry, typeScriptCheck && {checkpoint, allowed:typeScriptCheck.allowed});
    if (typeScriptCheck && snapshotSha !== typeScriptCheck.expectedSnapshotSha) refuse('BUILD_RUN_SNAPSHOT_CHANGED');
    const recipe = typeScriptCheck
      ? await (await import('./codingBuildTypeScriptTools.js')).stageBuildTypeScriptCheck(
        typeScriptCheck.kind, parts, input.signal, checkpoint, typeScriptCheck.changedTypeScriptPaths)
      : {argv:input.argv, profileId:BUILD_RUN_PROFILE};
    const executable = path.join(parts.runtime, 'node');
    await fs.copyFile(tools.node.path, executable);
    await fs.chmod(executable, 0o755);
    // B4: engine-only structured test results for `--test` RUNs (pinned reporter; refuses on mismatch).
    // Staged, then the runtime directory is locked read-only and the pin re-checked after locking.
    const staged = input.argv[0] === '--test' ? await lockBuildRunRuntime(await stageBuildTestReporter(parts.runtime, parts.output)) : null;
    const registeredTestsOnly = !!staged && !typeScriptCheck && input.registeredTestsOnly === true;
    const coordinatorReport = registeredTestsOnly || typeScriptCheck?.kind === 'react-test';
    const sealed: SealedCheckJob = await sealCodingCheckJob({ version: 1, jobId: id, profileId: recipe.profileId,
      draftDigest: snapshotSha, jobRoot: job, ...parts, control, executable, helper: observer.path, argv: staged ? await buildRunVerifiedExecArgv(recipe.argv, staged, coordinatorReport) : recipe.argv,
      ...(input.limits?.wallMs ? { limits: { wallMs: input.limits.wallMs } } : {}) });
    require(sealed.inputs.executable === BUILD_NODE_SHA256 && sealed.inputs.hostExecutable === BUILD_NODE_SHA256, 'BUILD_RUN_NODE');
    const sourceSha = createHash('sha256').update(JSON.stringify(['zeroos-build-run', 1, id, input.taskId, snapshotSha, sealed.jobSha256])).digest('hex');
    const releaseId = 'rl_' + randomUUID();
    const bind = { stage: 'BIND_GROUP', jobId: id, sourceSha };
    const execFrame = { stage: 'EXEC_WATCHDOG', jobId: id, sourceSha };
    const runFrame = { stage: 'RUN', jobId: id, releaseId, sourceSha, snapshotSha };
    const configFile = path.join(control, 'djob-config.json');
    await durableWrite(control, 'djob-config.json', JSON.stringify({ jobId: id, sourceSha, nodeSha: BUILD_NODE_SHA256,
      watchdogSha: tools.watchdog.sha256, job: sealed, run: runFrame }));
    require(await fileHash(tools.watchdog.path) === tools.watchdog.sha256 && await fileHash(tools.gate.path) === tools.gate.sha256, 'BUILD_RUN_TOOL_CHANGED');
    input.signal.throwIfAborted();
    // Exec-time re-check: the lock and the pinned reporter bytes are unchanged right before the gate starts.
    if (staged) await verifyStagedBuildTestReporter(staged);

    await checkpoint();
    child = spawn(tools.gate.path, [id, sourceSha, JSON.stringify(bind), JSON.stringify(execFrame), executable, tools.watchdog.path, configFile],
      { detached: false, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
    child.stdin.on('error', () => {});
    child.stderr.on('data', () => {});
    child.on('error', () => {});
    const pipe = new DjobFrames(child.stdout);
    const onStop = () => { if (child && !pipe.ended) void sendDjobFrame(child.stdin, { stage: 'STOP', jobId: id, sourceSha }).catch(() => {}); };
    input.signal.addEventListener('abort', onStop, { once: true });
    let monitoring = false, authorityLost = false;
    let monitor: Promise<void> | undefined;
    const watchGrant = async () => {
      while (monitoring && !authorityLost) {
        await pause(100);
        if (!monitoring) break;
        try { await checkpoint(); }
        catch { authorityLost = true; if (monitoring) onStop(); }
      }
    };
    try {
      const b = await pipe.next();
      require(b.stage === 'BOOTSTRAP' && b.jobId === id && b.sourceSha === sourceSha && b.pid === child.pid
        && b.ppid === process.pid && b.group === producer.pgid, 'BUILD_RUN_BOOTSTRAP');
      const identity = { pid: Number(b.pid), sec: Number(b.sec), usec: Number(b.usec) };
      await observe(identity, producer.pgid);
      bootstrap = identity;
      await record({ ...run, state: 'bootstrap_bound', bootstrap: identity });
      input.signal.throwIfAborted();
      await sendDjobFrame(child.stdin, bind);

      const g = await pipe.next();
      require(g.stage === 'GROUP' && g.jobId === id && g.sourceSha === sourceSha && same(g as unknown as Identity, identity)
        && g.group === identity.pid, 'BUILD_RUN_GROUP');
      await observe(identity, identity.pid);
      privateGroup = identity.pid;
      await record({ ...run, state: 'group_bound', group: identity.pid });
      input.signal.throwIfAborted();
      await sendDjobFrame(child.stdin, execFrame);

      const ready = await pipe.next();
      require(ready.stage === 'READY' && ready.jobId === id && ready.sourceSha === sourceSha && same(ready as unknown as Identity, identity)
        && ready.group === identity.pid && ready.nodeSha === BUILD_NODE_SHA256 && ready.watchdogSha === tools.watchdog.sha256, 'BUILD_RUN_READY');
      await observe(identity, identity.pid);
      await record({ ...run, state: 'running' });
      await checkpoint();
      runSent = true;
      await sendDjobFrame(child.stdin, runFrame);
      const accepted = await pipe.next();
      require(accepted.stage === 'RUN_ACCEPTED' && accepted.jobId === id && accepted.releaseId === releaseId, 'BUILD_RUN_ACCEPTED');
      if (typeScriptCheck) { monitoring = true; monitor = watchGrant(); }
      let done;
      do { done = await pipe.next(95000); } while (done.stage === 'PROJECT_EXEC');
      require(done.stage === 'RESULT' && done.jobId === id && done.releaseId === releaseId, 'BUILD_RUN_RESULT');
      const bytes = await read(control, 'djob-result.json');
      require(bytes !== null && Buffer.byteLength(bytes) <= 262144, 'BUILD_RUN_PRIVATE_RESULT');
      const evidence = JSON.parse(bytes) as { kind: string; version: number; jobId: string; sourceSha: string; run: unknown; custody: unknown; receipt: CheckReceipt };
      require(evidence.kind === 'private-check-result' && evidence.version === 1 && evidence.jobId === id && evidence.sourceSha === sourceSha
        && equal(evidence.run, runFrame) && equal(evidence.custody, { ...identity, pgid: identity.pid }), 'BUILD_RUN_RESULT_BINDING');
      const receipt = evidence.receipt;
      require(receipt.version === 1 && receipt.binding.jobSha256 === sealed.jobSha256, 'BUILD_RUN_RESULT_JOB');
      const retired = await retirement();
      const known = retired && receipt.settlement !== 'unknown' && receipt.status !== 'unknown';
      // A results read fault never loses the receipt: it is did-not-complete, never passed.
      monitoring = false;
      await monitor;
      if (typeScriptCheck) {
        try { await checkpoint(); } catch { authorityLost = true; }
      }
      const tests = staged && !authorityLost ? await (coordinatorReport
        ? readCoordinatorTestResults(receipt, input.argv, staged, registeredTestsOnly)
        : readBuildTestResults(staged.destination, input.argv, receipt.status, staged))
        .catch((): BuildTestResults => ({ ...parseBuildTestReport('', { argv: input.argv, runStatus: receipt.status }), status: 'did-not-complete', reason: 'report_unsafe' })) : undefined;
      const result = resultFrom(receipt);
      if (coordinatorReport) {
        // The raw stdout receipt contains the machine report. Display the spec output.
        result.stdout = result.stderr;
        result.stderr = '';
      }
      if (typeScriptCheck) {
        try { await checkpoint(); } catch { authorityLost = true; }
      }
      if (authorityLost) {
        result.stdout = '';
        result.stderr = 'Check result withheld because task authorization ended.';
        if (known && result.status === 'passed') result.status = 'unavailable';
      } else if (tests) result.tests = boundBuildTestResults(tests);
      await recordBuildRunWithTests(record, { ...run, state: known ? 'settled' : 'unknown', result, settledAt: Date.now() });
    } finally {
      monitoring = false;
      await monitor;
      input.signal.removeEventListener('abort', onStop);
    }
  } catch (error) {
    const retired = await cancelOwned().catch(() => false);
    const reason = error instanceof BuildRunRefusal ? error.message : (error instanceof Error ? error.message : String(error)).slice(0, 200);
    try {
      if (!runSent && retired) {
        await record({ ...run, state: 'settled', settledAt: Date.now(), result: { status: 'not_started', settlement: 'not_started',
          exitCode: null, exitSignal: null, durationMs: 0, stdout: '', stderr: tail(reason) } });
      } else {
        await record({ ...run, state: 'unknown', settledAt: Date.now(), ...(run.result ? {} : { result: { status: 'unknown',
          settlement: 'unknown', exitCode: null, exitSignal: null, durationMs: 0, stdout: '', stderr: tail(reason) } }) });
      }
    } catch (writeError) {
      await stagingDirectory?.close();
      throw writeError;
    }
  }
  try {
    if (run.state === 'settled') await record(await cleanupRunBundle(run, input.taskId, child ? undefined : stagingDirectory));
    return run;
  } finally { await stagingDirectory?.close(); }
}

/** Positive observation only (the D-JOB retirement predicate). Never signals,
 * never replays and never upgrades an unknown result. Runs still owned by this
 * process's live executor are left untouched. */
export async function releaseBuildRun(run: BuildRun): Promise<BuildRun> {
  if (buildRunResolved(run)) return run;
  const current = await workspaceRecoveryProducer();
  if (run.state !== 'unknown' && run.producer.incarnation === current.incarnation) return run;
  const observer = workspaceRecoveryObserverProfile();
  const notLive = async (identity: Identity, group: number) => {
    const sample = await observeWorkspaceIdentities(observer, group, [identity.pid]);
    const got = sample.identities.find(p => p.pid === identity.pid);
    return { sample, retired: got ? !same(got, identity) || got.status === 5 : workspaceKernelAbsent(identity.pid) };
  };
  let proven = false;
  try {
    for (let pass = 0; pass < 2; pass++) {
      let ok: boolean;
      if (run.bootstrap && run.group) {
        const { sample, retired } = await notLive(run.bootstrap, run.group);
        ok = retired && !sample.members.some(p => p.pid !== sample.observerPid && p.status !== 5);
      } else if (run.bootstrap) {
        ok = (await notLive(run.bootstrap, run.producer.pgid)).retired;
      } else {
        const { sample, retired } = await notLive(run.producer, run.producer.pgid);
        ok = retired && !sample.members.some(p => p.pid !== sample.observerPid && p.status !== 5
          && !(same(p, current) && p.group === current.pgid));
      }
      if (!ok) break;
      proven = pass === 1;
    }
  } catch {
    proven = false;
  }
  const result = run.result ?? { status: 'unknown', settlement: 'unknown', exitCode: null, exitSignal: null, durationMs: 0, stdout: '', stderr: '' };
  if (proven) return { ...run, state: 'released', result, releasedAt: Date.now() };
  return run.state === 'unknown' ? run : { ...run, state: 'unknown', result };
}

/** Explicit Owner action after Coding has fenced the task. The native helper
 * rechecks the saved kernel start identity immediately before each signal. */
export async function stopOwnedBuildRun(run: BuildRun): Promise<BuildRun> {
  if (inFlight) throw new BuildRunRefusal('BUILD_RUN_EXECUTOR_LIVE');
  if (buildRunResolved(run)) return run;
  if (!run.bootstrap) throw new BuildRunRefusal('BUILD_RUN_BOOTSTRAP_IDENTITY_UNAVAILABLE');
  const observer = workspaceRecoveryObserverProfile(), identity = run.bootstrap;
  for (const signal of [15, 9]) {
    const sample = await observeWorkspaceIdentities(observer, run.group ?? run.producer.pgid, [identity.pid]);
    const got = sample.identities.find(p => p.pid === identity.pid);
    if (!got || !same(got, identity) || got.status === 5) break;
    require(got.group === (run.group ?? run.producer.pgid), 'BUILD_RUN_GROUP_CHANGED');
    await verifyWorkspaceHelper(observer);
    await exec(observer.path, ['signal', String(identity.pid), String(identity.sec), String(identity.usec), String(signal)],
      { timeout: 1000, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
    await pause(signal === 15 ? 2000 : 200);
  }
  // Never upgrade the historical receipt; only positive observation releases.
  return releaseBuildRun({ ...run, state: 'unknown' });
}

/** Delete only a verified task-bound private bundle after positive settlement.
 * A bounded no-follow inventory precedes effects; each identity is rechecked
 * before unlink/rmdir. Missing or partial bindings remain observable refusals. */
export function cleanupReleasedBuildRun(run: BuildRun, taskId: string): Promise<BuildRun> {
  return cleanupRunBundle(run, taskId);
}

async function cleanupRunBundle(run: BuildRun, taskId: string,
  unlaunchedDirectory?: import('node:fs/promises').FileHandle): Promise<BuildRun> {
  const outcome = (status: 'removed' | 'refused' | 'failed'): BuildRun =>
    ({ ...run, cleanup: { status, observedAt: Date.now() } });
  if (!buildRunResolved(run)) return run;
  const parent = path.join(qualificationConfigurationDirectory(), 'coding-build-runs');
  if (!/^br_[a-f0-9-]{36}$/.test(run.id) || run.bundle !== path.join(parent, run.id)) return outcome('refused');
  if (run.cleanup?.status === 'removed') {
    try { await fs.lstat(run.bundle); return outcome('refused'); }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? run : outcome('refused'); }
  }
  const stamps: Array<{ file: string; dev: number; ino: number; directory: boolean }> = [];
  const checked = async (file: string, privateDirectory = false) => {
    const st = await fs.lstat(file);
    require(!st.isSymbolicLink() && st.uid === process.getuid?.() && await fs.realpath(file) === file
      && (st.isDirectory() || st.isFile() && st.nlink === 1), 'BUILD_RUN_CLEANUP_IDENTITY');
    if (privateDirectory) require(st.isDirectory() && !(st.mode & 0o077), 'BUILD_RUN_CLEANUP_PRIVATE');
    return st;
  };
  let effect = false;
  try {
    const parentStat = await checked(parent, true), rootStat = await checked(run.bundle, true);
    if (unlaunchedDirectory) {
      // Before any gate was spawned, the creating executor still holds this exact directory open.
      // This proof is never inferred from a pathname, recovered run, or caller-supplied record.
      const opened = await unlaunchedDirectory.stat();
      require(run.state === 'settled' && run.result?.status === 'not_started' && !run.bootstrap
        && opened.dev === rootStat.dev && opened.ino === rootStat.ino, 'BUILD_RUN_CLEANUP_STAGING');
    } else {
      const control = path.join(run.bundle, 'control');
      await checked(control, true);
      const configFile = path.join(control, 'djob-config.json');
      const configStat = await checked(configFile);
      require(configStat.isFile() && configStat.size <= 262144, 'BUILD_RUN_CLEANUP_CONFIG');
      const handle = await fs.open(configFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      let config;
      try {
        const opened = await handle.stat();
        require(opened.dev === configStat.dev && opened.ino === configStat.ino && opened.size <= 262144, 'BUILD_RUN_CLEANUP_CHANGED');
        config = JSON.parse(await handle.readFile('utf8'));
      } finally { await handle.close(); }
      const { jobSha256, ...job } = config.job;
      const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const knownProfile = job.profileId === BUILD_RUN_PROFILE
        || (await import('./codingBuildTypeScriptTools.js')).isBuildTypeScriptCheckProfile(job.profileId);
      require(config.jobId === run.id && job.jobId === run.id && knownProfile
        && job.jobRoot === path.join(run.bundle, 'job') && job.control === control
        && /^[a-f0-9]{64}$/.test(jobSha256) && hash(job) === jobSha256
        && config.sourceSha === hash(['zeroos-build-run', 1, run.id, taskId, job.draftDigest, jobSha256])
        && config.run.jobId === run.id && config.run.sourceSha === config.sourceSha
        && config.run.snapshotSha === job.draftDigest, 'BUILD_RUN_CLEANUP_BINDING');
    }
    async function inventory(file: string) {
      require(stamps.length < 10000, 'BUILD_RUN_CLEANUP_LIMIT');
      const st = await checked(file);
      stamps.push({ file, dev: st.dev, ino: st.ino, directory: st.isDirectory() });
      if (st.isDirectory()) for (const name of await fs.readdir(file)) await inventory(path.join(file, name));
    }
    await inventory(run.bundle);
    for (const entry of stamps.reverse()) {
      const p = await checked(parent, true), r = await checked(run.bundle, true);
      require(p.dev === parentStat.dev && p.ino === parentStat.ino && r.dev === rootStat.dev && r.ino === rootStat.ino, 'BUILD_RUN_CLEANUP_CHANGED');
      const st = await checked(entry.file);
      require(st.dev === entry.dev && st.ino === entry.ino && st.isDirectory() === entry.directory, 'BUILD_RUN_CLEANUP_CHANGED');
      effect = true;
      // A --test RUN locks job/runtime 0500; restore owner write on the (checked, owned) parent before removing its entries.
      const parentDir = path.dirname(entry.file);
      if (parentDir !== parent) { const ps = await checked(parentDir); if (!(ps.mode & 0o200)) await fs.chmod(parentDir, 0o700); }
      if (entry.directory) await fs.rmdir(entry.file); else await fs.unlink(entry.file);
    }
    return outcome('removed');
  } catch { return outcome(effect ? 'failed' : 'refused'); }
}
