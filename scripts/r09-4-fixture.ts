import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as nativeFs from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext, RouteHandler } from '../server/routes/types.js';
export { assert, mock, fs, path };
export const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r09-3-fixture-'));
process.env.HOME = root;
export function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
export const turn = () => new Promise<void>(r => setImmediate(r));
export const holds: { load?: () => Promise<void>; append?: (file: string, data: string) => Promise<void>; rename?: (from: string, to: string) => Promise<void>; flush?: () => Promise<void>; validation?: () => Promise<void> } = {};
mock.module('node:fs/promises', { defaultExport: { ...fs, appendFile: async (file: string, data: string, options: Parameters<typeof fs.appendFile>[2]) => { await holds.append?.(file, data); return fs.appendFile(file, data, options); }, rename: async (from: string, to: string) => { await holds.rename?.(from, to); return fs.rename(from, to); } } });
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
mock.module('node:fs', { namedExports: { constants: nativeFs.constants }, defaultExport: { ...nativeFs, existsSync: () => false } });
mock.module('node:child_process', { namedExports: {
 execFile: (command: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
  const child = new FakeChild(command);
  queueMicrotask(() => { if (commandControl.reply?.(child, command, _args, callback)) return; callback(null, command.includes('memory_pressure') ? 'System-wide memory free percentage: 80%' : command.includes('sysctl') ? 'total = 0M used = 0M free = 0M' : '', ''); if (commandControl.autoClose) child.close(); });
  return child;
 },
 spawn: (command: string) => {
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
stub('semanticRecall', { closeSemanticAdmission: () => {}, openSemanticAdmission: () => {}, shutdownSemanticRuntime: noop, flushSemanticWrites: noop, status: async () => ({ available: false }), rebuildIndex: async () => ({ available: false }), indexWorkspace: async () => ({ available: false }) });
stub('memory', { validateMemoryStore: valid, ensureMemoryService: valid, flushMemoryWrites: async () => { await holds.flush?.(); } });
stub('continuity', { validateContinuityStore: valid, ensureContinuityService: valid, recordModelSeen: noop, flushContinuityWrites: noop });
// Real Knowledge GET initializes storage. Its Supervisor validation remains real.
stub('permissions', { ensurePermissionStore: noop, flushPermissionWrites: noop });
stub('deploymentGate', { ensureDeploymentStore: noop, flushDeploymentWrites: noop });
stub('codingAgent', { prepareForShutdown: noop, flushCodingWrites: noop });
stub('biovault', { bioVault: { flush: noop } }); stub('appleHealth', { appleHealth: { flush: noop } }); stub('projects', { projects: { flush: noop } });
stub('lifecycleAudit', { lifecycleAudit: { append: noop, flush: noop } });  stub('assets', { assets: { flush: noop } });
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => { await holds.load?.(); return runtime(); }, stop: async () => ({ state: 'stopped', loaded: false }) } });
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
