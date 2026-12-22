/** Inactive, additive P3 ingress. No shipped composition imports or selects this resource. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {captureP3ChildConfig,encodeP3ChildConfig,p3SeparateDirectory,type P3ChildConfig} from './p3ChildConfig.js';
import type {Socket} from 'node:net';
import http, {type IncomingMessage, type ServerResponse} from 'node:http';
import tls, {type TLSSocket} from 'node:tls';
import {Duplex, type Stream} from 'node:stream';
import {spawn, type ChildProcess} from 'node:child_process';
import {randomUUID, X509Certificate, createPrivateKey} from 'node:crypto';
import {decodeP3SidecarHeader, type UntrustedP3SidecarIdentity} from '../shared/contracts/p3SidecarHeader.js';
import {createP3PeerQueries, p3Executable, verifyP3Executable, p3ChildAlive, retireP3Child,
  type P3Executable, type P3KernelPeer, P3PeerTimeout} from './p3NativePeer.js';
import {createP3RefusalLog, type P3RefusalStage, type P3AdmissionReason} from './p3RefusalLog.js';
import {createP3DropFrameParser, createP3DropLog, createP3RotatingLog, type P3DropReason, type P3Health} from './p3DropLog.js';
import {createP3ServingContext} from './p3TlsBinding.js';
import {P3_LEAF_RENEWAL_EVENTS, p3RenewalLine, type P3LeafRenewalEvent} from './p3LeafRenewal.js';
import {createP3LinkHealth, p3HealthLine, readP3LinkLogTail, p3ControlLine, P3_LINK_CONTROL_EVENTS, P3_LINK_LOG_FILE, P3_LINK_LINE_PATTERN, type P3LinkControlEvent, type P3LinkHealth} from './p3LinkHealth.js';

export const P3_REPLAY_CAPACITY = 65536;
export const P3_CONNECTION_CAPACITY = 32;
export const P3_HEADER_MS = 2000;
export const P3_TLS_MS = 5000;
export const P3_KEEPALIVE_MS = 35000;
export const P3_TLS_MINIMUM = 'TLSv1.3' as const;
const EARLY_TLS_LIMIT = 65536;
const HELLO = Buffer.from('ZP3BOOT1\n');
const unavailable = () => Error('P3 ingress unavailable.');
/** M5 (AGREED-PLAN s7): the first child->parent bytes after the config frame. Fixed, versioned, no payload, once.
 *  69169 B1/B4: after it, only fixed `ZP3DROP1 <reason>\n` and `ZP3HEALTH1 ...\n` frames (p3DropLog.ts) may follow. */
export const P3_READY_FRAME = Buffer.from('ZP3READY1\n');
/** Server-owned phone link state. 'ready' is owned by the child frame only and is never inferred. */
export type P3LinkReadiness = 'configured' | 'starting' | 'ready' | 'failed';
/** M2 (AGREED-PLAN s7): fixed child exit-code map. 1-2 stay unused; anything unlisted (or a signal) is 'unknown'. */
export const P3_EXIT_STAGES: Readonly<Record<number, string>> = Object.freeze({
  0: 'clean-stop', 10: 'parent-channel', 11: 'config', 12: 'state-lock', 13: 'start', 14: 'wait-deadline',
  15: 'needs-login', 16: 'needs-machine-auth', 17: 'stopped', 18: 'err-message', 19: 'watch',
  20: 'baseline-refused', 21: 'listen', 22: 'post-ready-refusal', 23: 'retirement-unconfirmed',
});
export function p3ExitStage(code: number | null): string {
  return code !== null && Object.hasOwn(P3_EXIT_STAGES, code) ? P3_EXIT_STAGES[code] : 'unknown';
}
/** One allowlisted log line: code and stage only. Child stdout/stderr stay discarded; no SDK text crosses. */
export function p3ExitLine(code: number | null, signal: NodeJS.Signals | null): string {
  const shown = Number.isSafeInteger(code) && (code as number) >= 0 && (code as number) <= 255 ? String(code) : signal !== null ? 'signal' : 'none';
  return `[private] phone link exited code=${shown} stage=${p3ExitStage(Number.isSafeInteger(code) ? code : null)}`;
}
/** Closed READY parser: partial chunks buffer up to 10 bytes; any other byte, overflow or a second frame fails. Terminal. */
export function createP3ReadyParser() {
  let bytes = Buffer.alloc(0), state: 'waiting' | 'ready' | 'failed' = 'waiting';
  return Object.freeze({
    get state() { return state; },
    push(chunk: Buffer): 'waiting' | 'ready' | 'failed' {
      if (state !== 'waiting' || !Buffer.isBuffer(chunk) || bytes.length + chunk.length > P3_READY_FRAME.length) return state = 'failed';
      bytes = Buffer.concat([bytes, chunk]);
      if (!P3_READY_FRAME.subarray(0, bytes.length).equals(bytes)) return state = 'failed';
      if (bytes.length === P3_READY_FRAME.length) state = 'ready';
      return state;
    },
  });
}
export type P3StartupHooks = Readonly<{
  abort: AbortSignal;
  /** True once the parent has begun writing the config frame (or no config is selected). */
  configSent(): boolean;
  booted(): void;
  /** Called once on the exact READY frame. */
  ready(): void;
  /** 69169 B1: one allowlisted sidecar drop reason per frame, only after READY. Observation only. */
  dropped?(reason: P3DropReason): void;
  /** 69169 B4: one closed sidecar health report per frame, only after READY. Observation only. */
  health?(report: P3Health): void;
  /** Any loss: timeout before BOOT, error, end, close, a bad/extra/early byte. */
  lost(): void;
}>;
/**
 * The fd-4 parent channel. BOOT handling is the pre-M5 protocol, unchanged (1 s deadline, exact 'ZP3BOOT1\n').
 * After BOOT and the config, exactly one 'ZP3READY1\n' is accepted. The child keeps fd 4 open afterwards,
 * so silence is never loss; loss = error/end/close or any further byte that is not an allowlisted
 * 'ZP3DROP1 <reason>\n' (69169 B1) or 'ZP3HEALTH1 ...\n' (B4) frame. A chunk is validated whole before any hook runs.
 */
export function p3StartupChannel(channel: Duplex, hooks: P3StartupHooks): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let bytes = Buffer.alloc(0), complete = false, lost = false;
    const ready = createP3ReadyParser(), drops = createP3DropFrameParser();
    let readyBytes = 0;
    const timer = setTimeout(() => {reject(unavailable()); invalidate();}, 1000);
    const invalidate = () => {clearTimeout(timer); reject(unavailable()); if (!lost) {lost = true; hooks.lost();}};
    channel.on('error', invalidate); channel.once('end', invalidate); channel.once('close', invalidate);
    channel.on('data', (chunk: Buffer) => {
      if (lost) return;
      if (complete) {
        if (!hooks.configSent()) {invalidate(); return;}
        let rest = chunk, becameReady = false;
        if (ready.state === 'waiting') {
          const take = Math.min(chunk.length, P3_READY_FRAME.length - readyBytes);
          const result = ready.push(chunk.subarray(0, take));
          readyBytes += take; rest = chunk.subarray(take);
          if (result === 'failed') {invalidate(); return;}
          becameReady = result === 'ready';
        }
        const parsed = rest.length > 0 ? drops.push(rest) : {state: 'open' as const, reasons: [], health: []};
        if (parsed.state === 'failed') {invalidate(); return;}
        if (becameReady) hooks.ready();
        for (const reason of parsed.reasons) {try {hooks.dropped?.(reason);} catch { /* observer only */ }}
        for (const report of parsed.health) {try {hooks.health?.(report);} catch { /* observer only */ }}
        return;
      }
      if (bytes.length + chunk.length > HELLO.length) {invalidate(); return;}
      bytes = Buffer.concat([bytes, chunk]);
      if (!HELLO.subarray(0, bytes.length).equals(bytes)) {invalidate(); return;}
      if (bytes.length === HELLO.length) {complete = true; hooks.booted(); clearTimeout(timer); resolve();}
    });
    hooks.abort.addEventListener('abort', () => {clearTimeout(timer); reject(unavailable());}, {once: true});
  });
}
export type P3Service = Readonly<{serverId: string; origin: string}>;
/** better-chats-1: `linkValid()` is the connection-independent part of `valid()` (same link generation, link resource
 *  still current). Only a detached /chat run (privateListener) uses it, after its own connection closed. */
export type P3AdmittedPeer = Readonly<{stableId: string; nodeKey: string; tag: string; valid(): boolean; linkValid?(): boolean}>;
export type P3TlsMaterial = Readonly<{
  certificate: string; privateKey: string;
  valid(): boolean;
  onInvalidated(listener: () => void): () => void;
  /** Option A: the leaf currently served (a renewal under the same CA). New handshakes pick it up; no restart. */
  current?(): Readonly<{certificate: string; privateKey: string}>;
}>;
export type P3IngressOptions = Readonly<{
  service: P3Service;
  controlDirectory: string;
  helper: P3Executable;
  child: Readonly<{executable: P3Executable; args: readonly string[]; config?: P3ChildConfig}>;
  tls: P3TlsMaterial;
  personalHandler(req: IncomingMessage, res: ServerResponse, peer: P3AdmittedPeer): void | Promise<void>;
  /** 69169 C1: one health record shared by every generation of the phone link (see p3PhoneLink.ts). */
  linkHealth?: P3LinkHealth;
}>;
export function p3Service(value: P3Service): P3Service {
  if (!value || !/^srv[a-z2-7]{16}$/.test(value.serverId) || typeof value.origin !== 'string') throw unavailable();
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/.exec(value.origin);
  if (!match || match[1].length > 253 || !match[1].includes('.') || /^\d+(?:\.\d+){3}$/.test(match[1]) ||
      !match[1].split('.').every(part => part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part))) throw unavailable();
  return Object.freeze({serverId: value.serverId, origin: value.origin});
}
/** Pure fixed-budget set, not a peer authority. A smaller trusted test budget cannot increase the runtime ceiling. */
export class P3ReplayWindow {
  readonly #ids = new Set<string>();
  readonly #capacity: number;
  constructor(capacity = P3_REPLAY_CAPACITY) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > P3_REPLAY_CAPACITY) throw unavailable();
    this.#capacity = capacity;
  }
  reserve(id: Uint8Array): boolean {
    if (!(id instanceof Uint8Array) || id.byteLength !== 16 || this.#ids.size >= this.#capacity) return false;
    const key = Buffer.from(id).toString('hex');
    if (this.#ids.has(key)) return false;
    this.#ids.add(key); return true;
  }
  get full(): boolean { return this.#ids.size >= this.#capacity; }
}
/** rawHeaders preserves duplicate fields that Node's normalized map can discard. */
export function p3HttpAuthority(rawHeaders: readonly string[], service: P3Service): boolean {
  let host = 0, origin = 0;
  if (rawHeaders.length % 2) return false;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase(), value = rawHeaders[i + 1];
    if (name === 'host' && (++host !== 1 || value !== new URL(service.origin).host)) return false;
    if (name === 'origin' && (++origin !== 1 || value !== service.origin)) return false;
  }
  return host === 1;
}
function samePeer(value: P3KernelPeer, expected: P3KernelPeer): boolean {
  return value.uid === expected.uid && value.pid === expected.pid && value.pidversion === expected.pidversion;
}
/** iOS 1112 L3: `phase` is where the connection is; `refusal` is the first classified refusal; `reached` = handed to HTTP. */
type Connection = {raw: Socket; tls?: TLSSocket; bridge?: Duplex; abort: AbortController; active: boolean; admitted: boolean;
  phase: P3RefusalStage; refusal?: P3RefusalStage; reached: boolean;
  /** 69169 ZP-101 split: the first classified admission cause (logged as a closed sub-reason, never peer data). */
  admission?: P3AdmissionReason};
/** Node/OpenSSL fixed error codes only (never messages) select the ALPN stage for a handshake error. */
const alpnError = (error: unknown) => /APPLICATION_PROTOCOL|ALPN/.test(String((error as {code?: unknown})?.code ?? ''));
/**
 * The real listener owns Node's HTTP request/header deadline tracker. Raw UNIX
 * connections are intercepted before the HTTP parser; only gated TLS is delivered.
 * Never synthesize 'listening' or call private Node parser/tracker APIs.
 */
class P3GatedHttpServer extends http.Server {
  readonly #acceptRaw: (socket: Socket) => void;
  constructor(acceptRaw: (socket: Socket) => void, request: (req: IncomingMessage, res: ServerResponse) => void) {
    super({maxHeaderSize: 8192, highWaterMark: EARLY_TLS_LIMIT, connectionsCheckingInterval: 250}, request);
    this.#acceptRaw = acceptRaw;
  }
  override emit(event: string, ...args: unknown[]): boolean {
    if (event === 'connection') {
      const raw = args[0] as Socket;
      raw.pause();
      this.#acceptRaw(raw);
      return true;
    }
    return super.emit(event, ...args);
  }
  admit(socket: TLSSocket): void {super.emit('connection', socket);}
}

export function createP3UnixIngress(options: P3IngressOptions) {
  const service = p3Service(options.service), hostname = new URL(service.origin).hostname;
  const helper = p3Executable(options.helper), executable = p3Executable(options.child.executable);
  const args = Object.freeze([...options.child.args]);
  if (args.length > 32 || args.some(v => typeof v !== 'string' || v.length > 4096 || v.includes('\0'))) throw unavailable();
  const parent = options.controlDirectory;
  if (!path.isAbsolute(parent) || path.normalize(parent) !== parent) throw unavailable();
  const suppliedConfig=options.child.config;
  const config=suppliedConfig===undefined?undefined:captureP3ChildConfig(suppliedConfig,service.serverId);
  if(config)p3SeparateDirectory(config.directory,parent);
  const configFrame=config?encodeP3ChildConfig(config):undefined;
  if (!options.tls || typeof options.tls.certificate !== 'string' || typeof options.tls.privateKey !== 'string' ||
      options.tls.certificate.length > 65536 || options.tls.privateKey.length > 16384 ||
      typeof options.tls.valid !== 'function' || typeof options.tls.onInvalidated !== 'function' ||
      typeof options.personalHandler !== 'function') throw unavailable();
  const providerValid = options.tls.valid.bind(options.tls), subscribe = options.tls.onInvalidated.bind(options.tls);
  const handler = options.personalHandler;
  const runId = randomUUID(), socketPath = path.join(parent, 'p-' + runId.replaceAll('-', '').slice(0, 12) + '.sock');
  if (Buffer.byteLength(socketPath) > 103) throw unavailable();
  const reservation = path.join(parent, 'p3-owner.json');
  const owned = new Map<string, {dev: number; ino: number}>();
  const replay = new P3ReplayWindow(), peers = new WeakMap<object, P3AdmittedPeer>();
  const connections = new Set<Connection>();
  const firstHeaderTimers = new WeakMap<object, NodeJS.Timeout>();
  const socketClosures = new Set<Promise<void>>();
  let listenerClosure: Promise<void> | undefined;
  const trackClose = (stream: Stream) => {
    const done = new Promise<void>(resolve => stream.once('close', () => resolve()));
    socketClosures.add(done); void done.then(() => socketClosures.delete(done));
  };
  const closeListener = () => {
    if (!listenerClosure && listener.listening) listenerClosure = new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  };
  let child: ChildProcess | undefined, startup: Duplex | undefined, expected: P3KernelPeer | undefined;
  let state: 'idle' | 'starting' | 'running' | 'stopping' | 'stopped' = 'idle';
  let stopping = false, startupOpen = false, generation = 0;
  let configSent = false, readyFrame = false, linkFailed = false;
  let startTask: Promise<void> | undefined, stopTask: Promise<void> | undefined;
  let unsubscribe: (() => void) | undefined, failureListener: (() => void) | undefined;
  // The secure context (created in p3TlsBinding for every leaf, first or renewed) keeps the same TLS 1.3 floor.
  const serving = createP3ServingContext(options.tls, hostname, {minVersion: P3_TLS_MINIMUM});
  const servingContext = () => serving.context();
  const bootAbort = new AbortController();
  // iOS 1112 L3: one allowlisted line per refused (never admitted) connection; rate-bounded, no peer data.
  // 69169 B4: the phone link's ready/exited/refused/health lines also go to a persistent rotating p3-link.log in the
  // control directory (same conventions as p3-drops.log); the in-memory record feeds the N1 status API.
  const linkFile = createP3RotatingLog({directory: parent, name: P3_LINK_LOG_FILE, pattern: P3_LINK_LINE_PATTERN});
  const linkLog = (line: string) => {console.log(line); linkFile.write(line);};
  const linkHealth = options.linkHealth ?? createP3LinkHealth();
  let healthWindow = 0, healthLines = 0;
  const reportHealth = (report: P3Health) => {
    linkHealth.health(report);
    const t = Date.now(); if (t - healthWindow >= 60_000) {healthWindow = t; healthLines = 0;}
    if (healthLines < 20) {healthLines++; linkLog(p3HealthLine(report));} // the child sends only changes; this bounds a faulty one
  };
  const refusals = createP3RefusalLog({sink: linkLog});
  // 69169 B1: sidecar drop reasons -> same budget, console plus a rotating file in the p3 control directory.
  const dropFile = createP3RotatingLog({directory: parent});
  const drops = createP3DropLog({sink: line => {console.log(line); dropFile.write(line);}});
  const safeProvider = () => {try { return providerValid() === true; } catch { return false; }};
  const closeConnection = (connection: Connection) => {
    if (!connection.active) return;
    if (!connection.reached) {const stage = connection.refusal ?? connection.phase; refusals.refused(stage, stage === 'admission' ? connection.admission : undefined); linkHealth.refused(stage);}
    connection.active = false; connection.admitted = false; connection.abort.abort();
    connection.tls?.destroy(); connection.bridge?.destroy(); connection.raw.destroy(); connections.delete(connection);
  };
  const refuse = (connection: Connection, stage: P3RefusalStage) => {connection.refusal ??= stage; closeConnection(connection);};
  /** 69169: the sidecar's end of the UNIX socket went away. Before admission it is the peer-closed sub-reason; after
   *  hand-off it is one fixed 'phone link closed' line. A close we caused ourselves (closeConnection) logs nothing. */
  const sidecarClosed = (connection: Connection) => {
    if (!connection.active) return;
    if (connection.reached) refusals.closed();
    else if (connection.phase === 'admission') connection.admission ??= 'peer-closed';
    closeConnection(connection);
  };
  const admissionFail = (connection: Connection, reason: P3AdmissionReason) => {connection.admission ??= reason; return unavailable();};
  /** resourceCurrent() exactly once; a false result classifies the refusal as 'resource'. */
  const currentOrRefuse = (connection: Connection) => {const ok = resourceCurrent(); if (!ok) connection.refusal ??= 'resource'; return ok;};
  const closeAdmission = () => {
    generation++; bootAbort.abort();
    closeListener();
    for (const connection of [...connections]) refuse(connection, 'resource');
  };
  const fail = () => {
    readyFrame = false; if (state !== 'idle') linkFailed = true;
    if (stopping || state === 'stopped') return;
    closeAdmission();
    try {failureListener?.();} catch { /* observer has no lifecycle authority */ }
    void stop().catch(() => {});
  };
  const queries = createP3PeerQueries(helper, fail);
  const current = () => {
    if (stopping || bootAbort.signal.aborted || !safeProvider()) throw unavailable();
  };
  const childCurrent = () => !stopping && startupOpen && expected !== undefined &&
    child !== undefined && p3ChildAlive(child);
  const resourceCurrent = () => {
    if (state !== 'running' || !childCurrent()) return false;
    if (!safeProvider()) {fail(); return false;}
    return true;
  };
  const authorize = (handle: unknown): P3AdmittedPeer | null => {
    if (!handle || typeof handle !== 'object') return null;
    const peer = peers.get(handle);
    return peer?.valid() ? peer : null;
  };
  const httpServer = new P3GatedHttpServer(acceptRaw, (req, res) => {
    clearTimeout(firstHeaderTimers.get(req.socket)); firstHeaderTimers.delete(req.socket);
    const peer = authorize(req.socket);
    if (!peer || !p3HttpAuthority(req.rawHeaders, service)) {
      res.writeHead(403, {'Connection': 'close', 'Content-Length': '0'}); res.end(); return;
    }
    try {void Promise.resolve(handler(req, res, peer)).catch(() => res.destroy());} catch {res.destroy();}
  });
  httpServer.requestTimeout = 15000; httpServer.headersTimeout = 10000;
  httpServer.keepAliveTimeout = P3_KEEPALIVE_MS; httpServer.maxRequestsPerSocket = 64;
  httpServer.on('connect', (_req, socket) => socket.destroy());
  httpServer.on('upgrade', (_req, socket) => socket.destroy());
  httpServer.on('clientError', (_error, socket) => socket.destroy());
  function acceptRaw(raw: Socket) {
    if (!resourceCurrent() || replay.full || connections.size >= P3_CONNECTION_CAPACITY) {refusals.refused('resource'); raw.destroy(); return;}
    const connection: Connection = {raw, abort: new AbortController(), active: true, admitted: false, phase: 'admission', reached: false};
    connections.add(connection); trackClose(raw);
    raw.on('error', () => sidecarClosed(connection));
    raw.once('close', () => sidecarClosed(connection));
    const timer = setTimeout(() => {if (connection.phase === 'admission') connection.admission ??= 'header-late-or-bad'; closeConnection(connection);}, P3_HEADER_MS);
    void (async () => {
      try {
        const peer = await queries.query(raw, connection.abort.signal).catch(error => {
          throw admissionFail(connection, error instanceof P3PeerTimeout ? 'peer-query-timeout' : 'peer-query-failed');});
        if (!connection.active || !currentOrRefuse(connection)) throw unavailable();
        if (!expected || !samePeer(peer, expected)) throw admissionFail(connection, 'peer-query-failed');
        const header = await readHeader(connection);
        if (!connection.active || !currentOrRefuse(connection)) throw unavailable();
        if (header.tags.length !== 1 || header.tags[0] !== 'tag:zeroos-phone-' + service.serverId) throw admissionFail(connection, 'tag-mismatch');
        if (!replay.reserve(header.connectionId)) throw admissionFail(connection, 'replay');
        clearTimeout(timer);
        if (raw.readableLength > EARLY_TLS_LIMIT) throw admissionFail(connection, 'header-late-or-bad');
        admitTls(connection, header);
      } catch {closeConnection(connection);}
      finally {clearTimeout(timer);}
    })();
  }
  const listener = httpServer;
  listener.on('error', fail);
  function readHeader(connection: Connection): Promise<UntrustedP3SidecarIdentity> {
    return new Promise((resolve, reject) => {
      const raw = connection.raw; let prefix = Buffer.alloc(0), settled = false;
      const clean = () => {raw.off('readable', read); raw.off('end', ended); raw.off('close', ended); connection.abort.signal.removeEventListener('abort', refused);};
      const refused = () => {if (!settled) {settled = true; clean(); reject(unavailable());}};
      const ended = () => {if (connection.active) connection.admission ??= 'peer-closed'; refused();};
      const read = () => {
        try {
          if (!connection.active || !currentOrRefuse(connection)) {refused(); return;}
          for (;;) {
            const parsed = decodeP3SidecarHeader(prefix);
            if (parsed.status === 'complete') {settled = true; clean(); resolve(parsed.untrustedIdentity); return;}
            const chunk = raw.read(parsed.neededBytes - prefix.length) as Buffer | null;
            if (!chunk) return;
            prefix = Buffer.concat([prefix, chunk]);
            if (prefix.length > 1040) throw unavailable();
          }
        } catch {if (connection.active) connection.admission ??= 'header-late-or-bad'; refused();}
      };
      raw.on('readable', read); raw.once('end', ended); raw.once('close', ended);
      connection.abort.signal.addEventListener('abort', refused, {once: true}); read();
    });
  }
  function admitTls(connection: Connection, header: UntrustedP3SidecarIdentity) {
    const raw = connection.raw;
    connection.phase = 'tls-protocol';
    // Generic Duplex handoff preserves raw.readableLength after exact H1 reads.
    // TLSSocket must not bypass the already-buffered stream through a net.Socket handle.
    const bridge = new Duplex({
      readableHighWaterMark: EARLY_TLS_LIMIT, writableHighWaterMark: EARLY_TLS_LIMIT,
      read() {raw.resume();},
      write(chunk, encoding, callback) {raw.write(chunk, encoding, callback);},
      final(callback) {raw.end(callback);},
      destroy(error, callback) {raw.destroy(); callback(error);},
    });
    connection.bridge = bridge;
    raw.on('data', bytes => {if (!bridge.push(bytes)) raw.pause();});
    raw.once('end', () => {bridge.push(null); sidecarClosed(connection);});
    bridge.on('error', () => closeConnection(connection));
    const socket = new tls.TLSSocket(bridge, {
      isServer: true, secureContext: servingContext(), minVersion: P3_TLS_MINIMUM,
      requestCert: false, ALPNProtocols: ['http/1.1'],
      SNICallback(name, callback) {
        const ok = name === hostname && resourceCurrent();
        if (!ok) connection.refusal ??= name === hostname ? 'resource' : 'sni';
        callback(ok ? null : unavailable(), servingContext());
      },
    });
    connection.tls = socket; trackClose(socket);
    const timer = setTimeout(() => closeConnection(connection), P3_TLS_MS);
    socket.on('error', error => {if (alpnError(error)) connection.refusal ??= 'alpn'; closeConnection(connection);});
    socket.once('close', () => {clearTimeout(timer); closeConnection(connection);});
    socket.once('secure', () => {
      clearTimeout(timer);
      if (!connection.active) return;
      // Same checks and order as before; each refusal names its stage (first match wins).
      const stage: P3RefusalStage | null = !resourceCurrent() ? 'resource' : socket.servername !== hostname ? 'sni' :
        socket.alpnProtocol !== 'http/1.1' ? 'alpn' : socket.getProtocol() !== 'TLSv1.3' ? 'tls-protocol' : null;
      if (stage) {refuse(connection, stage); return;}
      const admittedGeneration = generation;
      connection.admitted = true; connection.reached = true; linkHealth.reached();
      const peer: P3AdmittedPeer = Object.freeze({
        stableId: header.stableNodeId, nodeKey: header.nodeKey, tag: header.tags[0],
        valid: () => connection.active && connection.admitted && !socket.destroyed &&
          generation === admittedGeneration && resourceCurrent(),
        linkValid: () => generation === admittedGeneration && resourceCurrent(),
      });
      peers.set(socket, peer);
      // Node's parser deadlines start with HTTP input; also bound a silent first request.
      firstHeaderTimers.set(socket, setTimeout(() => closeConnection(connection), 10000));
      socket.once('close', () => {clearTimeout(firstHeaderTimers.get(socket)); firstHeaderTimers.delete(socket);});
      httpServer.admit(socket);
    });
  }
  const exitKill = () => {
    closeAdmission();
    if (child && p3ChildAlive(child)) child.kill('SIGKILL');
  };
  async function remember(file: string) {const s = await fs.lstat(file); owned.set(file, {dev: s.dev, ino: s.ino});}
  async function removeOwned(file: string) {
    const expectedFile = owned.get(file); if (!expectedFile) return;
    const actual = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {if (error.code === 'ENOENT') return undefined; throw error;});
    if (actual) {
      if (actual.dev !== expectedFile.dev || actual.ino !== expectedFile.ino || actual.isSymbolicLink()) throw unavailable();
      await fs.unlink(file);
    }
    owned.delete(file);
  }
  async function startupIdentity() {
    if (!child || !startup) throw unavailable();
    const launched = child, channel = startup;
    await p3StartupChannel(channel, {
      abort: bootAbort.signal,
      configSent: () => configFrame === undefined || configSent,
      booted: () => {startupOpen = true;},
      ready: () => {
        if (readyFrame || linkFailed || state !== 'running' || !childCurrent()) {fail(); return;}
        readyFrame = true; linkHealth.ready(); linkLog('[private] phone link ready');
      },
      lost: () => {startupOpen = false; fail();},
      dropped: reason => {linkHealth.dropped(reason); drops.dropped(reason);},
      health: report => {if (readyFrame && !linkFailed) reportHealth(report);},
    });
    current(); if (!startupOpen || !p3ChildAlive(launched)) throw unavailable();
    const peer = await queries.query(channel as Stream, bootAbort.signal);
    channel.resume(); // pinned Node pauses a stream duplicated into subprocess stdio
    current();
    if (!startupOpen || !p3ChildAlive(launched) || peer.pid !== launched.pid || peer.uid !== process.getuid?.()) throw unavailable();
    expected = peer;
  }
  async function cleanup() {
    closeListener();
    for (const connection of [...connections]) refuse(connection, 'resource');
    await queries.stop();
    if (child) await retireP3Child(child);
    startup?.destroy(); startupOpen = false; expected = undefined;
    await listenerClosure; await Promise.all([...socketClosures]);
    await removeOwned(socketPath); await removeOwned(reservation);
    unsubscribe?.(); unsubscribe = undefined; process.off('exit', exitKill);
  }
  async function sendConfiguration() {
    if(!configFrame)return;
    const channel=startup;if(!channel||!childCurrent())throw unavailable();
    await new Promise<void>((resolve,reject)=>{
      const finish=(error?:Error|null)=>{clearTimeout(timer);bootAbort.signal.removeEventListener('abort',abort);error?reject(unavailable()):resolve();};
      const abort=()=>finish(unavailable());
      const timer=setTimeout(abort,1000);
      bootAbort.signal.addEventListener('abort',abort,{once:true});
      try{configSent=true;channel.write(configFrame,finish);}catch{finish(unavailable());}
      if(bootAbort.signal.aborted)abort();
    });
    current();if(!childCurrent())throw unavailable();
  }
  function stop(): Promise<void> {
    if (stopTask) return stopTask;
    stopping = true; state = 'stopping'; closeAdmission();
    stopTask = (async () => {
      await startTask?.catch(() => {});
      await cleanup(); state = 'stopped'; refusals.flush(); drops.flush();
    })();
    return stopTask;
  }
  return Object.freeze({
    selected: true,
    authority: Object.freeze({service, authorize}),
    running: resourceCurrent,
    /** M5: true only after the exact child READY frame, while the resource is current. */
    ready: () => readyFrame && !linkFailed && resourceCurrent(),
    // 69167 (CR A4): a status read is observation only. It never polls TLS custody (valid()) and never calls fail()/stop();
    // genuine custody loss still reaches linkFailed through the subscribed invalidation listener (subscribe(fail)).
    readiness: (): P3LinkReadiness => readyFrame && !linkFailed && state === 'running' && childCurrent() ? 'ready' :
      state === 'idle' ? 'configured' : !linkFailed && (state === 'starting' || state === 'running') ? 'starting' : 'failed',
    // Local admission pressure only, never tailnet/network readiness. Existing peers stay valid at capacity.
    accepting: () => resourceCurrent() && !replay.full && connections.size < P3_CONNECTION_CAPACITY && queries.active() < 8,
    /** 69169 B4/N1: closed, redacted phone-link health record (observation only). */
    linkHealth: () => linkHealth.view(),
    /** 69169 N1: the newest allowlisted lines of the persistent phone-link and drop logs. */
    recentLog: (limit = 20) => readP3LinkLogTail(parent, limit),
    /** 69169 C1: one fixed control line in the persistent phone-link log (never peer data). */
    note: (event: P3LinkControlEvent | P3LeafRenewalEvent) => {
      if ((P3_LINK_CONTROL_EVENTS as readonly string[]).includes(event)) linkLog(p3ControlLine(event as P3LinkControlEvent));
      else if ((P3_LEAF_RENEWAL_EVENTS as readonly string[]).includes(event)) linkLog(p3RenewalLine(event as P3LeafRenewalEvent));
    },
    onFailure(callback: () => void) {failureListener = callback;},
    start(): Promise<void> {
      if (state !== 'idle' || stopping) return Promise.reject(unavailable());
      state = 'starting';
      startTask = (async () => {
        try {
          unsubscribe = subscribe(fail); if (typeof unsubscribe !== 'function') throw unavailable();
          current();
          // Option A: a later generation (Restart, Phone access On) starts on the renewed leaf, not the first one.
          serving.start();
          const directory = await fs.lstat(parent);
          if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid?.() ||
              (directory.mode & 0o077) !== 0 || await fs.realpath(parent) !== parent) throw unavailable();
          current(); await verifyP3Executable(helper); current(); await verifyP3Executable(executable); current();
          const handle = await fs.open(reservation, 'wx', 0o600);
          try {
            const s = await handle.stat(); owned.set(reservation, {dev: s.dev, ino: s.ino});
            await handle.writeFile(JSON.stringify({version: 1, runId, parentPid: process.pid})); await handle.sync();
          } finally {await handle.close();}
          current();
          child = spawn(executable.path, [...args, socketPath], {
            cwd: parent, env: {PATH: '/usr/bin:/bin', TS_LOGS_DIR: parent}, stdio: ['ignore', 'ignore', 'ignore', 'ignore', 'pipe'],
          });
          startup = child.stdio[4] as Duplex;
          child.once('error', fail);
          child.once('exit', (code, signal) => {linkLog(p3ExitLine(code, signal)); linkHealth.exited(p3ExitStage(Number.isSafeInteger(code) ? code : null)); fail();});
          process.once('exit', exitKill);
          await startupIdentity(); current();
          await new Promise<void>((resolve, reject) => {
            listener.once('error', reject); listener.listen(socketPath, () => {listener.off('error', reject); resolve();});
          });
          await remember(socketPath); await fs.chmod(socketPath, 0o600); current();
          if (!childCurrent()) throw unavailable();
          state = 'running';
          await sendConfiguration();
        } catch (error) {
          stopping = true; closeAdmission();
          await cleanup(); state = 'stopped'; throw error;
        }
      })();
      return startTask;
    },
    stop,
  });
}
