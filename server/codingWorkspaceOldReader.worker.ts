/** Exact baseline parser exercise on synthetic forward fixtures, no owner IO. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
const [base, root, home] = process.argv.slice(2);
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const moduleUrl = (name: string) => pathToFileURL(path.join(base, 'server', name + '.ts')).href;
mock.module(moduleUrl('supervisor'), { namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) } });
mock.module(moduleUrl('modelProvider'), { namedExports: { localMlxProvider: { chat: () => { throw new Error('model forbidden'); } } } });
mock.module(moduleUrl('ramPolice'), { namedExports: { sample: async () => ({ pressureLevel: 'normal' }) } });
const specs = [['permissions', 'parsePermissionStore', 'permissions/store.json'], ['codingAgent', 'parseCodingStore', 'coding/store.json'], ['agentSessionContracts', 'parseAgentSessionStore', 'agent-sessions/store.json']] as const;
const results = [];
for (const [name, parser, relative] of specs) {
 const bytes = await fs.readFile(path.join(root, relative), 'utf8'); const module = await import(moduleUrl(name)) as Record<string, (input: unknown) => unknown>;
 let rejected = false; try { module[parser](JSON.parse(bytes)); } catch { rejected = true; }
 if (!rejected || await fs.readFile(path.join(root, relative), 'utf8') !== bytes) throw new Error(`Baseline ${name} did not refuse intact forward bytes`);
 results.push({ owner: name, refused: true, bytesUnchanged: true });
}
console.log(JSON.stringify(results));
