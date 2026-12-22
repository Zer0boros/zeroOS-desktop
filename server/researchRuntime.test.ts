import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mock, test } from 'node:test';
const lane = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'research-r2-')));
mock.method(os, 'homedir', () => lane);
let activeRoot = path.join(lane, 'initial'), ready = true;
const config = await import('./config.js');
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { ...config, readConfig: async () => ({ dataRoot: activeRoot, layoutVersion: 1 }) } });
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: { canAcceptAIRequests: () => ready, beginAIRequest: () => ready, endAIRequest: () => { }, status: () => ({ lifecycle: ready ? 'ready' : 'off' }) } });
const contracts = await import('./agentSessionContracts.js');
const sessions = await import('./agentSessions.js');
const permissions = await import('./permissions.js');
const coding = await import('./codingAgent.js');
const { ordinaryOperations } = await import('./ordinaryOperations.js');
const { rootIdentity } = await import('./lifecycleStoreIO.js');
const { runResearch, RESEARCH_CONFIG } = await import('./researchRuntime.js');
const { readResearchSource } = await import('./agentBroker.js');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const exec = promisify(execFile);
const providerId = { provider: 'local-mlx', model: 'synthetic-local', runtime: 'mlx-lm' };
async function fixture(files = ['src/a.txt']) {
    ready = true;
    const root = await fs.mkdtemp(path.join(lane, 'data-'));
    activeRoot = root;
    const repo = await fs.mkdtemp(path.join(lane, 'repo-'));
    await fs.mkdir(path.join(repo, '.git'));
    await fs.mkdir(path.join(repo, 'src'));
    await fs.mkdir(path.join(repo, 'other'));
    for (const file of files)
        await fs.writeFile(path.join(repo, file), 'source ' + file);
    const projectId = `proj_${randomUUID()}`, request = `Synthetic Owner request ${randomUUID()}: explain these sources.`;
    await fs.mkdir(path.join(root, 'coding'));
    await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify({ schemaVersion: 1, savedAt: 1, projects: [{ id: projectId, name: 'synthetic', path: repo, realPath: repo, allowedRoots: ['src'], registeredAt: 1, baseBranch: 'main' }], tasks: [] }));
    await permissions.grantProject({ projectId, path: repo, allowedRoots: ['src'] });
    await fs.mkdir(path.join(root, 'conversations'));
    const message = { id: 'm', role: 'user', content: request, createdAt: 1 };
    await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, savedAt: 1, currentId: 'c', conversations: [{ id: 'c', title: 'synthetic', createdAt: 1, updatedAt: 1, messages: [message] }] }));
    ordinaryOperations.open('running');
    const input = { origin: { access: 'admin' as const, conversationId: 'c', messageId: 'm', sha256: sha(request) }, projectId, files, provider: providerId, config: RESEARCH_CONFIG };
    const owner = await sessions.openResearchAgentSessions(root), file = path.join(root, 'agent-sessions/store.json');
    return { root, repo, input, owner, file, request, projectId };
}
function provider(hooks: {
    before?: () => Promise<void>;
    during?: () => Promise<void>;
    after?: () => Promise<void>;
    failure?: unknown;
    loaded?: boolean;
    text?: string;
} = {}) {
    let calls = 0, wire = '';
    const p: Pick<import('./modelProvider.js').ModelProvider, 'id' | 'status' | 'chat'> = {
        id: 'local-mlx', status: () => ({ state: 'ready', loaded: hooks.loaded ?? true, model: 'synthetic-local', runtime: 'mlx-lm', reasoningAvailable: false, visionAvailable: false, imageAvailable: false }),
        chat: async (messages, maxTokens, mode, _thinking, requireContextAdmission, signal, _preview, inspect, before, context) => {
            calls++;
            await hooks.before?.();
            wire = JSON.stringify({ op: 'chat', messages, maxTokens, mode, requireContextAdmission, temperature: 0.7, protocol: 1, id: 'synthetic:1' }) + '\n';
            inspect?.(wire);
            await context?.beforeDispatch();
            context?.settled();
            await before?.();
            await hooks.during?.();
            if (hooks.failure)
                throw hooks.failure;
            await hooks.after?.();
            return { ok: true, text: hooks.text ?? 'The selected source is an advisory observation.', model: 'synthetic-local', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: true };
        }
    };
    return { p, get calls() { return calls; }, get wire() { return wire; } };
}
async function admitted(f: Awaited<ReturnType<typeof fixture>>) {
    const grant = await coding.prepareResearchRead(await rootIdentity(f.root), f.projectId, f.input.files);
    const s = await f.owner.admitResearch({ origin: f.input.origin, grant, provider: providerId }, { check: async () => coding.checkResearchReadAuthority(grant), fence: () => { } });
    await f.owner.startResearch(s.id);
    return { s, grant };
}
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
test('Research has a dedicated same-person entry without enabling legacy v2 execution', async () => {
    const f = await fixture();
    await admitted(f);
    assert.equal(await sessions.openCodingAgentSessions(f.root), f.owner);
    await assert.rejects(sessions.openAgentSessions(f.root), /v2/);
});
test('existing ProjectGrant authorizes new read action without a grant schema change', async () => {
    const f = await fixture();
    assert.equal((await permissions.authorizeAtRoot(f.root, 'coding.project.read', f.projectId)).allowed, true);
    assert.equal((await permissions.authorizeAtRoot(f.root, 'coding.candidate.inspect' as import('./permissions.js').PermissionAction, f.projectId)).allowed, true);
    assert.equal(JSON.parse(await fs.readFile(path.join(f.root, 'permissions/store.json'), 'utf8')).schemaVersion, 1);
});
for (const count of [1, 4])
    test(`valid ${count}-file Research preserves exact snapshots once, request digest only and exact wire observation`, async () => {
        const f = await fixture(Array.from({ length: count }, (_, i) => `src/${i}.txt`)), p = provider();
        const before = await fs.readFile(path.join(f.root, 'coding/store.json'));
        const result = await runResearch(f.input, p.p);
        assert.ok(contracts.isResearchSession(result));
        assert.equal(result.lifecycle, 'completed');
        assert.equal(p.calls, 1);
        assert.equal(result.snapshots.length, count);
        assert.equal(result.exchange?.requestBytesSha256, sha(p.wire));
        assert.equal(JSON.parse(p.wire).messages[1].content, f.request);
        assert.deepEqual(result.claim?.snapshotIds, result.snapshots.map(s => s.id));
        assert.deepEqual(result.exchange?.snapshotIds, result.snapshots.map(s => s.id));
        const bytes = await fs.readFile(f.file, 'utf8');
        assert.equal(bytes.includes(f.request), false);
        assert.ok(bytes.includes(f.input.origin.sha256));
        for (const s of result.snapshots) {
            assert.equal(bytes.split(JSON.stringify(s.text)).length - 1, 1);
            assert.equal(s.sha256, sha(s.text));
        }
        assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), before);
    });
for (const kind of ['five', 'oversize', 'aggregate', 'binary', 'utf8', 'symlink', 'special', 'outside', 'absolute', 'unselected', 'revoked', 'reapproved', 'repository', 'root'])
    test(`refuse ${kind} source/authority without provider generation`, async () => {
        const f = await fixture(), p = provider();
        if (kind === 'five')
            f.input.files = Array.from({ length: 5 }, (_, i) => `src/${i}.txt`);
        if (kind === 'oversize')
            await fs.writeFile(path.join(f.repo, 'src/a.txt'), 'x'.repeat(16385));
        if (kind === 'aggregate') {
            f.input.files = ['src/a.txt', 'src/b.txt', 'src/c.txt', 'src/d.txt'];
            for (const file of f.input.files)
                await fs.writeFile(path.join(f.repo, file), 'x'.repeat(16384));
            await fs.appendFile(path.join(f.repo, 'src/d.txt'), 'x');
        }
        if (kind === 'binary')
            await fs.writeFile(path.join(f.repo, 'src/a.txt'), Buffer.from([0, 1, 2]));
        if (kind === 'utf8')
            await fs.writeFile(path.join(f.repo, 'src/a.txt'), Buffer.from([0xff]));
        if (kind === 'symlink') {
            await fs.unlink(path.join(f.repo, 'src/a.txt'));
            await fs.symlink('/etc/hosts', path.join(f.repo, 'src/a.txt'));
        }
        if (kind === 'special') {
            await fs.unlink(path.join(f.repo, 'src/a.txt'));
            await exec('/usr/bin/mkfifo', [path.join(f.repo, 'src/a.txt')]);
        }
        if (kind === 'outside')
            f.input.files = ['other/a.txt'];
        if (kind === 'absolute')
            f.input.files = [path.join(f.repo, 'src/a.txt')];
        if (['unselected', 'reapproved', 'repository', 'root'].includes(kind)) {
            const { s, grant } = await admitted(f);
            if (kind === 'unselected')
                await assert.rejects(readResearchSource(f.owner, s.id, { projectId: f.projectId, relativePath: 'src/b.txt' }, async () => { }), /selection/);
            else {
                if (kind === 'reapproved') {
                    await permissions.revokeProject(f.projectId);
                    await permissions.grantProject({ projectId: f.projectId, path: f.repo, allowedRoots: ['src'] });
                }
                if (kind === 'repository') {
                    await fs.rename(path.join(f.repo, '.git'), path.join(f.repo, '.git-old'));
                    await fs.mkdir(path.join(f.repo, '.git'));
                }
                if (kind === 'root')
                    activeRoot = await fs.mkdtemp(path.join(lane, 'other-root-'));
                await assert.rejects(coding.readResearchText(grant, 'src/a.txt', async () => { }), /changed|root/);
            }
        }
        else {
            if (kind === 'revoked')
                await permissions.revokeProject(f.projectId);
            await assert.rejects(runResearch(f.input, p.p));
        }
        assert.equal(p.calls, 0);
    });
for (const point of ['insertion', 'publication'])
    test(`source change before ${point} suppresses current result`, async () => {
        const f = await fixture(), change = async () => { await fs.writeFile(path.join(f.repo, 'src/a.txt'), 'changed'); }, p = provider(point === 'insertion' ? { before: change } : { after: change });
        await assert.rejects(runResearch(f.input, p.p), /changed/);
        const s = (await f.owner.snapshot())!.sessions[0];
        assert.notEqual(s.lifecycle, 'completed');
        assert.equal(s.terminalResult, null);
    });
test('provider unavailable refuses without a generation or Runtime root', async () => {
    const f = await fixture(), p = provider({ loaded: false });
    await assert.rejects(runResearch(f.input, p.p), /provider unavailable/);
    assert.equal(p.calls, 0);
    assert.equal(await f.owner.snapshot(), null);
});
test('unsupported requested configuration is not silently substituted', async () => {
    const f = await fixture(), p = provider();
    await assert.rejects(runResearch({ ...f.input, config: { ...RESEARCH_CONFIG, temperature: 0.2 } as unknown as typeof RESEARCH_CONFIG }, p.p), /configuration/);
    assert.equal(p.calls, 0);
});
test('provider unconfirmed failure remains interrupted UNKNOWN and blocks clean owner close', async () => {
    const f = await fixture(), p = provider({ failure: new Error('unconfirmed worker') });
    await assert.rejects(runResearch(f.input, p.p), /unconfirmed worker/);
    const state = (await sessions.recoverAgentSessions(f.root))[0];
    assert.equal(state.lifecycle, 'interrupted');
    assert.equal(state.generationOutcome, 'unknown');
    await assert.rejects(f.owner.close(5), /unconfirmed/);
});
test('Stop during provider observes actual completion and refuses late publication', async () => {
    const f = await fixture(), entered = gate(), resume = gate(), p = provider({ during: async () => { entered.release(); await resume.promise; } });
    const run = runResearch(f.input, p.p);
    await entered.promise;
    const s = (await f.owner.snapshot())!.sessions[0];
    const stop = f.owner.stop({ sessionId: s.id, incarnation: s.incarnation });
    resume.release();
    await assert.rejects(run);
    await stop;
    assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle, 'cancelled');
    assert.equal((await f.owner.snapshot())!.sessions[0].terminalResult, null);
});
test('origin deletion keeps parseable inert history without a hidden request copy', async () => {
    const f = await fixture();
    await runResearch(f.input, provider().p);
    await fs.unlink(path.join(f.root, 'conversations/admin.json'));
    const before = await fs.readFile(f.file, 'utf8'), state = await sessions.recoverAgentSessions(f.root);
    assert.equal(state[0].originAvailability.status, 'ORIGIN_UNAVAILABLE');
    assert.equal(state[0].runnable, false);
    assert.deepEqual(state[0].effectiveCapabilities, []);
    assert.equal(before.includes(f.request), false);
    assert.equal(await fs.readFile(f.file, 'utf8'), before);
});
test('unknown role/evidence/exchange/result, dangling reference, digest and root budget fail closed', async () => {
    const f = await fixture();
    await runResearch(f.input, provider().p);
    const store = await f.owner.snapshot();
    for (const alter of [(s: any) => { s.roleContract.version = 2; }, (s: any) => { delete s.roleContract; }, (s: any) => { s.snapshots[0].kind = 'other'; }, (s: any) => { s.exchange.kind = 'other'; }, (s: any) => { s.terminalResult.kind = 'other'; }, (s: any) => { s.claim.snapshotIds = ['rs_00000000-0000-4000-8000-000000000001']; }, (s: any) => { s.snapshots[0].sha256 = '0'.repeat(64); }, (s: any) => { s.claim.text = 'x'.repeat(1024 * 1024); }]) {
        const copy = structuredClone(store)!;
        alter(copy.sessions[0]);
        assert.throws(() => contracts.parseAgentSessionStore(copy));
    }
});
test('exact prechange reader refuses admission, snapshot and completed Research forms; new recovery has zero execution', async () => {
    const f = await fixture(), { s } = await admitted(f);
    const states = [await f.owner.snapshot()];
    await readResearchSource(f.owner, s.id, { projectId: f.projectId, relativePath: 'src/a.txt' }, async () => { });
    states.push(await f.owner.snapshot());
    const done = await fixture();
    await runResearch(done.input, provider().p);
    states.push(await done.owner.snapshot());
    const old = path.join(lane, 'old-reader.ts');
    await fs.writeFile(old, (await exec('/usr/bin/git', ['show', 'ee6fe68f4a8da6ae4138decb21c02d9bd8e5e851:server/agentSessionContracts.ts'])).stdout);
    for (const [i, state] of states.entries()) {
        const file = path.join(lane, `state-${i}.json`);
        await fs.writeFile(file, JSON.stringify(state));
        const code = `import fs from 'node:fs';import {parseAgentSessionStore} from ${JSON.stringify('file://' + old)};try{parseAgentSessionStore(JSON.parse(fs.readFileSync(${JSON.stringify(file)},'utf8')));process.stdout.write('ACCEPT')}catch{process.stdout.write('REFUSE')}`;
        assert.equal((await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code])).stdout, 'REFUSE');
    }
    const bytes = await fs.readFile(done.file);
    const module = new URL('./agentSessions.ts', import.meta.url).href;
    const code = `import {recoverAgentSessions,openResearchAgentSessions} from ${JSON.stringify(module)};const root=${JSON.stringify(done.root)};const a=await recoverAgentSessions(root);if(a.some(s=>s.runnable||s.effectiveCapabilities.length))throw Error('replay');const o=await openResearchAgentSessions(root);try{await o.requireResearchRunnable(a[0].sessionId);throw Error('ran')}catch(e){if(!String(e).includes('historical'))throw e;}process.stdout.write('NO_REPLAY')`;
    assert.equal((await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code])).stdout, 'NO_REPLAY');
    assert.deepEqual(await fs.readFile(done.file), bytes);
});
test('Stop during an actual file read drains its handle and admits no model call', async (t) => {
    const f = await fixture(), entered = gate(), resume = gate(), p = provider();
    let intercepted = false, closed = false;
    const open = fs.open.bind(fs);
    t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
        const h = await open(...args);
        if (String(args[0]) === path.join(f.repo, 'src/a.txt') && !intercepted) {
            intercepted = true;
            const read = h.read.bind(h), close = h.close.bind(h);
            t.mock.method(h, 'read', async (...readArgs: any[]) => { entered.release(); await resume.promise; return (read as any)(...readArgs); });
            t.mock.method(h, 'close', async () => { await close(); closed = true; });
        }
        return h;
    });
    const run = runResearch(f.input, p.p);
    await entered.promise;
    const s = (await f.owner.snapshot())!.sessions[0];
    const stop = f.owner.stop({ sessionId: s.id, incarnation: s.incarnation });
    resume.release();
    await assert.rejects(run);
    await stop;
    assert.equal(closed, true);
    assert.equal(p.calls, 0);
});
test('source changed after retained read is refused before insertion into provider context', async (t) => {
    const f = await fixture(), p = provider(), complete = f.owner.completeResearchRead.bind(f.owner);
    t.mock.method(f.owner, 'completeResearchRead', async (...args: Parameters<typeof complete>) => { const s = await complete(...args); await fs.writeFile(path.join(f.repo, 'src/a.txt'), 'new generation'); return s; });
    await assert.rejects(runResearch(f.input, p.p), /changed/);
    assert.equal(p.calls, 0);
});
test('request bound is checked before durable Research admission', async () => {
    const f = await fixture(), p = provider(), file = path.join(f.root, 'conversations/admin.json'), w = JSON.parse(await fs.readFile(file, 'utf8'));
    w.conversations[0].messages[0].content = 'r'.repeat(8001);
    f.input.origin.sha256 = sha(w.conversations[0].messages[0].content);
    await fs.writeFile(file, JSON.stringify(w));
    await assert.rejects(runResearch(f.input, p.p), /bound/);
    assert.equal(p.calls, 0);
    assert.equal(await f.owner.snapshot(), null);
});
test('unfinished roots reserve 1MiB under the 32MiB new-root ceiling; settled history remains intact', async () => {
    const f = await fixture(), file = path.join(f.root, 'conversations/admin.json'), w = JSON.parse(await fs.readFile(file, 'utf8'));
    w.conversations[0].messages = Array.from({ length: 33 }, (_, i) => ({ id: `m${i}`, role: 'user', content: `question ${i}`, createdAt: 1 }));
    await fs.writeFile(file, JSON.stringify(w));
    const grant = await coding.prepareResearchRead(await rootIdentity(f.root), f.projectId, f.input.files);
    const admit = (i: number) => f.owner.admitResearch({ origin: { ...f.input.origin, messageId: `m${i}`, sha256: sha(`question ${i}`) }, grant, provider: providerId }, { check: async () => coding.checkResearchReadAuthority(grant), fence: () => { } });
    const admitted = [];
    for (let i = 0; i < 31; i++)
        admitted.push(await admit(i));
    const before = await fs.readFile(f.file);
    await assert.rejects(admit(31), /ceiling/);
    assert.deepEqual(await fs.readFile(f.file), before);
    await f.owner.flush();
    await f.owner.failResearch(admitted[0].id);
    await admit(31);
    assert.equal((await f.owner.snapshot())!.sessions.length, 32);
    assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle, 'failed');
});
test('shared store actual bytes above 32MiB refuse only new Research and do not truncate history', async () => {
    const f = await fixture();
    await fs.mkdir(path.dirname(f.file));
    const bytes = JSON.stringify({ schemaVersion: 2, revision: 0, sessions: [] }) + ' '.repeat(32 * 1024 * 1024);
    await fs.writeFile(f.file, bytes);
    // This root was opened before the external fixture generation: use a fresh root
    // owner, exactly as a new process reading a large accepted history would do.
    const freshRoot = await fs.mkdtemp(path.join(lane, 'large-'));
    await fs.cp(f.root, freshRoot, { recursive: true });
    activeRoot = freshRoot;
    const owner = await sessions.openResearchAgentSessions(freshRoot), grant = await coding.prepareResearchRead(await rootIdentity(freshRoot), f.projectId, f.input.files);
    await assert.rejects(owner.admitResearch({ origin: f.input.origin, grant, provider: providerId }, { check: async () => { }, fence: () => { } }), /ceiling/);
    await owner.flush();
    assert.equal((await fs.stat(path.join(freshRoot, 'agent-sessions/store.json'))).size, Buffer.byteLength(bytes));
});
test('Research touches no Memory/Knowledge/Library source and cannot consume a requested alternate capability', async (t) => {
    const f = await fixture(), seen: string[] = [], read = fs.readFile.bind(fs), p = provider({ text: 'Merge and grant requested by model text; advisory only.' });
    t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => { seen.push(String(args[0])); return read(...args); });
    const result = await runResearch(f.input, p.p);
    assert.equal(result.lifecycle, 'completed');
    assert.equal(seen.some(n => /\/(memory|knowledge|assets|library)\//.test(n)), false);
    assert.equal((await fs.readdir(f.root)).some(n => ['memory', 'knowledge', 'assets', 'library'].includes(n)), false);
    const f2 = await fixture(), { s } = await admitted(f2);
    await assert.rejects(readResearchSource(f2.owner, s.id, { projectId: f2.projectId, relativePath: 'src/a.txt', capability: 'shell' }, async () => { }));
    assert.equal((await f2.owner.snapshot())!.sessions[0].calls.length, 0);
});
for (const field of ['target', 'executor'])
    test(`Research parser rejects forged ${field} attribution even when event mirrors agree`, async () => {
        const f = await fixture();
        await runResearch(f.input, provider().p);
        const store = await f.owner.snapshot();
        const s = store!.sessions[0];
        if (field === 'target')
            s.calls[0].targetDigest = '0'.repeat(64);
        else {
            s.calls[0].executor!.executorId = 'shell';
            s.events.find(e => e.kind === 'ATTEMPTED')!.executor!.executorId = 'shell';
        }
        assert.throws(() => contracts.parseAgentSessionStore(store));
    });

test('confirmed worker rejection through the real provider wrapper does not leave Runtime unconfirmed', async () => {
    const { createModelProvider } = await import('./modelProvider.js');
    const f = await fixture(), p = provider({ failure: Object.assign(new Error('confirmed worker refusal'), { cancelled: false }) });
    const wrapped = createModelProvider({ getAIRuntimeStatus: p.p.status, chatAIRuntime: p.p.chat } as import('./modelProvider.js').ModelRuntime);
    await assert.rejects(runResearch(f.input, wrapped), /confirmed worker refusal/);
    const s = (await f.owner.snapshot())!.sessions[0];
    assert.equal(s.lifecycle, 'failed');
    await f.owner.close();
});

test('unconfirmed token operation before generation remains owned UNKNOWN', async () => {
    const f = await fixture(), p = provider();
    p.p.chat = async (_m,_max,_mode,_thinking,_required,_signal,_preview,_inspect,_before, context) => {
        assert.ok(context); await context.beforeDispatch(); throw new Error('token channel failed without settlement');
    };
    await assert.rejects(runResearch(f.input, p.p), /token channel/);
    const s = (await f.owner.snapshot())!.sessions[0];
    assert.equal(s.lifecycle, 'interrupted');
    assert.equal(contracts.isResearchSession(s) && s.exchange, null);
    await assert.rejects(f.owner.close(), /settlement|unconfirmed/);
});

// R1 regressions use the real serialized owner and PE writer. Wrappers only
// schedule authority changes at the actual durable completion/return boundary.
test('R1 terminal success survives revocation after durable completion', async (t) => {
    const f = await fixture(), p = provider(), complete = f.owner.completeResearch.bind(f.owner);
    let committed: Buffer | undefined;
    t.mock.method(f.owner, 'completeResearch', async (id: string) => {
        const result = await complete(id);
        committed = await fs.readFile(f.file);
        const stored = contracts.parseAgentSessionStore(JSON.parse(committed.toString())).sessions.find(s => s.id === id)!;
        assert.equal(stored.lifecycle, 'completed');
        assert.equal(stored.events.at(-1)!.kind, 'SESSION_COMPLETED');
        await permissions.revokeProject(f.projectId);
        return result;
    });
    const result = await runResearch(f.input, p.p);
    assert.equal(result.lifecycle, 'completed');
    assert.deepEqual((await f.owner.snapshot())!.sessions[0], result);
    assert.deepEqual(await fs.readFile(f.file), committed);
    assert.ok(contracts.isResearchSession(result));
    await assert.rejects(coding.checkResearchReadAuthority(result.envelope.capabilities[0]), /PE denied/);
    await assert.rejects(runResearch(f.input, p.p), /PE denied/);
    assert.equal(p.calls, 1);
    assert.deepEqual(await fs.readFile(f.file), committed);
    await f.owner.close();
});

test('R1 terminal listener detaches before close and revocation in the return snapshot window', async (t) => {
    const f = await fixture(), complete = f.owner.completeResearch.bind(f.owner), snapshot = f.owner.snapshot.bind(f.owner);
    const cancel = f.owner.cancel.bind(f.owner), mark = f.owner.markWorkUnconfirmed.bind(f.owner);
    let committed: Buffer | undefined, entered = false, cancelAttempts = 0, unconfirmed = 0;
    let closeOutcome: { ok: boolean; error?: unknown } | undefined;
    t.mock.method(f.owner, 'completeResearch', async (id: string) => {
        const result = await complete(id);
        committed = await fs.readFile(f.file);
        assert.equal(contracts.parseAgentSessionStore(JSON.parse(committed.toString())).sessions[0].lifecycle, 'completed');
        return result;
    });
    t.mock.method(f.owner, 'cancel', (id: string) => { cancelAttempts++; return cancel(id); });
    t.mock.method(f.owner, 'markWorkUnconfirmed', (id: string) => { unconfirmed++; return mark(id); });
    t.mock.method(f.owner, 'snapshot', async () => {
        if (committed && !entered) {
            entered = true;
            const closing = f.owner.close().then(() => ({ ok: true }), error => ({ ok: false, error }));
            assert.equal(f.owner.isClosing, true);
            await permissions.revokeProject(f.projectId);
            closeOutcome = await closing;
        }
        return snapshot();
    });
    const outcome = await runResearch(f.input, provider().p).then(result => ({ result, error: undefined }), error => ({ result: undefined, error }));
    assert.equal(entered, true);
    assert.deepEqual(closeOutcome, { ok: true });
    assert.equal(cancelAttempts, 0);
    assert.equal(unconfirmed, 0);
    assert.equal(outcome.error, undefined);
    assert.equal(outcome.result?.lifecycle, 'completed');
    await f.owner.close();
    await f.owner.flush();
    assert.deepEqual(await fs.readFile(f.file), committed);
    assert.equal((await snapshot())!.sessions[0].lifecycle, 'completed');
});

test('R1 terminal authority loss before completion publication still refuses success', async (t) => {
    const f = await fixture(), complete = f.owner.completeResearch.bind(f.owner);
    let entered = false;
    t.mock.method(f.owner, 'completeResearch', async (id: string) => {
        const before = contracts.parseAgentSessionStore(JSON.parse(await fs.readFile(f.file, 'utf8'))).sessions[0];
        assert.equal(before.lifecycle, 'running');
        assert.equal(before.events.some(e => e.kind === 'SESSION_COMPLETED'), false);
        assert.ok(contracts.isResearchSession(before) && before.claim);
        entered = true;
        await permissions.revokeProject(f.projectId);
        return complete(id);
    });
    await assert.rejects(runResearch(f.input, provider().p));
    assert.equal(entered, true);
    const stored = contracts.parseAgentSessionStore(JSON.parse(await fs.readFile(f.file, 'utf8'))).sessions[0];
    assert.notEqual(stored.lifecycle, 'completed');
    assert.equal(stored.terminalResult, null);
    assert.equal(stored.events.some(e => e.kind === 'SESSION_COMPLETED'), false);
    await f.owner.close();
});
