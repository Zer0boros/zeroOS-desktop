import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
for (const mode of ['prepared-capacity', 'outcome-capacity', 'started-capacity', 'unsettled-write', 'reserved-artifact', 'open-call', 'runtime-completion-io', 'read-success', 'write-success']) test(`R14 R11-A ${mode}: completion and durable retry truth`, async () => {
 const importer = process.execArgv.indexOf('--import');
 const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[importer + 1], new URL('./codingWorkspaceCompletion.worker.ts', import.meta.url).pathname, mode], { timeout: 45000 });
 console.log(result.stdout);
});
