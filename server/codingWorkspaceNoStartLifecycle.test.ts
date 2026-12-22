import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
for (const mode of ['hash', 'stop', 'revoke', 'spawn', 'persistence', 'runtime-persistence', 'partial', 'missing-output']) test(`R13-F2 actual Supervisor ${mode}: durable outcome, leases/capture/restart`, async () => {
 const importer = process.execArgv.indexOf('--import');
 const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[importer + 1], new URL('./codingWorkspaceNoStartLifecycle.worker.ts', import.meta.url).pathname, mode], { timeout: 45000 });
 console.log(result.stdout);
});
