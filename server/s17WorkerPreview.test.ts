import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { WorkerChannel } from './mlxWorkerChannel.js';
import { createPublicPreviewGate, PREVIEW_BYTES, type PublicPreview } from '../shared/contracts/publicPreview.js';
import { localMlxProvider } from './modelProvider.js';

// server-fix-1120 web typing (Coordinator GO, 20 Nov 2026 18:24 CET): Mac Chat now types live, through the worker's
// progress frames (the phone's live-typing path; macChatLivePreview.test.ts), never the raw public_preview adapter below.
// Reasoning (and Coding) stay final-only.
test('S17 installed MLX: Chat previews through progress frames; Reasoning and Coding remain final-only', () => {
  assert.equal(localMlxProvider.supportsPublicPreview?.('chat'), true);
  assert.equal(localMlxProvider.supportsPublicPreview?.('reasoning'), false);
  assert.equal(localMlxProvider.supportsPublicPreview?.('coding'), false);
});

test('S17 public prefix gate freezes on non-extension and byte overflow', () => {
  const g = createPublicPreviewGate();
  assert.equal(g.accept({ sequence: 1, text: 'public' })?.text, 'public');
  assert.equal(g.accept({ sequence: 1, text: 'duplicate' }), undefined);
  assert.equal(g.accept({ sequence: 2, text: 'replacement' })?.text, 'public');
  assert.equal(g.get().disabled, true);
  assert.equal(g.accept({ sequence: 3, text: 'public more' }), undefined);
  const b = createPublicPreviewGate();
  assert.equal(b.accept({ sequence: 1, text: '🙂'.repeat(PREVIEW_BYTES / 4) })?.disabled, undefined);
  assert.equal(b.accept({ sequence: 2, text: '🙂'.repeat(PREVIEW_BYTES / 4) + 'x' })?.disabled, true);
});

test('S17 worker previews preserve terminal ownership, deadline and identity', async () => {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  let request: Record<string, unknown> = {};
  Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(),
    stdin: new Writable({ write(chunk, _encoding, callback) { request = JSON.parse(String(chunk)); callback(); } }),
    kill: () => { queueMicrotask(() => child.emit('exit', 0)); return true; } });
  let timers = 0, cleared = 0;
  const channel = new WorkerChannel(child, () => {}, { set: (fn, ms) => { timers++; return setTimeout(fn, ms); }, clear: t => { cleared++; clearTimeout(t); } });
  const previews: PublicPreview[] = [];
  // The fifth argument opts in only at this server-owned adapter boundary.
  const call = channel.request.bind(channel) as (p: Record<string, unknown> & { op: string }, ms: number, signal?: AbortSignal, observe?: undefined, sink?: (p: PublicPreview) => void) => Promise<Record<string, unknown>>;
  const done = call({ op: 'chat', mode: 'chat', publicPreview: true }, 1000, undefined, undefined, p => previews.push(p));
  let settled = false; void done.then(() => { settled = true; }, () => { settled = true; });
  const frame = (sequence: number, text: string, id = request.id) => child.stdout.emit('data', JSON.stringify({ protocol: 1, op: 'chat', id, kind: 'public_preview', sequence, text }) + '\n');
  try {
    frame(1, 'public'); frame(1, 'duplicate'); frame(2, 'public more', 'stale:1');
    await Promise.resolve();
    assert.equal(previews[0]?.text, 'public'); assert.equal(previews.length, 1);
    assert.equal(settled, false); assert.equal(channel.pendingCount, 1); assert.equal(timers, 1); assert.equal(cleared, 0);
    frame(3, 'replacement'); frame(4, 'public more');
    assert.equal(previews.at(-1)?.disabled, true); assert.equal(previews.at(-1)?.text, 'public');
    child.stdout.emit('data', JSON.stringify({ protocol: 1, id: request.id, op: 'chat', ok: true, text: 'final', model: 'synthetic', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: true }) + '\n');
    assert.equal((await done).text, 'final'); assert.equal(channel.pendingCount, 0);
    const controller = new AbortController();
    const next = call({ op: 'chat', mode: 'reasoning', publicPreview: true }, 1000, controller.signal, undefined, p => previews.push(p));
    const nextId = request.id, count = previews.length;
    controller.abort(); const cancelId = request.id;
    frame(1, 'late after cancel', nextId);
    assert.equal(previews.length, count);
    child.stdout.emit('data', JSON.stringify({ protocol: 1, id: nextId, op: 'chat', ok: false, cancelled: true, error: 'cancelled' }) + '\n');
    await assert.rejects(next, /cancelled/);
    child.stdout.emit('data', JSON.stringify({ protocol: 1, id: cancelId, op: 'cancel', ok: true, cancelled: true, targetId: nextId }) + '\n');
  } finally { await channel.retire(new Error('synthetic cleanup')); await done.catch(() => undefined); }
});
