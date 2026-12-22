/** B16 follow-up (N-4): the exact pre-B16 build (306a2f2) against a store written by Apply/Undo with Undo sidecars. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
const [base, root, home] = process.argv.slice(2);
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const url = (name: string) => pathToFileURL(path.join(base, 'server', name + '.ts')).href;
mock.module(url('supervisor'), { namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) } });
mock.module(url('modelProvider'), { namedExports: { localMlxProvider: { chat: () => { throw new Error('No model in old-reader test'); } } } });
mock.module(url('ramPolice'), { namedExports: { sample: async () => ({ pressureLevel: 'normal' }) } });
const coding = await import(url('codingAgent')) as typeof import('./codingAgent.js');
const out: Record<string, string> = {};
const steps: [string, () => Promise<unknown>][] = [
  // Supervisor boot stage 0 reads the Coding store through this reader.
  ['readWorkspace', () => coding.readCodingWorkspaceStore(root)],
  ['mutateWorkspace', () => coding.mutateCodingWorkspaceStore(root, store => { store.savedAt += 1; })],
  ['listStatus', () => coding.listStatus()],
  ['parse', async () => coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(root, 'coding/store.json'), 'utf8')))],
];
for (const [name, step] of steps) {
  try { await step(); out[name] = 'ACCEPTED'; } catch (error) { out[name] = 'REFUSED ' + (error instanceof Error ? error.message : String(error)); }
}
console.log(JSON.stringify(out));
