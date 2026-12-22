/** 69169 C1 (FIX-LIST A6 / D-a): the phone link as a series of generations, so Phone access On/Off and
 *  "Restart phone link" work while zeroOS runs.
 *
 *  A p3 ingress (p3UnixIngress.ts) is one-shot: it starts once and stops once. This owner never restarts one in
 *  place. Each restart first retires the current generation (child stopped with SIGTERM, then SIGKILL; socket and
 *  owner reservation removed by the generation's own cleanup) and confirms it is no longer running. Only then does
 *  it build a FRESH generation from the same persisted options. That generation launches a new child and redoes
 *  startupIdentity (BOOT, kernel peer check, READY). If retirement can't be confirmed, nothing new is started and
 *  the link stays "not working" until zeroOS restarts. Nothing here touches the Supervisor lifecycle, session
 *  markers or recovery. A phone-link restart is not a zeroOS restart.
 *
 *  Phone access is a saved choice in the p3 control directory (phone-access.json, 0600, owner-only directory).
 *  If the file is missing or unreadable, access is "on". That keeps the existing auto-start policy: no new default.
 *  "off" takes effect at once and is used again at the next start. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {P3LinkControlEvent} from './p3LinkHealth.js';
import type {P3LeafRenewalEvent} from './p3LeafRenewal.js';

export const P3_PHONE_ACCESS_FILE = 'phone-access.json';
export type P3PhoneAccess = 'on' | 'off';
export type P3PhoneLinkAction = 'phone-access-on' | 'phone-access-off' | 'restart';
export const P3_PHONE_LINK_ACTIONS: readonly P3PhoneLinkAction[] = Object.freeze(['phone-access-on', 'phone-access-off', 'restart']);
export type P3PhoneLinkChange = 'idle' | 'turning-on' | 'turning-off' | 'restarting';
/** done: the action ran; not-working: the action ran but the new generation did not start; busy: another action
 *  runs; off: restart while Phone access is off; unavailable: retired, never started, or retirement unconfirmed. */
export type P3PhoneLinkResult = 'done' | 'not-working' | 'busy' | 'off' | 'unavailable';
export type P3PhoneLinkLastChange = Readonly<{action: P3PhoneLinkAction; result: 'done' | 'not-working'; at: string}>;
export type P3PhoneLinkControl = Readonly<{
  access(): P3PhoneAccess; change(): P3PhoneLinkChange; lastChange(): P3PhoneLinkLastChange | null; available(): boolean;
  act(action: P3PhoneLinkAction): Promise<P3PhoneLinkResult>;
}>;

/** The generation surface this owner needs (createP3UnixIngress returns a superset). */
export type P3PhoneLinkGeneration = Readonly<{
  selected: true; authority: Readonly<{service: unknown; authorize(handle: unknown): unknown}>;
  running(): boolean; ready(): boolean; readiness(): 'configured' | 'starting' | 'ready' | 'failed'; accepting(): boolean;
  linkHealth(): unknown; recentLog(limit?: number): unknown; note(event: P3LinkControlEvent | P3LeafRenewalEvent): void;
  onFailure(callback: () => void): void; start(): Promise<void>; stop(): Promise<void>;
}>;

const ownerOnly = (s: fs.Stats) => (process.getuid?.() === undefined || s.uid === process.getuid?.()) && (s.mode & 0o077) === 0;
/** Missing, malformed, linked, shared or unreadable all read as "on", the existing behaviour. */
export function readP3PhoneAccess(directory: string): P3PhoneAccess {
  try {
    const d = fs.lstatSync(directory); if (!d.isDirectory() || d.isSymbolicLink() || !ownerOnly(d)) return 'on';
    const file = path.join(directory, P3_PHONE_ACCESS_FILE), s = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!s || !s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || !ownerOnly(s) || s.size > 64) return 'on';
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let text: string; try {text = fs.readFileSync(fd, 'utf8');} finally {fs.closeSync(fd);}
    return text === '{"version":1,"phoneAccess":"off"}' ? 'off' : 'on';
  } catch {return 'on';}
}
/** Atomic owner-only write (temp + fsync + rename + directory fsync). Throws when it can't be saved durably. */
export function writeP3PhoneAccess(directory: string, access: P3PhoneAccess): void {
  const d = fs.lstatSync(directory); if (!d.isDirectory() || d.isSymbolicLink() || !ownerOnly(d)) throw Error('Phone access could not be saved.');
  const file = path.join(directory, P3_PHONE_ACCESS_FILE), temp = path.join(directory, '.phone-access-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {fs.writeSync(fd, JSON.stringify({version: 1, phoneAccess: access})); fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  try {fs.renameSync(temp, file);} catch (error) {try {fs.unlinkSync(temp);} catch { /* best effort, exact path we created */ } throw error;}
  // Security F2: make the new directory entry durable, so a saved "off" survives a crash. A failure here is a failed save.
  const dirFd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {fs.fsyncSync(dirFd);} finally {fs.closeSync(dirFd);}
}

export function createP3PhoneLink<G extends P3PhoneLinkGeneration>(input: {create(): G; controlDirectory: string; now?: () => number}) {
  const now = input.now ?? Date.now, directory = input.controlDirectory;
  const first = input.create();
  let generation: G | undefined = first;        // the current generation (idle until started)
  let started = false, terminal = false, uncertain = false, access: P3PhoneAccess = 'on';
  let change: P3PhoneLinkChange = 'idle', last: P3PhoneLinkLastChange | null = null;
  let task: Promise<unknown> | undefined, stopTask: Promise<void> | undefined, listener: (() => void) | undefined;
  const watch = (g: G) => g.onFailure(() => {if (g === generation && change === 'idle' && !terminal) {try {listener?.();} catch { /* observer only */ }}});
  watch(first);
  const note = (event: P3LinkControlEvent | P3LeafRenewalEvent) => {try {(generation ?? first).note(event);} catch { /* log only */ }};
  /** Retire the current generation; true only when it is positively not running. */
  const retire = async (): Promise<boolean> => {
    const g = generation; if (!g) return true;
    try {await g.stop();} catch {uncertain = true; return false;}
    if (g.running()) {uncertain = true; return false;}
    return true;
  };
  const fresh = async (): Promise<boolean> => {
    const g = input.create(); generation = g; watch(g);
    try {await g.start(); return true;} catch {return false;}
  };
  const control: P3PhoneLinkControl = Object.freeze({
    access: () => access, change: () => change, lastChange: () => last,
    available: () => started && !terminal && !uncertain,
    act(action: P3PhoneLinkAction): Promise<P3PhoneLinkResult> {
      if (!P3_PHONE_LINK_ACTIONS.includes(action) || !started || terminal || uncertain) return Promise.resolve('unavailable');
      if (task) return Promise.resolve('busy');
      if (action === 'restart' && access === 'off') return Promise.resolve('off');
      change = action === 'restart' ? 'restarting' : action === 'phone-access-on' ? 'turning-on' : 'turning-off';
      const run = (async (): Promise<P3PhoneLinkResult> => {
        if (action !== 'restart') {
          const next: P3PhoneAccess = action === 'phone-access-on' ? 'on' : 'off';
          try {writeP3PhoneAccess(directory, next);} catch {return 'unavailable';}
          access = next;
        }
        note(action === 'restart' ? 'restart' : action === 'phone-access-on' ? 'access-on' : 'access-off');
        if (action === 'phone-access-on' && generation && (generation.readiness() === 'starting' || generation.readiness() === 'ready')) return 'done';
        if (!await retire()) return 'unavailable';
        if (action === 'phone-access-off') {generation = undefined; return 'done';}
        if (terminal) return 'unavailable';
        return await fresh() ? 'done' : 'not-working';
      })();
      task = run;
      return run.then(result => {
        if (result === 'done' || result === 'not-working') last = Object.freeze({action, result, at: new Date(now()).toISOString()});
        return result;
      }).finally(() => {task = undefined; change = 'idle';});
    },
  });
  const resource = Object.freeze({
    selected: true as const,
    /** Stable across generations: a handle is only ever valid for the generation that admitted it. */
    authority: Object.freeze({service: first.authority.service as G['authority']['service'],
      authorize: (handle: unknown) => (generation?.authority.authorize(handle) ?? null) as ReturnType<G['authority']['authorize']> | null}),
    running: () => !!task || uncertain || (generation?.running() ?? false),
    ready: () => !task && (generation?.ready() ?? false),
    readiness: (): 'configured' | 'starting' | 'ready' | 'failed' => {
      if (uncertain) return 'failed';
      if (task) return 'starting';
      return generation ? generation.readiness() : 'configured'; // Phone access off: nothing runs (N1 shows "off")
    },
    accepting: () => !task && (generation?.accepting() ?? false),
    linkHealth: () => (generation ?? first).linkHealth() as ReturnType<G['linkHealth']>,
    recentLog: (limit?: number) => (generation ?? first).recentLog(limit) as ReturnType<G['recentLog']>,
    /** Option A: one fixed certificate-renewal line in the phone-link log (Mac Network log). */
    noteRenewal: (event: P3LeafRenewalEvent) => note(event),
    onFailure(callback: () => void) {listener = callback;},
    control,
    /** Called once by the private-access owner at process start. With Phone access off nothing is launched. */
    start(): Promise<void> {
      if (started || terminal) return Promise.reject(Error('Phone link already started.'));
      started = true; access = readP3PhoneAccess(directory);
      if (access === 'off') {generation = undefined; return Promise.resolve();}
      return first.start();
    },
    /** Terminal: waits for a running action, then retires the current generation. */
    stop(): Promise<void> {
      if (stopTask) return stopTask;
      terminal = true;
      stopTask = (async () => {
        await task?.catch(() => {});
        const g = generation ?? first;
        await g.stop();
        if (g.running()) throw Error('Phone link retirement is unconfirmed.');
      })();
      return stopTask;
    },
  });
  return resource;
}
