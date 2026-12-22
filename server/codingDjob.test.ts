import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { observeWorkspaceIdentities } from './codingWorkspaceRecoveryObservation.ts';
import { recoverAgentSessions } from './agentSessions.ts';
import { validateCallerFoundation } from './codingCallerFoundation.ts';
import { spawn } from 'node:child_process';
const modes = ['pass', 'dirty', 'tsx-pass', 'failed', 'stale', 'unsupported', 'stop-before', 'stop-after', ...'ABCDEFGHIJ', 'K', 'L', 'M', 'N', 'O', 'P','outscope-config','foreign-producer','binary-output'];
for (const mode of modes)
    test('D-JOB native ' + mode, {
        skip: process.platform !== 'darwin', timeout: 120000, concurrency: false
    }, async () => {
        const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run33-native-' + mode + '-')));
        const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[process.execArgv.indexOf('--import') + 1], new URL('./codingDjob.worker.ts', import.meta.url).pathname, root, mode], {
            env: {
                ...process.env, HOME: root, TMPDIR: root
            }, stdio: ['ignore', 'pipe', 'pipe']
        });
        let output = '';
        child.stdout.on('data', b => output += b);
        child.stderr.on('data', b => output += b);
        const code = await new Promise<number | null>((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
        });
        assert.equal(code, mode === 'K' ? 88 : 0, output);
        console.log(output);
        const evidence = JSON.parse(await fs.readFile(path.join(path.dirname(root), path.basename(root) + (mode === 'K' ? '-backend-eof.json' : '-evidence.json')), 'utf8'));
        assert.equal(evidence.root, root);
        if (mode === 'K') {
            const code = JSON.parse(await fs.readFile(path.join(root, 'coding/store.json'), 'utf8'));
            const job = code.caller.checkJobs[0];
            assert.equal(job.state, 'release_armed');
            assert.ok(job.custody && job.release);
            const observer = {
                path: process.env.ZEROOS_DJOB_HELPER!, sha256: job.producer.observer.sha256
            };
            let remaining = true;
            for (let i = 0; i < 160; i++) {
                const sample = await observeWorkspaceIdentities(observer, job.custody.pgid, [job.custody.pid]);
                remaining = sample.members.some(p => p.pid !== sample.observerPid && p.status !== 5);
                if (!remaining)
                    break;
                await new Promise(r => setTimeout(r, 25));
            }
            assert.equal(remaining, false, 'EOF retirement must finish');
            const view = await recoverAgentSessions(root);
            assert.equal(view[0].runnable, false);
            assert.equal(view[0].calls[0].outcome, 'unknown');
            await assert.rejects(validateCallerFoundation(root, true));
            await fs.writeFile(path.join(path.dirname(root), path.basename(root) + '-fresh-observer.json'), JSON.stringify({
                job, view, remaining, replay: false
            }));
        }
        // Test roots and failed/interrupted evidence deliberately remain on disk.
    });
