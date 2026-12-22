import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
for (const mode of ['idle', 'prepared', 'published', 'pending', 'finalization', 'stop-finalization']) test(`R12-04 actual Supervisor ${mode}: drain/seal, real leases and inert restart`, async () => {
 const importer = process.execArgv.indexOf('--import');
 const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[importer + 1], new URL('./codingWorkspaceLifecycle.worker.ts', import.meta.url).pathname, mode], { timeout: 45000 });
 console.log(result.stdout);
});
