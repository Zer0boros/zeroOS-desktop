import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
for (const mode of ['allocate', 'expire', 'expire-shared'])
    test(`caller real storage owners: ${mode}`, { timeout: 30000 }, async () => { const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run32-owner-'))); const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[process.execArgv.indexOf('--import') + 1], new URL('./codingCallerOwner.worker.ts', import.meta.url).pathname, root, mode], { env: { ...process.env, HOME: root, TMPDIR: root }, stdio: ['ignore', 'pipe', 'pipe'] }); let output = ''; child.stdout.on('data', b => output += b); child.stderr.on('data', b => output += b); const result = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); assert.equal(result, 0, output); console.log(output); });
