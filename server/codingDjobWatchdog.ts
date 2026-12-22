/** Fixed exec successor of the native gate. One live RUN; never file-polled. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual as equal } from 'node:util';
import { durableWrite } from './lifecycleStoreIO.ts';
import { DjobFrames, sendDjobFrame } from './codingDjobPipe.ts';
import { fileHash, verifySealedJob, type SealedCheckJob, type ProcessIdentity } from './codingCheckRunner.ts';
import { watchCodingCheck } from './codingCheckWatchdog.ts';
export type DjobConfig = {
    jobId: string;
    sourceSha: string;
    nodeSha: string;
    watchdogSha: string;
    job: SealedCheckJob;
    run: Record<string, unknown>;
};
export async function djobWatchdog(config: DjobConfig) {
    const pipe = new DjobFrames(process.stdin), abort = new AbortController();
    const cancel = () => abort.abort();
    pipe.on('eof', cancel);
    pipe.on('invalid', cancel);
    process.on('SIGTERM', cancel);
    process.on('SIGINT', cancel);
    const raw = JSON.parse(execFileSync(config.job.helper, ['observe-complete', String(process.pid), String(process.pid)], {
        encoding: 'utf8', env: {
            PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C'
        }, timeout: 1000, maxBuffer: 1048576
    })) as {
        complete: boolean;
        group: number;
        identities: ProcessIdentity[];
    };
    const own = raw.identities.find(p => p.pid === process.pid);
    if (!own || !raw.complete || own.group !== process.pid || await fileHash(process.execPath) !== config.nodeSha || await fileHash(fileURLToPath(import.meta.url)) !== config.watchdogSha)
        throw new Error('Watchdog image/custody mismatch');
    await verifySealedJob(config.job);
    await sendDjobFrame(process.stdout, {
        stage: 'READY', jobId: config.jobId, sourceSha: config.sourceSha, pid: own.pid, sec: own.sec, usec: own.usec, group: own.group, nodeSha: config.nodeSha, watchdogSha: config.watchdogSha
    });
    const frame = await pipe.next();
    if (abort.signal.aborted || !equal(frame, config.run)) {
        await sendDjobFrame(process.stdout, {
            stage: 'NOT_STARTED', jobId: config.jobId, sourceSha: config.sourceSha
        });
        return;
    }
    // Once this comparison succeeds there is no path back to RUN admission.
    pipe.on('frame', f => {
        if (!equal(f, {
            stage: 'STOP', jobId: config.jobId, sourceSha: config.sourceSha
        }))
            cancel();
        else
            cancel();
    });
    if (pipe.take() || pipe.ended)
        cancel();
    await sendDjobFrame(process.stdout, {
        stage: 'RUN_ACCEPTED', jobId: config.jobId, releaseId: config.run.releaseId
    });
    await watchCodingCheck(config.job, {
        identity: own, signal: abort.signal, onExec: () => {
            void sendDjobFrame(process.stdout, {
                stage: 'PROJECT_EXEC', jobId: config.jobId, releaseId: config.run.releaseId
            }).catch(cancel);
        }
    });
    const receipt = JSON.parse(await fs.readFile(path.join(config.job.control, 'receipt.json'), 'utf8'));
    const evidence = {
        kind: 'private-check-result', version: 1, jobId: config.jobId, sourceSha: config.sourceSha, run: config.run, custody: {
            pid: own.pid, sec: own.sec, usec: own.usec, pgid: own.group
        }, receipt
    };
    if (Buffer.byteLength(JSON.stringify(evidence)) > 262144)
        throw new Error('Result capacity');
    await durableWrite(config.job.control, 'djob-result.json', JSON.stringify(evidence));
    await sendDjobFrame(process.stdout, {
        stage: 'RESULT', jobId: config.jobId, releaseId: config.run.releaseId
    });
}
if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
    try {
        await djobWatchdog(JSON.parse(await fs.readFile(process.argv[2], 'utf8')));
        process.exit(0);
    }
    catch {
        process.stderr.write('D-JOB watchdog unavailable; retain custody.\n');
        process.exit(70);
    }
}
