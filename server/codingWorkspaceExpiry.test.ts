import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { emptyWorkspaceFields } from './codingWorkspaceForms.js';
test('V4 accepts only its explicit nullable expiry envelope; older versions remain unchanged', async () => {
    const { parseCodingStore } = await import('./codingAgent.js');
    const base = { schemaVersion: 3, projects: [], tasks: [], savedAt: 1, ...emptyWorkspaceFields(), recoverySlots: [], resolutions: [] };
    assert.equal(parseCodingStore(base).schemaVersion, 3);
    assert.equal(parseCodingStore({ ...base, schemaVersion: 4, threadExpiry: null }).schemaVersion, 4);
    for (const invalid of [{ ...base, schemaVersion: 4 }, { ...base, schemaVersion: 4, threadExpiry: [] }, { ...base, schemaVersion: 4, threadExpiry: { principal: 'model' } }, { ...base, threadExpiry: null }])
        assert.throws(() => parseCodingStore(invalid));
});
for (const mode of ['native-deny', 'ordinary', 'shared', 'near-limit', 'v6-pending', 'pending', 'after-runtime', 'partial', 'before-final', 'changed', 'stale', 'ineligible', 'empty', 'f3-linked', 'runtime-unconfirmed', 'intent-temp', 'runtime-temp', 'final-temp', 'runtime-third', 'route'])
    test(`expiry actual owner/native ${mode}`, { timeout: 90000 }, async () => {
        const loader = process.execArgv[process.execArgv.indexOf('--import') + 1];
        const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', loader, new URL('./codingWorkspaceExpiry.worker.ts', import.meta.url).pathname, mode], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', b => { out += b; });
        child.stderr.on('data', b => { err += b; });
        const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
        console.log(out);
        assert.equal(code, 0, err + out);
        if (['v6-pending', 'pending', 'after-runtime', 'partial', 'before-final'].includes(mode)) {
            const record = JSON.parse(out.split('\n').find(line => line.startsWith('{') && line.includes('RUN27_PENDING'))!);
            const retry = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', loader, new URL('./codingWorkspaceExpiry.worker.ts', import.meta.url).pathname, 'retry'], { detached: true, env: { ...process.env, ZEROOS_R27_SYNTHETIC_HOME: record.home, ZEROOS_R27_ROOT: record.root }, stdio: ['ignore', 'pipe', 'pipe'] });
            let result = '', error = '';
            retry.stdout.on('data', b => { result += b; });
            retry.stderr.on('data', b => { error += b; });
            assert.equal(await new Promise(resolve => retry.once('close', resolve)), 0, error + result);
            console.log(result);
        }
        if (['intent-temp', 'runtime-temp', 'final-temp', 'runtime-third'].includes(mode)) {
            const record = JSON.parse(out.split('\n').find(line => line.startsWith('{') && line.includes('RUN27_REFUSED_FRONTIER'))!);
            const retry = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', loader, new URL('./codingWorkspaceExpiry.worker.ts', import.meta.url).pathname, 'refuse-fresh'], { detached: true, env: { ...process.env, ZEROOS_R27_SYNTHETIC_HOME: record.home, ZEROOS_R27_ROOT: record.root, ZEROOS_R27_REFUSAL: mode }, stdio: ['ignore', 'pipe', 'pipe'] });
            let result = '', error = '';
            retry.stdout.on('data', b => { result += b; });
            retry.stderr.on('data', b => { error += b; });
            assert.equal(await new Promise(resolve => retry.once('close', resolve)), 0, error + result);
            console.log(result);
        }
    });
