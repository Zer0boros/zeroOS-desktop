/** Exact accepted baseline (Run56-equivalent main) reader for forward Build
 * history with RUN custody: preserve bytes, open the Runtime view, and refuse
 * Build review/Apply authority. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
const [base, root, home, taskId] = process.argv.slice(2);
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const url = (name: string) => pathToFileURL(path.join(base, 'server', name + '.ts')).href;
mock.module(url('supervisor'), { namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) } });
mock.module(url('modelProvider'), { namedExports: { localMlxProvider: { chat: () => { throw new Error('No model in old-reader test'); } } } });
mock.module(url('ramPolice'), { namedExports: { sample: async () => ({ pressureLevel: 'normal' }) } });
const coding = await import(url('codingAgent')) as typeof import('./codingAgent.js');
const sessions = await import(url('agentSessions')) as typeof import('./agentSessions.js');
const file = path.join(root, 'coding/store.json');
const original = JSON.parse(await fs.readFile(file, 'utf8')).tasks.find((t: { id: string }) => t.id === taskId).build;
await coding.readCodingWorkspaceStore(root);
await coding.mutateCodingWorkspaceStore(root, store => { store.savedAt += 1; });
const after = JSON.parse(await fs.readFile(file, 'utf8')).tasks.find((t: { id: string }) => t.id === taskId).build;
const view = await sessions.recoverAgentSessions(root);
let review = 'refused';
try { await coding.reviewTask(taskId, 'approve'); review = 'approved'; } catch { /* expected refusal */ }
const status = JSON.parse(await fs.readFile(file, 'utf8')).tasks.find((t: { id: string }) => t.id === taskId).status;
console.log(JSON.stringify({ preserved: JSON.stringify(after) === JSON.stringify(original), runs: after.runs.length,
  views: view.map(v => v.originAvailability.status), review, status }));
