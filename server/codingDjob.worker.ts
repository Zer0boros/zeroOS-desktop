/** Run33 native synthetic qualification. Every filesystem/authority fixture is
 * disposable; all process observation, custody and sandbox exec are real. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { observeWorkspaceIdentities } from './codingWorkspaceRecoveryObservation.ts';
import { promisify } from 'node:util';
import { callerFixture } from './codingCallerFixture.ts';
import { workspaceHash } from './codingWorkspaceForms.ts';
import { callerHash, callerId } from './callerContracts.ts';
import { rootIdentity, durableWrite } from './lifecycleStoreIO.ts';
import { fileHash } from './codingCheckRunner.ts';
import { inspectDependencySource } from './codingDependencySnapshot.ts';
import { initializeWorkspaceRecoveryObserver, workspaceRecoverySlot } from './codingWorkspaceRecoveryObservation.ts';
import { resolveWorkspaceCheckProfile, snapshotFreshness, type WorkspaceCheckTools } from './codingWorkspaceCheckSnapshot.ts';
const root = process.argv[2], mode = process.argv[3];
assert.match(path.basename(root), /^run33-native-/);
const exec = promisify(execFile);
const parent = path.dirname(root), workspace = root + '-workspace', work = root + '-work', install = root + '-installation';
for (const p of [workspace, work, install])
    await fs.mkdir(p, {
        mode: 0o700
    });
const helper = process.env.ZEROOS_DJOB_HELPER!, gate = process.env.ZEROOS_DJOB_GATE!, node = process.env.ZEROOS_CHECK_TEST_NODE!, compiler = process.env.ZEROOS_CHECK_TEST_TYPESCRIPT!;
assert.ok(helper && gate && node && compiler);
const recoveryCase=process.env.ZEROOS_DJOB_RECOVERY_CASE;
const testKind = recoveryCase==='cancel' || mode === 'tsx-pass' || mode === 'stop-after' || mode === 'J' || mode === 'K' || mode==='binary-output';
const manifest = JSON.stringify({
    name: 'synthetic', version: '1.0.0', type: 'module', dependencies: testKind ? {
        tsx: '4.23.13'
    } : {
        tiny: '1.0.0'
    }
});
const packages: Array<{
    name: string;
    root: string;
}> = [], sources: WorkspaceCheckTools['installation']['sources'] = [];
let lock: Record<string, unknown>;
if (testKind) {
    const depRoot = path.dirname(compiler);
    const tsxPkgs = ['tsx', 'esbuild', '@esbuild/darwin-arm64'];
    const lockPkgs: Record<string, unknown> = {
        '': {
            dependencies: {
                tsx: '4.23.13'
            }
        }
    };
    for (const name of tsxPkgs) {
        const source = await fs.realpath(path.join(depRoot, name)), m = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
        const loc = path.join(install, 'node_modules', name);
        await fs.mkdir(path.dirname(loc), {
            recursive: true
        });
        await fs.symlink(source, loc);
        packages.push({
            name, root: source
        });
        sources.push({
            root: source, identity: await inspectDependencySource(source, [source], {
                excludeNestedNodeModules: true
            }), excludeNestedNodeModules: true
        });
        lockPkgs['node_modules/' + name] = {
            version: m.version, ...(m.dependencies ? {
                dependencies: m.dependencies
            } : {}), ...(m.optionalDependencies ? {
                optionalDependencies: m.optionalDependencies
            } : {}), ...(m.peerDependencies ? {
                peerDependencies: m.peerDependencies
            } : {}), ...(m.peerDependenciesMeta ? {
                peerDependenciesMeta: m.peerDependenciesMeta
            } : {})
        };
    }
    lock = {
        lockfileVersion: 3, packages: lockPkgs
    };
}
else {
    const tiny = path.join(install, 'node_modules/tiny');
    await fs.mkdir(tiny, {
        recursive: true
    });
    await fs.writeFile(path.join(tiny, 'package.json'), JSON.stringify({
        name: 'tiny', version: '1.0.0', type: 'module', main: 'index.js', types: 'index.d.ts'
    }));
    await fs.writeFile(path.join(tiny, 'index.js'), 'export const answer=42;\n');
    await fs.writeFile(path.join(tiny, 'index.d.ts'), 'export declare const answer: number;\n');
    packages.push({
        name: 'tiny', root: tiny
    });
    sources.push({
        root: tiny, identity: await inspectDependencySource(tiny)
    });
    lock = {
        lockfileVersion: 3, packages: {
            '': {
                dependencies: {
                    tiny: '1.0.0'
                }
            }, 'node_modules/tiny': {
                version: '1.0.0'
            }
        }
    };
}
await fs.writeFile(path.join(workspace, 'package.json'), manifest);
await fs.writeFile(path.join(workspace, 'package-lock.json'), JSON.stringify(lock));
await fs.mkdir(path.join(workspace, 'src'));
await fs.writeFile(path.join(workspace, 'src/main.ts'), testKind ? 'const answer: number = 42; void answer;\n' : "import {answer} from 'tiny';const value:number=answer;void value;\n");
await fs.writeFile(path.join(workspace, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
        target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, types: [], lib: ['ES2022']
    }, files: ['src/main.ts']
}));
if (testKind)
    await fs.writeFile(path.join(workspace, 'src/pass.test.ts'), "import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';test('actual TSX',async()=>{" + ((['stop-after', 'J', 'K'].includes(mode)||recoveryCase==='cancel') ? "fs.writeFileSync(process.env.TMPDIR+'/project-ready',String(process.pid));await new Promise(r=>setTimeout(r,30000));" : "") + "assert.equal(6*7,42);});\n");
if (mode === 'dirty') {
    await exec('/usr/bin/git', ['init', '-q', workspace]);
    await exec('/usr/bin/git', ['-C', workspace, 'add', '--', 'package.json', 'package-lock.json', 'tsconfig.json', 'src/main.ts']);
    await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-C', workspace, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'fixture']);
    await fs.writeFile(path.join(workspace, 'src/main.ts'), "import {answer} from 'tiny';const current: number=answer+1;void current;\n");
}
if(mode==='outscope-config'){await fs.writeFile(root+'-unapproved.json',JSON.stringify({compilerOptions:{strict:true}}));await fs.writeFile(path.join(workspace,'tsconfig.json'),JSON.stringify({extends:'../'+path.basename(root)+'-unapproved.json',files:['src/main.ts']}));}
if(mode==='binary-output')await fs.writeFile(path.join(workspace,'src/pass.test.ts'),"import test from 'node:test';test('encoded output bound',()=>{process.stdout.write(Buffer.alloc(20000));});\n");
if (mode === 'failed'||recoveryCase==='failed-import')
    await fs.writeFile(path.join(workspace, 'src/main.ts'), "import {answer} from 'tiny';const value:string=answer;void value;\n");
const jobHelper = mode === 'L' ? process.env.ZEROOS_DJOB_LOSS_HELPER! : helper;
const tools: WorkspaceCheckTools = {
    node: {
        path: node, sha256: await fileHash(node)
    }, compiler: {
        root: compiler, identity: await inspectDependencySource(compiler)
    }, gate: {
        path: gate, sha256: await fileHash(gate)
    }, helper: {
        path: jobHelper, sha256: await fileHash(jobHelper)
    }, observer: {
        path: helper, sha256: await fileHash(helper)
    }, installation: {
        root: install, approvalRefs: [{
                owner: 'pe', id: callerId('da'), sha256: callerHash(sources)
            }], sources, packages
    }, workParent: work
};
const descriptor = await resolveWorkspaceCheckProfile(tools, testKind ? 'tests' : 'typecheck');
const f = callerFixture(root);
Object.assign(f.grant.root, await rootIdentity(workspace));
f.grant.scopes = [{
        id: 'source', kind: 'subtree', path: 'src'
    }, ...['package.json', 'package-lock.json', 'tsconfig.json'].map((p, i) => ({
        id: 'input' + i, kind: 'file' as const, path: p
    }))];
f.grant.checkProfiles = [{
        id: descriptor.id, revision: 1, sha256: callerHash(descriptor), inputScopeIds: f.grant.scopes.map(s => s.id), dependencyApprovalRefs: tools.installation.approvalRefs
    }];
f.execution.phase = 'running';
f.execution.budget.dispatchDeadline = Date.now() + 120000;
f.execution.frozenAuthorityRef.sha256 = callerHash(f.maximum);
f.session.origin.dataRoot = await rootIdentity(root);
f.session.lifecycle = 'running';
f.session.budget = {
    ...f.execution.budget, generations: 1
};
f.execution.budget.generations = 1;
const generationId = callerId('gg'), responseRef = {
    owner: 'coding' as const, id: 'd'.repeat(64), sha256: 'd'.repeat(64)
};
f.session.generations = [{
        id: generationId, index: 1, recipeRef: {
            owner: 'runtime', id: callerId('cr'), sha256: 'a'.repeat(64)
        }, recipeSha: 'a'.repeat(64), wireSha: 'b'.repeat(64), providerSelectionSha: callerHash(f.execution.selection), dispatch: 'attempted', settlement: 'returned', responseSha: 'd'.repeat(64), responseKind: 'CALL', responseRef, tokenAdmission: {
            counterRequestId: 'synthetic-scripted-call', counterDispatch: 'attempted', counterSettlement: 'confirmed', inputTokens: 1, capacity: 1024, outputReserve: 256, wireBytes: 32, templateIdentity: 'no-model-fixture'
        }, startedAt: 2, settledAt: 4
    }];
for (const [i, kind] of (['RUNNING', 'MODEL_REQUESTED', 'MODEL_RETURNED'] as const).entries())
    f.session.events.push({
        id: callerId('ae'), order: i + 2, kind, reason: kind === 'RUNNING' ? 'execution_started' : kind === 'MODEL_REQUESTED' ? 'call_requested' : 'canonical_result', at: i + 2, callId: null, result: null, executor: null
    });
f.session.revision = 4;
f.session.updatedAt = 4;
f.session.reservedBytes = 800000;
await initializeWorkspaceRecoveryObserver(tools.observer);
Object.assign(f.coding.recoverySlots[0], await workspaceRecoverySlot(f.ids.turn, tools.helper));if(mode==='foreign-producer')f.coding.recoverySlots[0].producer.incarnation=callerId('ai');
// Lifecycle/config seams select this synthetic root; native observer is NEVER mocked.
mock.module(new URL('./ordinaryOperations.ts', import.meta.url).href, {
    namedExports: {
        ordinaryOperations: {
            acquire: () => ({
                prepare: async () => { }, release: () => { }
            })
        }
    }
});
mock.module(new URL('./dataRoot.ts', import.meta.url).href, {
    namedExports: {
        acquireDataRootMutation: () => () => { }
    }
});
const config = await import('./config.ts');
mock.module(new URL('./config.ts', import.meta.url).href, {
    namedExports: {
        ...config, configFilePath: () => path.join(root, 'fixture-config.json'), readConfig: async () => ({
            dataRoot: root
        })
    }
});
const supervisor = await import('./supervisor.ts');
mock.module(new URL('./supervisor.ts', import.meta.url).href, {
    namedExports: {
        ...supervisor, status: () => ({
            lifecycle: 'off'
        }), prepareWorkspaceRecoveryPublication: async () => { }
    }
});
for (const d of ['coding/tasks/workspace-artifacts', 'permissions', 'agent-sessions'])
    await fs.mkdir(path.join(root, d), {
        recursive: true
    });
await fs.writeFile(path.join(root, 'fixture-config.json'), JSON.stringify({
    dataRoot: root
}));
await durableWrite(root, 'coding/store.json', JSON.stringify(f.coding));
await durableWrite(root, 'permissions/store.json', JSON.stringify(f.pe));
await durableWrite(root, 'agent-sessions/store.json', JSON.stringify({
    schemaVersion: 2, revision: 4, sessions: [f.session]
}));
const { openCodingAgentSessions } = await import('./agentSessions.ts');
let runtimeFault = false;
const owner = await openCodingAgentSessions(root, {
    write: async (r, rel, bytes) => {
        if (runtimeFault) {
            runtimeFault = false;
            throw new Error('synthetic required Runtime write failure');
        }
        await durableWrite(r, rel, bytes);
    }
});
const childProcesses=createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');const realSpawn=childProcesses.spawn;let gateChild:ReturnType<typeof realSpawn>|undefined;if(recoveryCase==='live'){childProcesses.spawn=((...args:Parameters<typeof realSpawn>)=>{const c=realSpawn(...args);if(String(args[0])===tools.gate.path)gateChild=c;return c;}) as typeof realSpawn;syncBuiltinESMExports();}
const { runWorkspaceCallerCheck } = await import('./codingDjob.ts');
const abort = new AbortController();
let codeFault = false, phase = '';
let forbiddenReads=0;const originalRead=fs.readFile;fs.readFile=(async(...args:Parameters<typeof fs.readFile>)=>{if(String(args[0])===root+'-unapproved.json')forbiddenReads++;return originalRead(...args);}) as typeof fs.readFile;
const rename = fs.rename;
fs.rename = async (a, b) => {
    if (codeFault && String(b) === path.join(root, 'coding/store.json')) {
        codeFault = false;
        throw new Error('synthetic required Coding rename failure');
    }
    return rename(a, b);
};
const before: Record<string, string> = {
    A: 'RESERVATION_WRITE', C: 'BOOTSTRAP_WRITE', E: 'CUSTODY_WRITE', H: 'RELEASE_WRITE', M: 'IMPORT_WRITE', P: 'RELEASE_WRITE'
};
const after: Record<string, string> = {
    B: 'SPAWNED', D: 'BIND_SENT', I: 'RELEASE_ARMED', J: 'RUN_SENT'
};
let stopWork: Promise<void> | undefined;
const stages: unknown[] = [];
const result = await runWorkspaceCallerCheck(root, {
    executionId: f.ids.execution, generationId, profileId: mode === 'unsupported' ? 'unsupported-profile' : descriptor.id, checkKind: testKind ? 'tests' : 'typecheck'
}, tools, {
    signal: abort.signal, limits: {
        wallMs: 4000, graceMs: 300, drainMs: 1500
    }, qualification: {
        stage: async (s, detail) => {
            if(recoveryCase==='reserved'&&s==='RESERVED'||recoveryCase==='live'&&s==='READY'){
                const current=JSON.parse(await fs.readFile(path.join(root,'coding/store.json'),'utf8'));let keeper:unknown=null;if(recoveryCase==='live'){assert.ok(gateChild?.stdin);const child=realSpawn(process.execPath,[new URL('./codingDjobRecoveryKeeper.fixture.ts',import.meta.url).pathname],{detached:false,stdio:['ignore','ignore','ignore',gateChild.stdin]});const observed=await observeWorkspaceIdentities(tools.observer,f.coding.recoverySlots[0].producer.pgid,[child.pid!]);keeper=observed.identities.find(p=>p.pid===child.pid);assert.ok(keeper);}
                await fs.writeFile(root+'-interruption.json',JSON.stringify({root,stages,current,keeper,projectExecs:0,producer:f.coding.recoverySlots[0].producer}));process.exit(88);
            }
            phase = s;
            stages.push({
                stage: s, detail
            });
            if (before[mode] === s)
                codeFault = true;
            if (mode === 'G' && s === 'ATTEMPT_WRITE' || mode === 'N' && s === 'RUNTIME_SETTLE_WRITE')
                runtimeFault = true;
            if (after[mode] === s)
                throw new Error('native frontier ' + mode);
            if (mode === 'F' && s === 'CUSTODY_BOUND') {
                const files = await fs.readdir(work);
                const cfg = path.join(work, files[0], 'control/djob-config.json');
                const v = JSON.parse(await fs.readFile(cfg, 'utf8'));
                v.watchdogSha = '0'.repeat(64);
                await durableWrite(path.dirname(cfg), 'djob-config.json', JSON.stringify(v));
            }
            if (mode === 'K' && s === 'PROJECT_EXEC') {
                for (let i = 0; i < 200; i++) {
                    if (await fs.stat(path.join(String(detail.scratch), 'project-ready')).then(() => true, () => false))
                        break;
                    await new Promise(r => setTimeout(r, 25));
                }
                await fs.writeFile(path.join(parent, path.basename(root) + '-backend-eof.json'), JSON.stringify({
                    root, stages, producer: f.coding.recoverySlots[0].producer
                }));
                process.exit(88);
            }
            if (mode === 'O' && s === 'CLEANUP')
                throw new Error('native cleanup interruption');
            if (mode === 'stop-before' && s === (recoveryCase==='sent-noexec'?'RUN_ACCEPTED':'RELEASE_ARMED'))
                stopWork = owner.stopCallerCheck({
                    sessionId: f.ids.session, incarnation: f.ids.incarnation, executionId: f.ids.execution
                });
            if ((mode === 'stop-after'||recoveryCase==='cancel') && s === 'PROJECT_EXEC') {
                for (let i = 0; i < 200; i++) {
                    if (await fs.stat(path.join(String(detail.scratch), 'project-ready')).then(() => true, () => false))
                        break;
                    await new Promise(r => setTimeout(r, 25));
                }
                stopWork = owner.stopCallerCheck({
                    sessionId: f.ids.session, incarnation: f.ids.incarnation, executionId: f.ids.execution
                });
            }
            if (mode === 'stale' && s === 'PRIVATE_RESULT')
                await fs.writeFile(path.join(workspace, 'src/main.ts'), 'const changed: number=42;void changed;\n');
        }
    }
});
fs.rename = rename;fs.readFile=originalRead;
await stopWork;
const code = JSON.parse(await fs.readFile(path.join(root, 'coding/store.json'), 'utf8')), runtime = JSON.parse(await fs.readFile(path.join(root, 'agent-sessions/store.json'), 'utf8'));
const output = {
    root, workspace, work, install, mode, phase, tools: {
        node: tools.node, helper: tools.helper, gate: tools.gate
    }, forbiddenReads, descriptorSha: callerHash(descriptor), producer: f.coding.recoverySlots[0].producer, result, stages, code, runtime
};
await fs.writeFile(path.join(parent, path.basename(root) + '-evidence.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify({
    mode, status: result.status, reason: 'reason' in result ? result.reason : null, projectExecs: result.projectExecs, job: result.job?.state, resource: result.resource?.state
}));
if (['pass', 'dirty', 'stale', 'tsx-pass','binary-output'].includes(mode)) {
    assert.equal(result.status, 'CONFIRMED_PASSED');
    assert.equal(result.projectExecs, 1);
    assert.equal(code.caller.checkJobs[0].state, 'settled');
    if (mode === 'stale')
        assert.equal('evidence' in result && result.evidence.freshness, 'stale');
}
if (mode === 'failed')
    assert.equal(result.status, 'CONFIRMED_FAILED');
if (mode === 'stop-before')
    assert.equal(result.status, 'NOT_STARTED');
if(recoveryCase==='sent-noexec'){assert.ok('evidence' in result);assert.equal(result.evidence.runSent,true);assert.equal(result.evidence.receipt.settlement,'not_started');assert.equal(result.evidence.receipt.reason,'stop_before_start');}
if (mode === 'stop-after')
    assert.equal(result.status, 'CANCELLED_CONFIRMED');
if ('ABCDEFGHI'.includes(mode) && mode.length === 1 || ['stop-before', 'unsupported', 'P'].includes(mode))
    assert.equal(result.projectExecs, 0);
if (['J', 'L', 'M', 'N', 'P'].includes(mode)) {
    assert.equal(result.status, 'UNKNOWN');
    assert.notEqual(code.caller.resources[0]?.state, 'released');
    const again = await runWorkspaceCallerCheck(root, {
        executionId: f.ids.execution, generationId, profileId: descriptor.id, checkKind: testKind ? 'tests' : 'typecheck'
    }, tools);
    assert.equal(again.projectExecs, 0);
    assert.equal(again.status, 'UNAVAILABLE');
}

if(['outscope-config','foreign-producer'].includes(mode)){assert.equal(result.status,'UNAVAILABLE');assert.equal(result.projectExecs,0);assert.equal(forbiddenReads,0);assert.equal(code.caller.checkJobs.length,0);}
if(mode==='I'){assert.equal('evidence' in result&&result.evidence.attempted,true);assert.equal('evidence' in result&&result.evidence.runSent,false);}
if(mode==='binary-output'){assert.ok('evidence' in result);assert.ok(Buffer.byteLength(JSON.stringify(result.evidence.receipt.stdout.text))<=16384);assert.ok(result.evidence.receipt.stdout.omittedBytes>0);}
if(mode==='dirty'){const snapshot=JSON.parse(await fs.readFile(path.join(root,'coding/tasks/workspace-artifacts',code.caller.checkJobs[0].snapshotRef.sha256),'utf8'));const entries=(await Promise.all(snapshot.manifestRef.map(async(r:{sha256:string})=>JSON.parse(await fs.readFile(path.join(root,'coding/tasks/workspace-artifacts',r.sha256),'utf8'))))).flat();const live=await fileHash(path.join(workspace,'src/main.ts')),head=(await exec('/usr/bin/git',['-C',workspace,'show','HEAD:src/main.ts'])).stdout;assert.notEqual(live,workspaceHash(head));assert.equal(entries.find(e=>e.relative==='src/main.ts').sha256,live);}
