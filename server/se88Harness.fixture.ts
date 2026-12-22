// se88 synthetic harness (scratch only). Mirrors macRecallBackground.test.ts stubs; Recall is the real module. No inference.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';

const suppliedHome = process.env.SE88_HOME;
export const home = suppliedHome ?? await fs.mkdtemp(path.join(await fs.realpath(process.env.TMPDIR ?? '/tmp'), 'se88-'));
await fs.mkdir(home, { recursive: true });
const realEncoder = process.env.SE88_REAL_E5 === '1';
Object.assign(process.env, { HOME: home, TMPDIR: home });
if (!realEncoder) process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(home, 'no-model');
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL('./' + name + '.ts', import.meta.url).href, { namedExports });
export let modelChecks = 0;
let syntheticReply = 'answer';
export const assembly: { beforeCount?: () => Promise<void>; afterDraft?: () => Promise<void>; fail?: boolean; observePreview?: boolean } = {};
export const providerCalls: Array<{ messages: Array<{ role: string; content: string }>; mode: string; preview?: boolean }> = [];
stub('supervisor', { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest() {}, status: () => ({ lifecycle: 'ready' }) });
stub('modelProvider', { localMlxProvider: {
  status: () => ({ loaded: true, model: 'synthetic-main', runtime: 'fake', contextWindowTokens: 100000, reasoningAvailable: true }), countTokens: async () => { await assembly.beforeCount?.(); return { promptTokens: 1 }; },
  supportsPublicPreview: (mode: string) => Boolean(assembly.observePreview) && mode === 'chat',
  chat: async (messages: Array<{ role: string; content: string }>, _maxTokens: number, mode: string,
      _budget: unknown, _general: unknown, _signal: unknown, preview?: unknown) => {
    providerCalls.push({ messages, mode, ...(assembly.observePreview ? { preview: typeof preview === 'function' } : {}) });
    await assembly.afterDraft?.();
    if (assembly.fail) return { ok:false, error:{message:'Synthetic provider error'} };
    return { ok: true, text: syntheticReply, model: 'synthetic-main', runtime: 'fake' }; },
} });
stub('memory', { buildMemoryContext: async () => '' });
stub('knowledge', { resolveExplicitSources: async () => [], retrieve: async () => ({ context: '', sources: [] }) });
stub('continuity', { recordModelSeen: async () => {} });
const semantic = await import('./semanticRecall');
// Only the opt-in end-to-end test requests the offline encoder.
export const encoder = realEncoder
  ? await (await import('./semanticRecallE5Model.fixture')).modelHarness()
  : undefined;
export async function cleanupFixture() {
  await encoder?.cleanup();
  if (suppliedHome === undefined) await fs.rm(home, { recursive: true, force: true });
}
if (!encoder) semantic.setSemanticRecallTestHooksForTests({
  modelAvailability: async () => { modelChecks++; return { available: false, reason: 'Synthetic unavailable model.' }; },
  spawn: () => assert.fail('No worker in se88 fixtures.'),
});
semantic.openSemanticAdmission();
export const { handle } = await import('./routes/aiRuntime');
export const { ordinaryOperations } = await import('./ordinaryOperations');
export const service = await import('./conversations');
export const recall = await import('./conversationRecall');

let sequence = 0;
export type Row = { id: string; role: 'user' | 'assistant'; content: string; createdAt: number };
export async function earlier(rows: Row[], title = 'Earlier', fixedId?: string) {
  const id = fixedId ?? ('earlier_' + (++sequence)); const remote = (await service.loadWorkspace('user')).workspace;
  await service.saveWorkspace('user', [{ id, title, createdAt: 1, updatedAt: 1, messages: rows.map(r => ({ ...r, id: id + '_' + r.id })) }, ...remote.conversations], id, remote.revision);
  return id;
}
export const RECALL_BLOCK = /CONVERSATION_RECALL|OPTIONAL BACKGROUND|HISTORICAL CONVERSATION EVIDENCE/;
export type Asked = { status: number; requestStatus?: string; reply?: any; system: string; providerCalls: number; recallSources: any[]; sources: any[]; conversationId: string };
export async function ask(content: string, options: Record<string, unknown> = {}, replyText = 'answer'): Promise<Asked> {
  modelChecks = 0;
  syntheticReply = replyText;
  ordinaryOperations.open('running'); providerCalls.length = 0;
  const capability = (options.capability as string) ?? 'auto';
  const id = 'case_' + (++sequence), messages = [{ id: 'user_' + sequence, role: 'user' as const, content, createdAt: 50 + sequence, capability }];
  const remote = (await service.loadWorkspace('user')).workspace;
  await service.saveWorkspace('user', [{ id, title: 'Now', createdAt: 1, updatedAt: 1, messages }, ...remote.conversations], id, remote.revision);
  const body = { requestId: 'request_' + sequence, conversationId: id, userMessageId: messages[0].id, access: 'user', capability, ...options, messages: messages.map(({ id, role, content }) => ({ id, role, content })) };
  let response!: { status: number; body: any };
  const endpoint = capability === 'reasoning' ? 'reason' : 'chat';
  const context = { req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse, url: new URL('http://synthetic.invalid/ai-runtime/' + endpoint), readJson: async () => body,
    streamUpload: async () => 0, sessionSecret: 'synthetic', sendJson: (_res: ServerResponse, status: number, value: unknown) => { response = { status, body: value }; } };
  assert.ok(await (handle as any)(context));
  const request = response.body?.request; const reply = request?.assistant;
  const system = providerCalls[0]?.messages?.[0]?.content ?? '';
  const out: Asked = { status: response.status, requestStatus: request?.status, reply, system, providerCalls: providerCalls.length,
    recallSources: reply?.recallSources ?? [], sources: reply?.sources ?? [], conversationId: id };
  try { const saved = (await service.loadWorkspace('user')).workspace; await service.transitionConversation('user', id, 'archived', saved.revision); } catch { /* Archiving is best-effort fixture cleanup. */ }
  return out;
}
export const ids = (list: any[]) => list.map(s => s?.conversationId ?? s?.id ?? JSON.stringify(s));
export const summary = (a: Asked) => JSON.stringify({ status: a.status, req: a.requestStatus, calls: a.providerCalls, recall: ids(a.recallSources), sources: ids(a.sources), block: (a.system.match(RECALL_BLOCK) ?? [''])[0] });
