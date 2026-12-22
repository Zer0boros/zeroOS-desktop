import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { coding, controls, fixture, sessions, supervisor, config, home, fs, path } from './codingRuntimeLifecycle.fixture.js';
// Consumer imports must follow the fixture's HOME mock; their config dependency
// captures HOME at module load. Assert isolation before any mutable fixture call.
assert.equal(config.configFilePath(), path.join(home, '.zeroos/config.json'));
const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js');
const { inventory, validateDestination } = await import('./relocationValidation.js');
const { qualifyRestoredRoot } = await import('./restoreQualification.js');
const { createBackupService } = await import('./backup.js');
const { captureDataRoot } = await import('./backupCapture.js');
const { OrdinaryOperations } = await import('./ordinaryOperations.js');
test('actual consumers accept old history and all Research stages; reject unsupported Research without dispatch', async (t) => {
    const f = await fixture();
    const task = await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Synthetic v2 parser source' });
    assert.equal(task.status, 'review_ready');
    const original = await sessions.validateAgentSessions(f.root);
    assert.equal(original!.schemaVersion, 2);
    assert.equal(original!.sessions[0].lifecycle, 'completed');
    const { runResearch, RESEARCH_CONFIG } = await import('./researchRuntime.js');
    const owner = await sessions.openResearchAgentSessions(f.root);
    let admitted: Awaited<ReturnType<typeof owner.snapshot>>, snapshot: typeof admitted;
    const admit = owner.admitResearch.bind(owner), complete = owner.completeResearchRead.bind(owner);
    t.mock.method(owner, 'admitResearch', async (...args: Parameters<typeof admit>) => { const s = await admit(...args); admitted = await owner.snapshot(); return s; });
    t.mock.method(owner, 'completeResearchRead', async (...args: Parameters<typeof complete>) => { const s = await complete(...args); snapshot = await owner.snapshot(); return s; });
    const request = 'Synthetic Research consumer question';
    await fs.mkdir(path.join(f.root, 'conversations'), { recursive: true });
    await fs.writeFile(path.join(f.root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, savedAt: 1, currentId: 'research', conversations: [{ id: 'research', title: 'fixture', createdAt: 1, updatedAt: 1, messages: [{ id: 'question', role: 'user', content: request, createdAt: 1 }] }] }));
    const provider: Pick<import('./modelProvider.js').ModelProvider, 'id' | 'status' | 'chat'> = {
        id: 'local-mlx', status: () => ({ state: 'ready', loaded: true, model: 'synthetic', runtime: 'mlx-lm', reasoningAvailable: false, visionAvailable: false, imageAvailable: false }),
        chat: async (messages, maxTokens, mode, _budget, requireContextAdmission, _signal, _preview, inspect, before, context) => {
            inspect?.(JSON.stringify({ op: 'chat', messages, maxTokens, mode, requireContextAdmission, temperature: 0.7, protocol: 1, id: 'consumer:1' }) + '\n');
            await context?.beforeDispatch();
            context?.settled();
            await before?.();
            return { ok: true, text: 'Synthetic source assessment', model: 'synthetic', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: true };
        },
    };
    await runResearch({ origin: { access: 'admin', conversationId: 'research', messageId: 'question', sha256: createHash('sha256').update(request).digest('hex') }, projectId: f.project.id, files: ['src/base.txt'], provider: { provider: 'local-mlx', model: 'synthetic', runtime: 'mlx-lm' }, config: RESEARCH_CONFIG }, provider);
    const research = await owner.snapshot();
    supervisor.stop();
    await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'off');
    const effects = [controls.providerCalls, controls.worktreeAdds, controls.patchEffects];
    const runtimeRelative = 'agent-sessions/store.json';
    // Backup requires a real destination under the disposable fixture HOME.
    await fs.mkdir(path.join(home, 'Desktop'), {recursive:true});
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
    for (const kind of ['absence', 'v1', 'v2', 'research-admitted', 'research-snapshot', 'research-completed', 'malformed-research', 'unknown-research-version'] as const) {
        const temporaryPath = await fs.mkdtemp(path.join(home, `parser-${kind}-`)), root = path.join(temporaryPath, 'ZeroOS');
        await fs.cp(f.root, root, { recursive: true });
        const runtimeFile = path.join(root, runtimeRelative);
        await fs.writeFile(runtimeFile, JSON.stringify(kind === 'research-admitted' ? admitted! : kind === 'research-snapshot' ? snapshot! : kind.includes('research') ? research : original));
        // Same portable root contract used by agentSessionIntegration.fixture.
        for (const directory of ['assets', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'permissions', 'projects']) {
            await fs.mkdir(path.join(root, directory), { recursive: true });
        }
        await fs.writeFile(path.join(root, '.zeroos-root'), ''); // Portable Restore/relocation fixture marker.
        await fs.writeFile(path.join(root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-03T00:00:00Z' }));
        await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, revision: 0, access: 'admin', currentId: '', conversations: [], savedAt: 1 }));
        if (kind === 'absence' || kind === 'v1')
            await fs.rm(path.join(root, 'agent-sessions'), { recursive: true });
        if (kind === 'v1') {
            const content = 'Synthetic historical Runtime source';
            await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 0,
                currentId: 'c_old', savedAt: 1, conversations: [{ id: 'c_old', title: 'Historical fixture', createdAt: 1, updatedAt: 1,
                        messages: [{ id: 'm_old', role: 'user', content, createdAt: 1 }] }] }));
            const owner = await sessions.openAgentSessions(root);
            await owner.admit({ origin: { access: 'admin', conversationId: 'c_old', messageId: 'm_old', sha256: createHash('sha256').update(content).digest('hex') },
                envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [] }, provider: null });
            await sessions.closeAgentSessionAdmission(root);
        }
        if (kind === 'malformed-research' || kind === 'unknown-research-version') {
            const store = JSON.parse(await fs.readFile(runtimeFile, 'utf8'));
            if (kind === 'malformed-research')
                store.sessions[1].claim.snapshotIds = ['missing'];
            else
                store.sessions[1].roleContract.version = 999;
            await fs.writeFile(runtimeFile, JSON.stringify(store));
        }
        const before = await inventory(root), expectedValid = kind !== 'malformed-research' && kind !== 'unknown-research-version';
        if (expectedValid) {
            await validateLifecycleIntegrity(root);
            await validateDestination(root, before);
        }
        else {
            await assert.rejects(validateLifecycleIntegrity(root));
            await assert.rejects(validateDestination(root, before));
        }
        const restore = await qualifyRestoredRoot({ root, temporaryPath, backupName: `synthetic-${kind}`,
            recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-03T00:00:00Z', includedRuntime: false,
                runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
        const runtimeService = restore.services.find(s => s.service === 'Agent Runtime');
        assert.ok(runtimeService);
        assert.equal(runtimeService.status, expectedValid ? 'PASS' : 'FAIL', JSON.stringify(restore));
        if (expectedValid)
            assert.equal(restore.overall, 'PASS', JSON.stringify(restore));
        const operations = new OrdinaryOperations();
        operations.open('off');
        let captured = 0, packaging = 0;
        const service = createBackupService({ homeDir: home, repoRoot, stateFile: path.join(temporaryPath, 'backup-status.json'),
            resolveConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), operationCoordinator: operations,
            flushPersistentWrites: async () => { }, audit: { append: async () => { } },
            capture: async (sourceRoot, options) => {
                captured++;
                const stage = await captureDataRoot(sourceRoot, { ...options, temporaryRoot: temporaryPath });
                assert.deepEqual(await inventory(stage.dataRoot), before, `${kind}: actual staged capture is byte-preserved`);
                return stage;
            },
            runner: async () => { packaging++; return { exitCode: 1, stdout: '', stderr: 'Synthetic stop after parser/capture qualification; archive scripts not invoked' }; },
        });
        const start=await service.start(); assert.equal(start.accepted, true, start.status.error ?? undefined);
        await service.waitForCurrentRun();
        assert.equal(captured, expectedValid ? 1 : 0, `${kind}: Backup validates Runtime before staged copy`);
        assert.equal(packaging, expectedValid ? 1 : 0);
        if (expectedValid)
            assert.match(service.peek().error!, /Synthetic stop after parser/);
        assert.deepEqual(await inventory(root), before, `${kind}: no conversion, truncation, repair or migration on read`);
        assert.deepEqual([controls.providerCalls, controls.worktreeAdds, controls.patchEffects], effects, `${kind}: no candidate/provider invocation`);
        if (kind === 'absence')
            assert.equal(await sessions.validateAgentSessions(root), null);
        if (kind === 'v1')
            assert.equal((await sessions.validateAgentSessions(root))!.schemaVersion, 1);
        if (kind === 'v2' || kind.startsWith('research'))
            assert.equal((await sessions.validateAgentSessions(root))!.schemaVersion, 2);
        if (kind.startsWith('research')) {
            const recovered = await sessions.recoverAgentSessions(root);
            assert.deepEqual(recovered[1].originAvailability, { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' });
            assert.equal(recovered[1].runnable, false);
            assert.deepEqual(recovered[1].effectiveCapabilities, []);
        }
    }
});
