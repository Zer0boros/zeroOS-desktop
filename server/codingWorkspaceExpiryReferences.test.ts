import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
for (const mode of ['expected', 'new', 'runtime', 'ordinary'])
    test(`expiry valid outside recovery sources / ordinary sharing: ${mode}`, { timeout: 90000 }, async () => {
        const loader = process.execArgv[process.execArgv.indexOf('--import') + 1];
        const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', loader, new URL('./codingWorkspaceExpiryReferences.worker.ts', import.meta.url).pathname, mode], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', b => { out += b; }); child.stderr.on('data', b => { err += b; });
        const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
        console.log(out); assert.equal(code, 0, err + out);
    });
