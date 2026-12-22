/** 217 #65 (Coordinator and SA design, 17 Dec 2026): runs the Apply helper (codingApplyHelper.mjs), a child process
 * that stands in for a directory handle. Every unlink, rmdir, mkdir and final placement of an Apply goes through it.
 * Invariant 4: process.execPath is spawned directly (no shell, no flags, no -e), with the fixed script beside this file,
 * an empty environment and three pipes; the plan goes over stdin as JSON lines, never as arguments. Each request has a
 * tight timeout after which the child is killed with SIGKILL; any failure ends the helper and fails closed. */
import childProcess from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Identity = { dev: number; ino: number };
type FileIdentity = Identity & { text: string; mode: number };
export type HelperStep =
  | { op: 'enter'; name: string; id?: Identity }
  | { op: 'up' }
  | { op: 'unlink'; name: string; id: FileIdentity }
  | { op: 'rmdir'; name: string; id: Identity; ifEmpty?: boolean }
  | { op: 'mkdir'; name: string; mode?: number }
  | { op: 'place'; temp: string; name: string; mode: number; text: string; old: FileIdentity | null };
export type HelperResult = { op: string; id?: Identity; notEmpty?: boolean };
export type HelperEvent = { op: string; when: 'before' | 'after'; name: string; dir: string[] };

export const APPLY_HELPER_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'codingApplyHelper.mjs');
/** Per request (one folder operation). Tests may lower it. */
export const APPLY_HELPER_LIMITS = { requestMs: 10_000, closeMs: 2_000 };
/** Test-only observation points. 'before' runs between the initial and final permission checks.
 * 'after' runs immediately after the system call. While set, the helper also reports its internal points. */
export const applyHelperHooks: { at?: (event: HelperEvent) => void | Promise<void> } = {};

type Message = { ready?: true; ask?: Omit<HelperEvent, 'when'>; at?: HelperEvent; id?: number; ok?: boolean; aborted?: boolean; error?: string; results?: HelperResult[] };

export class ApplyHelper {
  private buffer = '';
  private inbox: Message[] = [];
  private waiting: Array<{ resolve: (m: Message) => void; reject: (e: Error) => void }> = [];
  private failure: Error | null = null;
  private exited: Promise<void>;
  private seq = 0;
  private constructor(private readonly child: childProcess.ChildProcessWithoutNullStreams, private readonly fence?: () => void) {
    this.exited = new Promise(resolve => {
      const done = () => { this.fail(new Error('Application helper stopped; nothing further was changed.')); resolve(); };
      child.once('exit', done); child.once('error', done);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > 1024 * 1024) { this.kill(new Error('Application helper reply was too large.')); return; }
      for (let end = this.buffer.indexOf('\n'); end >= 0; end = this.buffer.indexOf('\n')) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        let message: Message; try { message = JSON.parse(line) as Message; } catch { this.kill(new Error('Application helper reply was invalid.')); return; }
        const next = this.waiting.shift(); if (next) next.resolve(message); else this.inbox.push(message);
      }
    });
    child.stderr.resume();
    child.stdin.on('error', () => this.kill(new Error('Application helper stopped; nothing further was changed.')));
    child.once('error', () => this.kill(new Error('Application helper could not start; nothing was changed.')));
  }
  static async open(root: string, rootId: Identity, fence?: () => void) {
    const child = childProcess.spawn(process.execPath, [APPLY_HELPER_SCRIPT], { shell: false, env: {}, stdio: ['pipe', 'pipe', 'pipe'], cwd: '/', windowsHide: true });
    const helper = new ApplyHelper(child, fence);
    helper.send({ root, rootId: { dev: rootId.dev, ino: rootId.ino } });
    const ready = await helper.within(helper.next());
    if (!ready.ready) { await helper.close(); throw new Error('Application helper could not start; nothing was changed.'); }
    return helper;
  }
  get pid() { return this.child.pid; }
  private fail(error: Error) {
    if (!this.failure) this.failure = error;
    for (const w of this.waiting.splice(0)) w.reject(this.failure);
  }
  private kill(error: Error) { this.fail(error); try { this.child.kill('SIGKILL'); } catch { /* already gone */ } }
  private send(message: unknown) { if (!this.failure) this.child.stdin.write(JSON.stringify(message) + '\n'); }
  private next(): Promise<Message> {
    if (this.inbox.length) return Promise.resolve(this.inbox.shift()!);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }
  /** Fails (and kills the child with SIGKILL) when one request takes longer than the limit. */
  private async within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => {
      const error = new Error('Application helper timed out; it was stopped and nothing further was changed.');
      this.kill(error); reject(error);
    }, APPLY_HELPER_LIMITS.requestMs); });
    work.catch(() => undefined); // a request cut off by the timeout settles later; it is already reported
    try { return await Promise.race([work, expired]); } finally { clearTimeout(timer); }
  }
  /** Runs one folder operation: the helper anchors at the pinned root, then follows the steps. */
  async run(steps: HelperStep[]): Promise<HelperResult[]> {
    if (this.failure) throw this.failure;
    const id = ++this.seq, hook = applyHelperHooks.at;
    return this.within((async () => {
      this.send({ id, steps, trace: !!hook });
      for (;;) {
        const message = await this.next();
        if (message.ask) {
          let stop: unknown = null;
          try {
            if (hook) {
              this.fence?.();
              await hook({ ...message.ask, when: 'before' });
            }
            // Never yield between the final permission check and sending the writer its decision.
            this.fence?.();
          } catch (error) { stop = error ?? new Error('Application stopped.'); }
          if (this.failure) throw this.failure;
          this.send({ go: stop === null });
          if (stop !== null) { await this.next(); throw stop; }
          continue;
        }
        if (message.at) {
          let stop: unknown = null;
          try { await hook?.(message.at); } catch (error) { stop = error ?? new Error('Application stopped.'); }
          if (this.failure) throw this.failure;
          this.send({ go: stop === null });
          if (stop !== null) { await this.next(); throw stop; }
          continue;
        }
        if (message.id !== id) throw new Error('Application helper reply was invalid.');
        if (message.ok && Array.isArray(message.results)) return message.results;
        throw new Error(message.error || 'Application write failed.');
      }
    })());  // a fence error passes through unchanged
  }
  /** Ends the helper; a child that does not exit promptly is killed with SIGKILL. Always resolves. */
  async close() {
    try { this.child.stdin.end(); } catch { /* closed */ }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.exited, new Promise<void>(resolve => { timer = setTimeout(() => { try { this.child.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, APPLY_HELPER_LIMITS.closeMs); })]);
    clearTimeout(timer);
    await this.exited;
  }
}
