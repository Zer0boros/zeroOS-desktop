import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
async function step(root: string, mode: string) {
    const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[process.execArgv.indexOf('--import') + 1], new URL('./codingProductAccess.worker.ts', import.meta.url).pathname, root, mode], { env: { ...process.env, HOME: root, TMPDIR: root }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', b => out += b);
    child.stderr.on('data', b => err += b);
    const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    assert.equal(code, 0, out + err);
    if (out)
        console.log(out);
}
test('product ACCESS tamper, durable ACK failure/restart retry and duplicate never autorun',{timeout:30000},async()=>{const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run32-access-')));for(const mode of ['setup','tamper','ack-fail','retry','retry'])await step(root,mode);});
test('product ACCESS decline restores without model construction',{timeout:30000},async()=>{const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run32-decline-')));for(const mode of ['setup','decline','decline'])await step(root,mode);});

test('product CHECK ACCESS cannot expand one requested extent to required root inputs',{timeout:30000},async()=>{const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run32-access-')));for(const mode of ['setup-check','check-refuse'])await step(root,mode);});
