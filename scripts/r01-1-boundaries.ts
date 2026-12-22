import { assert, fs, path, root, request, supervisor, chat, semanticControl, turn } from './r01-1-fixture.js';
const config = await import('../server/config.js');
const conversations = await import('../server/conversations.js');
const { createStorageTelemetry, storageTelemetry } = await import('../server/storageTelemetry.js');
const ram = await import('../server/ramPolice.js');
const semantic = await import('../server/semanticRecall.js');
semanticControl.available = false;
const mode = process.argv[2] ?? 'damaged';
const defaultRoot = path.join(root, 'ZeroOS');
const selected = path.join(root, 'selected');
const absent = async (p: string) => assert.equal(await fs.stat(p).then(() => false, () => true), true, `Unexpected path: ${p}`);
async function diagnostics() {
  assert.equal((await request('/health', {}, 'GET')).status, 200);
  assert.equal((await request('/lifecycle/status', {}, 'GET')).status, 200);
  assert.equal((await request('/bootstrap/status', {}, 'GET')).status, 200);
}
let groups = 0;
const pass = (message: string) => console.log(`PASS ${++groups}: ${mode}: ${message}`);
try {
 if (mode === 'first-run' || mode === 'valid' || mode === 'legacy') {
  if (mode === 'valid') await config.writeConfig({ dataRoot: selected });
  if (mode === 'legacy') {
    await fs.mkdir(path.dirname(config.configFilePath()), { recursive: true });
    await fs.writeFile(config.configFilePath(), JSON.stringify({ dataRoot: '~/selected' }));
  }
  for (const endpoint of ['/data-root/create', '/data-root/adopt', '/config/data-root']) {
    for (const value of [null, 12, '', '  ']) assert.equal((await request(endpoint, { path: value })).status, 400);
  }
  const activeRoot = mode === 'first-run' ? defaultRoot : selected;
  await request('/lifecycle/start'); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'ready');
  assert.equal((await request('/conversations/save', { access: 'user', expectedRevision: 0, currentId: 'owned', conversations: [chat('owned')] })).status, 200);
  assert.equal(JSON.parse(await fs.readFile(path.join(activeRoot, 'conversations/user.json'), 'utf8')).revision, 1);
  await diagnostics(); await request('/lifecycle/stop'); await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, 'off');
  if (mode === 'first-run') await absent(config.configFilePath()); else await absent(defaultRoot);
  pass('real startup, R04 write and clean stop retain the selected/first-run authority');
  if (mode === 'valid') {
    const bytes = await fs.readFile(config.configFilePath());
    await fs.rm(selected, { recursive: true });
    const status = await request('/data-root/status', {}, 'GET');
    assert.equal(status.status, 200); assert.equal(status.body.data.status, 'missing');
    assert.deepEqual(await config.readConfig(), { dataRoot: selected, layoutVersion: 1 });
    assert.deepEqual(await fs.readFile(config.configFilePath()), bytes); await absent(defaultRoot);
    pass('unavailable selected directory stays distinct from absent config without rewriting its pointer');
  }
 } else {
  await config.writeConfig({ dataRoot: selected });
  // Cache a telemetry target while valid; later faults must still be checked.
  let probes = 0;
  const telemetry = createStorageTelemetry({ platform: 'darwin', volumeInventory: async () => { probes++; return { available: true, source: 'diskutil', volumes: [], message: null }; }, run: async () => '', backupStatus: () => ({ state: 'idle' } as never) });
  await telemetry.refresh();
  const damaged = '{"dataRoot":"synthetic non-default",';
  await fs.writeFile(config.configFilePath(), damaged);
  for (let i = 0; i < 2; i++) {
    const response = await request('/config', {}, 'GET');
    assert.equal(response.status, 500); assert.equal(response.body.error.kind, 'invalid_json');
    assert.equal((await request('/data-root/status', {}, 'GET')).status, 500);
    await diagnostics();
  }
  const save = await request('/conversations/save', { access: 'user', expectedRevision: 0, currentId: 'blocked', conversations: [chat('blocked')] });
  assert.equal(save.status, 400); assert.match(save.body.error.message, /Configuration invalid_json/);
  for (const endpoint of ['/data-root/create', '/data-root/adopt', '/config/data-root']) {
    assert.equal((await request(endpoint, { path: defaultRoot })).status, 500);
    await absent(defaultRoot);
  }
  await assert.rejects(conversations.saveWorkspace('user', [chat('direct')], 'direct', 0), /Configuration invalid_json/);
  await conversations.flushConversationWrites();
  pass('config/status and real route/direct writes fail visibly without default records or implicit repair');
  // A fresh telemetry owner must fail before host probes; the cached owner too.
  const fresh = createStorageTelemetry({ platform: 'darwin', volumeInventory: async () => { probes++; throw new Error('must not probe'); }, run: async () => { throw new Error('must not probe'); } });
  await assert.rejects(fresh.refresh(), /Configuration invalid_json/);
  await assert.rejects(telemetry.refresh(), /Configuration invalid_json/);
  assert.equal(probes, 1); await absent(defaultRoot);
  pass('telemetry cannot select the default root after config failure');
  for (let i = 0; i < 2; i++) {
    await request('/lifecycle/start'); await supervisor.waitForCurrentTransition();
    assert.notEqual(supervisor.status().lifecycle, 'ready');
    assert.match(supervisor.status().message, /Configuration invalid_json/);
    await request('/lifecycle/stop'); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'recovery');
    await request('/lifecycle/recover'); await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().recovery.state, 'failed');
    assert.match(supervisor.status().message, /Configuration invalid_json/);
    await diagnostics(); await absent(defaultRoot);
    assert.equal(await fs.readFile(config.configFilePath(), 'utf8'), damaged);
  }
  pass('repeated lifecycle controls retain configuration failure and usable diagnostics');
 }
} finally {
 await storageTelemetry.stop(); ram.stopMonitor(); await semantic.shutdownSemanticRuntime();
 await conversations.flushConversationWrites(); await turn();
}
console.log(`${groups} configuration boundary groups passed; root=${root}`);
