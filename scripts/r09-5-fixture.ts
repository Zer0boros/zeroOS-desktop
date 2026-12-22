import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as nativeFs from 'node:fs';
import { EventEmitter } from 'node:events';
import * as crypto from 'node:crypto';
import { promisify } from 'node:util';
import { PassThrough, Writable, Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext, RouteHandler } from '../server/routes/types.js';
export { assert, mock, fs, path };
export const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r09-3-fixture-'));
process.env.HOME = root;
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(root, 'models/synthetic');
export const events: string[] = [];
export function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
export const turn = () => new Promise<void>(r => setImmediate(r));
export const holds: { codingCommand?: (args: string[]) => Promise<void>; generation?: () => Promise<void>; load?: () => Promise<void>; append?: (file: string, data: string) => Promise<void>; rename?: (from: string, to: string) => Promise<void>; flush?: () => Promise<void>; validation?: () => Promise<void> } = {};
mock.module('node:fs/promises', { defaultExport: { ...fs, appendFile: async (file: string, data: string, options: Parameters<typeof fs.appendFile>[2]) => { await holds.append?.(file, data); return fs.appendFile(file, data, options); }, rename: async (from: string, to: string) => { await holds.rename?.(from, to); await fs.rename(from, to); events.push('persist:' + path.relative(root, to)); } } });
export function stub(name: string, namedExports: Record<string, unknown>) { mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports }); }
export const children: FakeChild[] = [];
export const commandControl: { autoClose: boolean; reply?: (child: FakeChild, command: string, args: string[], callback: (error: Error | null, stdout: string, stderr: string) => void) => boolean } = { autoClose: true };
export class FakeChild extends EventEmitter {
 stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null;
 constructor(readonly command: string) { super(); children.push(this); }
 close() { this.exitCode = 0; this.emit('close', 0); }
 kill() { return true; }
}
mock.module('node:os', { defaultExport: { ...os, totalmem: () => 32 * 1024 ** 3, freemem: () => 24 * 1024 ** 3 } });
export const semanticControl = { available: true, autoReply: true, autoExit: true };
// The Recall pin, read after the mocks below are installed (S6 gate K5); the fake worker and synthetic digest follow it.
let pin: { maxSeqLength: number; encoder: string; weightsSha256: string } = { maxSeqLength: 0, encoder: '', weightsSha256: '' };
export const semanticChildren: SemanticChild[] = [];
export class SemanticChild extends EventEmitter {
 stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null;
 requests: Array<{id:number;texts:string[]}> = []; kills: string[] = [];
 stdin = new Writable({ write: (chunk, _encoding, done) => { const input=JSON.parse(String(chunk));this.requests.push(input);done();if(semanticControl.autoReply)queueMicrotask(()=>this.answer(input)); } });
 answer(input=this.requests.at(-1)!) { this.stdout.write(JSON.stringify({id:input.id,ok:true,dimension:384,maxTokens:pin.maxSeqLength,encoder:pin.encoder,vectors:input.texts.map(()=>Array(384).fill(0)),embeddingDurationMs:0})+'\n'); }
 exit() { this.exitCode=0;events.push('semantic-exit');this.emit('exit',0,'SIGTERM'); }
 kill(signal:string) { this.kills.push(signal);if(semanticControl.autoExit)queueMicrotask(()=>this.exit());return true; }
}
mock.module('node:fs', { namedExports: { constants: nativeFs.constants, existsSync:()=>semanticControl.available, createReadStream:()=>Readable.from(['synthetic-weights-only']) }, defaultExport: { ...nativeFs, existsSync: () => false } });
mock.module('node:crypto', { namedExports: { randomUUID: crypto.randomUUID, createHash: (algorithm: string) => {
 const hash=crypto.createHash(algorithm);let synthetic=false;
 return { update(data:string|Buffer){synthetic ||= String(data)==='synthetic-weights-only';hash.update(data);return this;},digest:(encoding:'hex')=>synthetic?pin.weightsSha256:hash.digest(encoding) };
} } });
export const patch = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-old\n+new\n';
mock.module('node:child_process', { namedExports: {
 execFile: Object.assign((command: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
  const child = new FakeChild(command);
  queueMicrotask(() => { if (commandControl.reply?.(child, command, _args, callback)) return; callback(null, command.includes('memory_pressure') ? 'System-wide memory free percentage: 80%' : command.includes('sysctl') ? 'total = 0M used = 0M free = 0M' : '', ''); if (commandControl.autoClose) child.close(); });
  return child;
 }, { [promisify.custom]: async (_file: string, args: string[]) => {
   await holds.codingCommand?.(args);
   if (args.includes('worktree') && args.includes('add')) { const dir=args[args.length-2];await fs.mkdir(path.join(dir,'src'),{recursive:true});await fs.writeFile(path.join(dir,'src/a.js'),'const old = true;\n'); }
   events.push('coding-command:'+args.filter(a=>['reset','clean','apply'].includes(a)).join(','));
   return {stdout:args.includes('rev-parse')?'synthetic-head':args.includes('--name-only')?'src/a.js':args.includes('--unified=3')?patch:'',stderr:''};
 } }),
 spawn: (command: string, args: string[]) => {
  if (args[0]?.includes('semanticRecallWorker')) { const child=new SemanticChild();semanticChildren.push(child);return child; }
  const child = new FakeChild(command);
  queueMicrotask(() => { child.emit('error', new Error('synthetic child error before close')); if (commandControl.autoClose) child.close(); });
  return child;
 },
} });
const noop = async () => {};
const valid = async () => { await holds.validation?.(); return { ok: true, message: 'synthetic', checked: [], count: 0, sourceCount: 0 }; };
stub('config', { writeConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), readConfig: async () => ({ dataRoot: root, layoutVersion: 1 }) });
const dataRoot = await import('../server/dataRoot.js');
// Preserve the actual shared/exclusive root lease functions; fake only boot's probe.
stub('dataRoot', { ...dataRoot, status: async () => ({ ok: true, data: { status: 'available', path: root } }) });
stub('memory', { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: async () => { await holds.flush?.(); } });
stub('continuity', { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
// Real Knowledge GET initializes storage. Its Supervisor validation remains real.
stub('permissions', { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub('deploymentGate', { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub('biovault', { bioVault: { flush: noop } }); stub('appleHealth', { appleHealth: { flush: noop } }); stub('projects', { projects: { flush: noop } });
stub('lifecycleAudit', { lifecycleAudit: { append: noop, flush: noop } });  stub('assets', { assets: { flush: noop } });
const runtime = () => ({ state: 'ready', model: 'synthetic', loaded: true, reasoningAvailable: true });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => { await holds.load?.(); return runtime(); }, stop: async () => { events.push('main-stop');return { state: 'stopped', loaded: false }; }, cancel: () => { events.push('main-cancel'); }, chat: async () => { await holds.generation?.();return {text:patch,model:'synthetic',runtime:'synthetic'}; } } });
pin = (await import('../server/semanticExecution.js')).SEMANTIC_MODEL_METADATA;
export const supervisor = await import('../server/supervisor.js');
export const integrity = await import('../server/stateIntegrity.js');
export const { dispatchRoutes } = await import('../server/routes/dispatch.js');
export const { handle: conversations } = await import('../server/routes/conversations.js');
export const { handle: knowledge } = await import('../server/routes/knowledge.js');
export const { handleTransitions, handleStatus } = await import('../server/routes/lifecycle.js');
export const { shutdownForSignal } = await import('../server/signalShutdown.js');
export async function boot() { supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready'); }
export async function request(url: string, body: Record<string, unknown> = {}, method = 'POST', handlers: RouteHandler[] = [handleStatus, handleTransitions, conversations, knowledge]) {
 const sent: Array<{ status: number; body: any }> = [];
 const context: RouteContext = { req: { method, headers: {} } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://synthetic'+url), sessionSecret: 'synthetic', streamUpload: async () => 0, readJson: async () => body, sendJson: (_r, status, body) => { sent.push({ status, body }); } };
 await dispatchRoutes(context, handlers); return sent.at(-1)!;
}
export const chat = (id: string) => ({ id, title: 'synthetic', createdAt: 1, updatedAt: 1, messages: [{ id: 'm-'+id, role: 'user', content: 'synthetic', createdAt: 1 }] });
