/** iOS 1112 L3: one allowlisted, rate-bounded log line per refused phone connection.
 *  No peer data can cross: every line is built only from the frozen tables below. Callers pass a stage
 *  name; anything outside the allowlist is dropped (never echoed). No IP, host, SNI value, certificate
 *  field, header field, error text or principal is ever part of a line. */
export const P3_REFUSAL_STAGES = Object.freeze(['admission', 'tls-protocol', 'sni', 'alpn', 'resource'] as const);
export type P3RefusalStage = typeof P3_REFUSAL_STAGES[number];
/** Server refusal codes. ERROR-MANUAL.md (ios-1112) is the plain-words table for these codes. */
export const P3_REFUSAL_CODES: Readonly<Record<P3RefusalStage, string>> = Object.freeze({
  admission: 'ZP-101', 'tls-protocol': 'ZP-102', sni: 'ZP-103', alpn: 'ZP-104', resource: 'ZP-105',
});
const LINES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(
  P3_REFUSAL_STAGES.map(stage => [stage, `[private] p3-refused stage=${stage} code=${P3_REFUSAL_CODES[stage]}`])));
/** 69169 ZP-101 split: why an admission refusal happened. The code stays ZP-101; the line gains one closed sub-reason.
 *  peer-query-failed: the peer-query helper failed or named another process; peer-query-timeout: it took over 500 ms;
 *  header-late-or-bad: the sidecar header did not arrive in time, was malformed, or early bytes overflowed;
 *  tag-mismatch: the header named a different phone tag; replay: a connection id already used; peer-closed: the sidecar
 *  closed the socket before admission finished. */
export const P3_ADMISSION_REASONS = Object.freeze(['peer-query-failed', 'peer-query-timeout', 'header-late-or-bad', 'tag-mismatch', 'replay', 'peer-closed'] as const);
export type P3AdmissionReason = typeof P3_ADMISSION_REASONS[number];
export const isP3AdmissionReason = (value: unknown): value is P3AdmissionReason =>
  typeof value === 'string' && (P3_ADMISSION_REASONS as readonly string[]).includes(value);
/** 69169: one fixed line when the sidecar closes a connection that was already handed to HTTP (never peer data). */
export const P3_CLOSED_LINE = '[private] phone link closed by=sidecar stage=after-handoff';
export const p3ClosedSuppressedLine = (count: number, windowMs: number) =>
  `[private] phone link closed suppressed=${Number.isSafeInteger(count) && count >= 0 ? count : 0} window=${Number.isSafeInteger(Math.round(windowMs / 1000)) ? Math.round(windowMs / 1000) : 0}s`;
/** At most `lines` refusal lines per fixed window; the rest are counted and reported once per window. */
export const P3_REFUSAL_BUDGET = Object.freeze({lines: 20, windowMs: 60_000});
export const isP3RefusalStage = (value: unknown): value is P3RefusalStage =>
  typeof value === 'string' && Object.hasOwn(LINES, value);
/** The only refusal line shapes. Returns null for anything outside the allowlist. A sub-reason is added only to an
 *  admission line and only from the closed table; anything else is dropped (the plain line is used). */
export function p3RefusalLine(stage: unknown, reason?: unknown): string | null {
  if (!isP3RefusalStage(stage)) return null;
  return stage === 'admission' && isP3AdmissionReason(reason) ? `${LINES[stage]} reason=${reason}` : LINES[stage];
}
export function p3SuppressedLine(counts: Readonly<Record<P3RefusalStage, number>>, windowMs: number): string {
  const n = (v: number) => Number.isSafeInteger(v) && v >= 0 ? String(v) : '0';
  const total = P3_REFUSAL_STAGES.reduce((sum, stage) => sum + (Number.isSafeInteger(counts[stage]) ? counts[stage] : 0), 0);
  return `[private] p3-refused suppressed=${n(total)} window=${n(Math.round(windowMs / 1000))}s ` +
    P3_REFUSAL_STAGES.map(stage => `${stage}=${n(counts[stage])}`).join(' ');
}
export type P3RefusalLog = Readonly<{refused(stage: unknown, reason?: unknown): boolean; closed(): boolean; flush(): void}>;
export function createP3RefusalLog(options: {sink?: (line: string) => void; lines?: number; windowMs?: number} = {}): P3RefusalLog {
  const sink = options.sink ?? ((line: string) => console.log(line));
  const cap = options.lines ?? P3_REFUSAL_BUDGET.lines, windowMs = options.windowMs ?? P3_REFUSAL_BUDGET.windowMs;
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > P3_REFUSAL_BUDGET.lines || !Number.isSafeInteger(windowMs) || windowMs < 1000) throw Error('P3 refusal log budget invalid.');
  const zero = () => Object.fromEntries(P3_REFUSAL_STAGES.map(stage => [stage, 0])) as Record<P3RefusalStage, number>;
  let windowStart = Date.now(), emitted = 0, suppressed = zero(), pending = 0, closedEmitted = 0, closedSuppressed = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const emit = (line: string) => {try {sink(line);} catch { /* logging never affects admission */ }};
  const flush = () => {
    if (timer) {clearTimeout(timer); timer = undefined;}
    if (pending > 0) emit(p3SuppressedLine(suppressed, windowMs));
    if (closedSuppressed > 0) emit(p3ClosedSuppressedLine(closedSuppressed, windowMs));
    suppressed = zero(); pending = 0; emitted = 0; closedEmitted = 0; closedSuppressed = 0; windowStart = Date.now();
  };
  const arm = () => {if (!timer) {timer = setTimeout(flush, Math.max(0, windowStart + windowMs - Date.now())); timer.unref?.();}};
  return Object.freeze({
    refused(stage: unknown, reason?: unknown): boolean {
      const line = p3RefusalLine(stage, reason);
      if (line === null) return false;
      if (Date.now() - windowStart >= windowMs) flush();
      if (emitted < cap) {emitted++; emit(line); return true;}
      suppressed[stage as P3RefusalStage]++; pending++;
      arm();
      return false;
    },
    /** Same window, its own budget: a close flood can never hide refusal lines (or the other way round). */
    closed(): boolean {
      if (Date.now() - windowStart >= windowMs) flush();
      if (closedEmitted < cap) {closedEmitted++; emit(P3_CLOSED_LINE); return true;}
      closedSuppressed++; arm();
      return false;
    },
    flush,
  });
}
