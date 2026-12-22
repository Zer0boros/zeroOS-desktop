/** 69169 B1: the p3 sidecar's drop reasons, carried over fd 4 after READY and kept in a small rotating file.
 *  Only fixed codes from the closed list below ever cross or reach a line; the child sends no peer data and the
 *  parser refuses anything else. No key, node name, address, tag value, e-mail or SDK text is ever written. */
import fs from 'node:fs';
import path from 'node:path';

/** Same closed list, same order, as native/p3-sidecar/drop.go `Reasons` (parity is tested). */
export const P3_DROP_REASONS = Object.freeze(['capacity', 'unavailable', 'timeout', 'whois', 'shape', 'not-authorized', 'expired',
  'tag-mismatch', 'peer-missing', 'key-mismatch', 'id-mismatch', 'peer-changed', 'lease', 'dial', 'internal'] as const);
export type P3DropReason = typeof P3_DROP_REASONS[number];
export const isP3DropReason = (value: unknown): value is P3DropReason =>
  typeof value === 'string' && (P3_DROP_REASONS as readonly string[]).includes(value);
/** One fd-4 frame after READY: exactly `ZP3DROP1 <reason>\n`. */
export const P3_DROP_FRAME_PREFIX = 'ZP3DROP1 ';
/** 69169 B4: the other fd-4 frame after READY, the sidecar's closed health report (native service/drops.go HealthFrame):
 *  exactly `ZP3HEALTH1 control=<ok|unreachable> derp=<ok|degraded|unknown> net=<up|down>\n`. */
export const P3_HEALTH_FRAME_PREFIX = 'ZP3HEALTH1 ';
export const P3_HEALTH_TOKENS = Object.freeze({control: ['ok', 'unreachable'], derp: ['ok', 'degraded', 'unknown'], net: ['up', 'down']} as const);
export type P3Health = Readonly<{control: typeof P3_HEALTH_TOKENS.control[number]; derp: typeof P3_HEALTH_TOKENS.derp[number]; net: typeof P3_HEALTH_TOKENS.net[number]}>;
const HEALTH_BODY = new RegExp(`^control=(${P3_HEALTH_TOKENS.control.join('|')}) derp=(${P3_HEALTH_TOKENS.derp.join('|')}) net=(${P3_HEALTH_TOKENS.net.join('|')})$`);
export function parseP3Health(body: unknown): P3Health | null {
  const m = typeof body === 'string' ? HEALTH_BODY.exec(body) : null;
  return m ? Object.freeze({control: m[1], derp: m[2], net: m[3]} as P3Health) : null;
}
const MAX_FRAME = 64, PREFIXES = [P3_DROP_FRAME_PREFIX, P3_HEALTH_FRAME_PREFIX];

/** Closed, terminal parser for the bytes after READY. Any byte outside the two frame grammars, an unlisted reason or
 *  token fails. A chunk's events are returned only when the whole chunk is valid. */
export function createP3DropFrameParser() {
  let line = '', state: 'open' | 'failed' = 'open';
  return Object.freeze({
    get state() { return state; },
    push(chunk: Buffer): {state: 'open' | 'failed'; reasons: P3DropReason[]; health: P3Health[]} {
      const reasons: P3DropReason[] = [], health: P3Health[] = [];
      const failed = () => {state = 'failed'; return {state, reasons: [], health: []};};
      if (state === 'failed' || !Buffer.isBuffer(chunk)) return failed();
      for (const byte of chunk) {
        const ch = String.fromCharCode(byte);
        if (ch === '\n') {
          if (line.startsWith(P3_DROP_FRAME_PREFIX)) {
            const reason = line.slice(P3_DROP_FRAME_PREFIX.length);
            if (!isP3DropReason(reason)) return failed();
            reasons.push(reason);
          } else if (line.startsWith(P3_HEALTH_FRAME_PREFIX)) {
            const h = parseP3Health(line.slice(P3_HEALTH_FRAME_PREFIX.length));
            if (!h) return failed();
            health.push(h);
          } else return failed();
          line = ''; continue;
        }
        const next = line + ch;
        if (next.length > MAX_FRAME || !/^[A-Za-z0-9 =-]$/.test(ch) ||
            !PREFIXES.some(prefix => next.length <= prefix.length ? prefix.startsWith(next) : next.startsWith(prefix))) return failed();
        line = next;
      }
      return {state, reasons, health};
    },
  });
}

const REASON_ALTERNATION = P3_DROP_REASONS.join('|');
/** The only line shapes the console sink or the file may ever receive. Reasons come from the closed list only. */
export const P3_DROP_LINE_PATTERN = new RegExp(`^\\[private\\] p3-dropped (?:stage=sidecar reason=(?:${REASON_ALTERNATION})|` +
  `suppressed=\\d{1,9} window=\\d{1,6}s(?: (?:${REASON_ALTERNATION})=\\d{1,9})*)$`);
export function p3DropLine(reason: unknown): string | null {
  return isP3DropReason(reason) ? `[private] p3-dropped stage=sidecar reason=${reason}` : null;
}
export function p3DropSuppressedLine(counts: Readonly<Partial<Record<P3DropReason, number>>>, windowMs: number): string {
  const n = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0;
  const total = P3_DROP_REASONS.reduce((sum, r) => sum + n(counts[r]), 0);
  const parts = P3_DROP_REASONS.filter(r => n(counts[r]) > 0).map(r => ` ${r}=${n(counts[r])}`).join('');
  return `[private] p3-dropped suppressed=${total} window=${Math.round(windowMs / 1000)}s${parts}`;
}
/** Same budget as the p3-refused line (p3RefusalLog.ts): at most 20 lines per 60 s, then one suppressed summary. */
export const P3_DROP_BUDGET = Object.freeze({lines: 20, windowMs: 60_000});
export type P3DropLog = Readonly<{dropped(reason: unknown): boolean; flush(): void}>;
export function createP3DropLog(options: {sink: (line: string) => void; lines?: number; windowMs?: number}): P3DropLog {
  const sink = options.sink, cap = options.lines ?? P3_DROP_BUDGET.lines, windowMs = options.windowMs ?? P3_DROP_BUDGET.windowMs;
  if (typeof sink !== 'function' || !Number.isSafeInteger(cap) || cap < 1 || cap > P3_DROP_BUDGET.lines ||
      !Number.isSafeInteger(windowMs) || windowMs < 1000) throw Error('P3 drop log budget invalid.');
  let windowStart = Date.now(), emitted = 0, pending = 0, suppressed: Partial<Record<P3DropReason, number>> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const emit = (line: string) => {try {sink(line);} catch { /* logging never affects admission */ }};
  const flush = () => {
    if (timer) {clearTimeout(timer); timer = undefined;}
    if (pending > 0) emit(p3DropSuppressedLine(suppressed, windowMs));
    suppressed = {}; pending = 0; emitted = 0; windowStart = Date.now();
  };
  return Object.freeze({
    dropped(reason: unknown): boolean {
      const line = p3DropLine(reason);
      if (line === null) return false;
      if (Date.now() - windowStart >= windowMs) flush();
      if (emitted < cap) {emitted++; emit(line); return true;}
      suppressed[reason as P3DropReason] = (suppressed[reason as P3DropReason] ?? 0) + 1; pending++;
      if (!timer) {timer = setTimeout(flush, Math.max(0, windowStart + windowMs - Date.now())); timer.unref?.();}
      return false;
    },
    flush,
  });
}

/** The drop log file lives in the p3 control directory (the child's TS_LOGS_DIR, 0700, owner-only). */
export const P3_DROP_LOG_FILE = 'p3-drops.log';
/** Size cap per file and rotated generations kept (p3-drops.log.1 .. .3); worst case about 4 x 64 KiB. */
export const P3_DROP_LOG_LIMITS = Object.freeze({maxBytes: 64 * 1024, generations: 3});
export type P3RotatingLog = Readonly<{write(line: string): boolean; files(): string[]}>;
/** Append-only, size-capped, rotating. Writes only lines matching `pattern` (default P3_DROP_LINE_PATTERN; anchored, no flags); never follows a symlink;
 *  never blocks on a FIFO; refuses a non-regular, linked or foreign file and a file or directory with group/other bits. Any error just skips the line (logging has no authority). */
export function createP3RotatingLog(options: {directory: string; name?: string; maxBytes?: number; generations?: number; now?: () => Date; pattern?: RegExp}): P3RotatingLog {
  const directory = options.directory, name = options.name ?? P3_DROP_LOG_FILE, pattern = options.pattern ?? P3_DROP_LINE_PATTERN;
  const maxBytes = options.maxBytes ?? P3_DROP_LOG_LIMITS.maxBytes, generations = options.generations ?? P3_DROP_LOG_LIMITS.generations;
  const now = options.now ?? (() => new Date());
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || path.normalize(directory) !== directory ||
      !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(name) || !Number.isSafeInteger(maxBytes) || maxBytes < 256 || maxBytes > 1024 * 1024 ||
      !Number.isSafeInteger(generations) || generations < 1 || generations > 9 || !(pattern instanceof RegExp) || pattern.flags !== '' ||
      !pattern.source.startsWith('^') || !pattern.source.endsWith('$')) throw Error('P3 drop log file invalid.');
  const file = path.join(directory, name), uid = process.getuid?.();
  const generation = (g: number) => g === 0 ? file : `${file}.${g}`;
  // Security 69169 L4: owner-only (no group/other bits) for the file and its directory.
  const own = (s: fs.Stats) => (uid === undefined || s.uid === uid) && (s.mode & 0o077) === 0;
  const plain = (s: fs.Stats) => s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && own(s);
  const folder = () => {const s = fs.lstatSync(directory); if (!s.isDirectory() || s.isSymbolicLink() || !own(s)) throw Error('P3 drop log file invalid.');};
  const rotate = () => {
    for (let g = generations - 1; g >= 0; g--) {
      const from = generation(g), s = fs.lstatSync(from, {throwIfNoEntry: false});
      if (!s) continue;
      if (!plain(s)) throw Error('P3 drop log file invalid.');
      fs.renameSync(from, generation(g + 1)); // replaces the oldest generation
    }
  };
  const append = (text: string) => {
    folder();
    // O_NONBLOCK (L4): a planted FIFO can never block the event loop; fstat then refuses it as not a regular file.
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
    try {
      const s = fs.fstatSync(fd);
      if (!plain(s)) throw Error('P3 drop log file invalid.');
      if (s.size > 0 && s.size + Buffer.byteLength(text) > maxBytes) return false;
      fs.writeSync(fd, text); return true;
    } finally {fs.closeSync(fd);}
  };
  return Object.freeze({
    write(line: string): boolean {
      if (typeof line !== 'string' || line.includes('\n') || !pattern.test(line)) return false;
      try {
        const text = `${now().toISOString()} ${line}\n`;
        if (append(text)) return true;
        rotate();
        return append(text);
      } catch {return false;}
    },
    files: () => Array.from({length: generations + 1}, (_, g) => generation(g)),
  });
}
