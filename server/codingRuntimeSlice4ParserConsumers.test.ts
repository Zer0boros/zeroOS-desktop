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

test('all actual parser consumers preserve absence, v1, v2 and soft Coding origins; malformed/unknown stores refuse without execution', async () => {
  const f = await fixture();
  const task = await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Synthetic v2 parser source' });
  assert.equal(task.status, 'review_ready'); const original = await sessions.validateAgentSessions(f.root);
  assert.equal(original!.schemaVersion, 2); assert.equal(original!.sessions[0].lifecycle, 'completed');
  supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
  const effects = [controls.providerCalls, controls.worktreeAdds, controls.patchEffects];
  const runtimeRelative = 'agent-sessions/store.json';
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  for (const kind of ['absence', 'v1', 'v2', 'malformed-v2', 'unknown-version', 'soft-origin'] as const) {
    const temporaryPath = await fs.mkdtemp(path.join(home, `parser-${kind}-`)), root = path.join(temporaryPath, 'ZeroOS');
    await fs.cp(f.root, root, { recursive: true }); const runtimeFile = path.join(root, runtimeRelative);
    // Same portable root contract used by agentSessionIntegration.fixture.
    for (const directory of ['assets', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'permissions', 'projects']) {
      await fs.mkdir(path.join(root, directory), { recursive: true });
    }
    await fs.writeFile(path.join(root, '.zeroos-root'), ''); // Portable Restore/relocation fixture marker.
    await fs.writeFile(path.join(root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-03T00:00:00Z' }));
    await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, revision: 0, access: 'admin', currentId: '', conversations: [], savedAt: 1 }));
    if (kind === 'absence' || kind === 'v1') await fs.rm(path.join(root, 'agent-sessions'), { recursive: true });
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
    if (kind === 'malformed-v2' || kind === 'unknown-version') {
      const store = JSON.parse(await fs.readFile(runtimeFile, 'utf8'));
      if (kind === 'unknown-version') store.schemaVersion = 999;
      else delete store.sessions[0].origin.submission;
      await fs.writeFile(runtimeFile, JSON.stringify(store));
    }
    if (kind === 'soft-origin') {
      const codingFile = path.join(root, 'coding/store.json'), store = JSON.parse(await fs.readFile(codingFile, 'utf8'));
      store.tasks = []; await fs.writeFile(codingFile, JSON.stringify(store));
    }
    const before = await inventory(root), expectedValid = kind !== 'malformed-v2' && kind !== 'unknown-version';
    if (expectedValid) {
      await validateLifecycleIntegrity(root); await validateDestination(root, before);
    } else {
      await assert.rejects(validateLifecycleIntegrity(root)); await assert.rejects(validateDestination(root, before));
    }
    const restore = await qualifyRestoredRoot({ root, temporaryPath, backupName: `synthetic-${kind}`,
      recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-03T00:00:00Z', includedRuntime: false,
        runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
    const runtimeService = restore.services.find(s => s.service === 'Agent Runtime'); assert.ok(runtimeService);
    assert.equal(runtimeService.status, expectedValid ? 'PASS' : 'FAIL', JSON.stringify(restore));
    if (expectedValid) assert.equal(restore.overall, 'PASS', JSON.stringify(restore));
    const operations = new OrdinaryOperations(); operations.open('off'); let captured = 0, packaging = 0;
    const backupHome = path.join(temporaryPath, 'backup-home');
    await fs.mkdir(path.join(backupHome, 'Desktop'), { recursive: true });
    const service = createBackupService({ homeDir: backupHome, repoRoot, stateFile: path.join(temporaryPath, 'backup-status.json'),
      resolveConfig: async () => ({ dataRoot: root, layoutVersion: 1 }), operationCoordinator: operations,
      flushPersistentWrites: async () => {}, audit: { append: async () => {} },
      capture: async (sourceRoot, options) => {
        captured++; const stage = await captureDataRoot(sourceRoot, { ...options, temporaryRoot: temporaryPath });
        assert.deepEqual(await inventory(stage.dataRoot), before, `${kind}: actual staged capture is byte-preserved`);
        return stage;
      },
      runner: async () => { packaging++; return { exitCode: 1, stdout: '', stderr: 'Synthetic stop after parser/capture qualification; archive scripts not invoked' }; },
    });
    const started = await service.start(); assert.equal(started.accepted, true, kind + ": " + started.status.error); await service.waitForCurrentRun();
    assert.equal(captured, expectedValid ? 1 : 0, `${kind}: Backup validates Runtime before staged copy`);
    assert.equal(packaging, expectedValid ? 1 : 0);
    if (expectedValid) assert.match(service.peek().error!, /Synthetic stop after parser/);
    assert.deepEqual(await inventory(root), before, `${kind}: no conversion, truncation, repair or migration on read`);
    assert.deepEqual([controls.providerCalls, controls.worktreeAdds, controls.patchEffects], effects, `${kind}: no candidate/provider invocation`);
    if (kind === 'absence') assert.equal(await sessions.validateAgentSessions(root), null);
    if (kind === 'v1') assert.equal((await sessions.validateAgentSessions(root))!.schemaVersion, 1);
    if (kind === 'v2' || kind === 'soft-origin') assert.equal((await sessions.validateAgentSessions(root))!.schemaVersion, 2);
    if (kind === 'soft-origin') {
      const recovered = await sessions.recoverAgentSessions(root);
      assert.deepEqual(recovered[0].originAvailability, { status: 'ORIGIN_UNAVAILABLE', reason: 'UNKNOWN' });
      assert.equal(recovered[0].runnable, false); assert.deepEqual(recovered[0].effectiveCapabilities, []);
    }
  }
});
