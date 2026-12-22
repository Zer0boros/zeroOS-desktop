/** 69169 B4: the phone link's persistent log and its in-memory health record (read by the N1 status API).
 *  Every line and every field is built from closed tables: link events, fixed exit stages, refusal stages, drop reasons
 *  and health tokens. No key, node name, address, tag value, e-mail, SDK text or count of anyone's data. */
import fs from 'node:fs';
import path from 'node:path';
import {P3_DROP_REASONS, P3_HEALTH_TOKENS, P3_DROP_LINE_PATTERN, isP3DropReason, type P3DropReason, type P3Health} from './p3DropLog.js';
import {P3_REFUSAL_STAGES, P3_ADMISSION_REASONS, isP3RefusalStage, type P3RefusalStage} from './p3RefusalLog.js';

/** The persistent phone-link log lives next to p3-drops.log in the p3 control directory, same rotation and limits. */
export const P3_LINK_LOG_FILE = 'p3-link.log';
const STAGE_NAMES = ['clean-stop', 'parent-channel', 'config', 'state-lock', 'start', 'wait-deadline', 'needs-login', 'needs-machine-auth',
  'stopped', 'err-message', 'watch', 'baseline-refused', 'listen', 'post-ready-refusal', 'retirement-unconfirmed', 'unknown'] as const;
export type P3StopStage = typeof STAGE_NAMES[number];
const STAGES = STAGE_NAMES.join('|'), REFUSALS = P3_REFUSAL_STAGES.join('|');
/** 69169 C1: Mac-admin phone-link controls, one fixed line each (Network log: "phone link restarted by the Owner"). */
export const P3_LINK_CONTROL_EVENTS = ['restart', 'access-off', 'access-on'] as const;
export type P3LinkControlEvent = typeof P3_LINK_CONTROL_EVENTS[number];
export const p3ControlLine = (event: P3LinkControlEvent) => `[private] phone link ${event} by=admin`;
/** Exactly the existing console line shapes (p3UnixIngress.ts, p3RefusalLog.ts) plus the B4 health line and the C1 control lines. */
export const P3_LINK_LINE_PATTERN = new RegExp('^\\[private\\] (?:phone link ready|' +
  `phone link exited code=(?:\\d{1,3}|signal|none) stage=(?:${STAGES})|` +
  `phone link (?:${P3_LINK_CONTROL_EVENTS.join('|')}) by=admin|` +
  `phone link certificate-(?:renewed|renewal-failed|renewal-stale-replaced|renewal-cleanup-needed)|` +
  `phone link health control=(?:${P3_HEALTH_TOKENS.control.join('|')}) derp=(?:${P3_HEALTH_TOKENS.derp.join('|')}) net=(?:${P3_HEALTH_TOKENS.net.join('|')})|` +
  `p3-refused stage=(?:${REFUSALS}) code=ZP-10[1-5]|` +
  `p3-refused stage=admission code=ZP-101 reason=(?:${P3_ADMISSION_REASONS.join('|')})|` +
  `phone link closed by=sidecar stage=after-handoff|phone link closed suppressed=\\d{1,9} window=\\d{1,6}s|` +
  `p3-refused suppressed=\\d{1,9} window=\\d{1,6}s(?: (?:${REFUSALS})=\\d{1,9})*)$`);
export const p3LinkLogLine = (line: unknown): line is string => typeof line === 'string' && (P3_LINK_LINE_PATTERN.test(line) || P3_DROP_LINE_PATTERN.test(line));
export const p3HealthLine = (h: P3Health) => `[private] phone link health control=${h.control} derp=${h.derp} net=${h.net}`;

/** Turned-away classes for the Network page: not approved / not seen yet, wrong group, or another reason. */
export type P3TurnedAwayClass = 'not-approved' | 'wrong-group' | 'connection' | 'other';
export function p3TurnedAwayClass(reason: P3DropReason | P3RefusalStage): P3TurnedAwayClass {
  if (reason === 'not-authorized' || reason === 'peer-missing') return 'not-approved';
  if (reason === 'tag-mismatch') return 'wrong-group';
  if (isP3RefusalStage(reason)) return 'connection';
  return 'other';
}
const REACHED_WINDOW_MS = 15 * 60_000, REACHED_CAP = 4096;
export type P3LinkHealthView = Readonly<{
  health: P3Health | null; healthAt: string | null; readyAt: string | null;
  lastStop: Readonly<{stage: P3StopStage; at: string}> | null;
  drops: Readonly<Record<P3DropReason, number>>; refusals: Readonly<Record<P3RefusalStage, number>>;
  lastTurnedAway: Readonly<{at: string; reason: P3DropReason | P3RefusalStage; class: P3TurnedAwayClass}> | null;
  turnedAwaySinceLastJoin: number; joined: number; lastJoinAt: string | null; reached15m: number;
}>;
export type P3LinkHealth = Readonly<{
  ready(): void; exited(stage: string): void; health(h: P3Health): void; dropped(reason: P3DropReason): void;
  refused(stage: P3RefusalStage): void; reached(): void; view(): P3LinkHealthView;
}>;
/** Counters are process-lifetime (reset on zeroOS restart); timestamps are ISO; nothing names a phone or person. */
export function createP3LinkHealth(now: () => number = Date.now): P3LinkHealth {
  const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString();
  const drops = Object.fromEntries(P3_DROP_REASONS.map(r => [r, 0])) as Record<P3DropReason, number>;
  const refusals = Object.fromEntries(P3_REFUSAL_STAGES.map(r => [r, 0])) as Record<P3RefusalStage, number>;
  let health: P3Health | null = null, healthAt: number | null = null, readyAt: number | null = null;
  let lastStop: {stage: P3StopStage; at: number} | null = null, lastTurned: {at: number; reason: P3DropReason | P3RefusalStage} | null = null;
  let since = 0, joined = 0, lastJoin: number | null = null;
  const reached: number[] = [];
  const turned = (reason: P3DropReason | P3RefusalStage) => {lastTurned = {at: now(), reason}; since = Math.min(since + 1, Number.MAX_SAFE_INTEGER);};
  const prune = (t: number) => {while (reached.length && (t - reached[0] > REACHED_WINDOW_MS || reached.length > REACHED_CAP)) reached.shift();};
  return Object.freeze({
    // 69169 lane-3 FU: a READY is a fresh link (first start or a Restart). The last turned-away phone and the count
    // since the last good join describe the link that is gone, so they start over; the cumulative drop/refusal
    // counters, joins, the 15-minute reach window and the last stop stay as history.
    ready() {readyAt = now(); health = null; healthAt = null; lastTurned = null; since = 0;},
    exited(stage: string) {lastStop = {stage: (STAGE_NAMES as readonly string[]).includes(stage) ? stage as P3StopStage : 'unknown', at: now()}; readyAt = null; health = null; healthAt = null;},
    health(h: P3Health) {health = Object.freeze({control: h.control, derp: h.derp, net: h.net}); healthAt = now();},
    dropped(reason: P3DropReason) {if (!isP3DropReason(reason)) return; drops[reason]++; turned(reason);},
    refused(stage: P3RefusalStage) {if (!isP3RefusalStage(stage)) return; refusals[stage]++; turned(stage);},
    reached() {const t = now(); joined++; lastJoin = t; since = 0; reached.push(t); prune(t);},
    view(): P3LinkHealthView {
      prune(now());
      return Object.freeze({
        health, healthAt: iso(healthAt), readyAt: iso(readyAt), lastStop: lastStop ? Object.freeze({stage: lastStop.stage, at: iso(lastStop.at)!}) : null,
        drops: Object.freeze({...drops}), refusals: Object.freeze({...refusals}),
        lastTurnedAway: lastTurned ? Object.freeze({at: iso(lastTurned.at)!, reason: lastTurned.reason, class: p3TurnedAwayClass(lastTurned.reason)}) : null,
        turnedAwaySinceLastJoin: since, joined, lastJoinAt: iso(lastJoin), reached15m: reached.length,
      });
    },
  });
}

/** 69169 B4/N1: the newest `limit` lines of the current p3-link.log and p3-drops.log, merged by time. Read with the same
 *  file rules as the writer (regular, unlinked-once, owner-only, no symlink, never blocking); every line is re-checked
 *  against the allowlists, so nothing else can be returned even from a tampered file. Errors give an empty list. */
export type P3LinkLogEntry = Readonly<{at: string; line: string}>;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export function readP3LinkLogTail(directory: string, limit = 20, names: readonly string[] = [P3_LINK_LOG_FILE, 'p3-drops.log']): P3LinkLogEntry[] {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || path.normalize(directory) !== directory || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return [];
  const uid = process.getuid?.(), own = (s: fs.Stats) => (uid === undefined || s.uid === uid) && (s.mode & 0o077) === 0, entries: P3LinkLogEntry[] = [];
  try {const d = fs.lstatSync(directory); if (!d.isDirectory() || d.isSymbolicLink() || !own(d)) return [];} catch {return [];}
  for (const name of names) {
    const file = path.join(directory, name);
    try {
      const before = fs.lstatSync(file, {throwIfNoEntry: false});
      if (!before) continue;
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !own(before) || before.size > 256 * 1024) continue;
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      let text = '';
      try {
        const s = fs.fstatSync(fd); if (!s.isFile() || s.ino !== before.ino || s.dev !== before.dev) continue;
        const buffer = Buffer.alloc(Math.min(s.size, 256 * 1024)); let size = 0;
        while (size < buffer.length) {const n = fs.readSync(fd, buffer, size, buffer.length - size, null); if (!n) break; size += n;}
        text = buffer.subarray(0, size).toString('latin1');
      } finally {fs.closeSync(fd);}
      for (const raw of text.split('\n')) {
        const at = raw.slice(0, 24), line = raw.slice(25);
        if (raw[24] === ' ' && ISO.test(at) && p3LinkLogLine(line)) entries.push(Object.freeze({at, line}));
      }
    } catch { /* unreadable file: skipped */ }
  }
  return entries.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).slice(-limit);
}
