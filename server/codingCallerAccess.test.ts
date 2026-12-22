import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
async function step(root: string, mode: string) {
    const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[process.execArgv.indexOf('--import') + 1], new URL('./codingCallerAccess.worker.ts', import.meta.url).pathname, root, mode], { env: { ...process.env, HOME: root, TMPDIR: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', b => out += b);
    child.stderr.on('data', b => err += b);
    const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    assert.equal(code, 0, out + err);
    if (out)
        console.log(out);
}
test('PE success/Coding sync failure → fresh owner exact receipt ACK → prune failure/retry; never regrant or autorun', { timeout: 30000 }, async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run32-access-')));
    for (const mode of ['setup', 'stale-target', 'stale-revision', 'ack-fail', 'retry', 'prune-fail', 'prune-retry'])
        await step(root, mode);
});
test('Decline produces durable decision/ACK and no grant', { timeout: 30000 }, async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run32-decline-')));
    for (const mode of ['setup', 'decline'])
        await step(root, mode);
});
test('PE caller revoke fences synchronously and current grant can no longer satisfy frozen CHECK', { timeout: 30000 }, async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run32-access-')));
    for (const mode of ['setup', 'revoke'])
        await step(root, mode);
});
