import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

const tools = await import('./codingDeveloperTools.js');
let holdCodingProbe = false;
mock.module(new URL('./codingDeveloperTools.ts', import.meta.url).href, {namedExports: {
  ...tools, verifiedCodingGit: async (...args: Parameters<typeof tools.verifiedCodingGit>) => {
    if (holdCodingProbe) throw new tools.CodingDeveloperToolsError('Fixture developer tools unavailable');
    return tools.verifiedCodingGit(...args);
  },
}});
const {coding, fixture, permissions} = await import('./codingBuild.fixture.js');

test('managed Backup dependency inspection and deferred verification preserve their original local Git path', async () => {
  const snapshot = await fixture();
  const state = await coding.getManagedArea();
  await coding.managedAreaControl({version:1, operationId:'capture-area', expectedPeRevision:state.peRevision, op:'allow', parent:'home'});
  const area = (await permissions.readManagedArea()).area!;
  const project = await coding.allocateManagedLocation({area, access:'user', conversationId:'capture-chat'}, async value => value);
  holdCodingProbe = true;
  try {
    const description = await coding.describeManagedDependencies(snapshot.root);
    assert.equal(description.locations.length, 1);
    assert.equal(description.locations[0].codingProjectId, project.id);
    // Backup checks this owner callback again after obtaining the description.
    await description.locations[0].verify();
    await assert.rejects(coding.inspectProject({path: snapshot.repo}), /Fixture developer tools unavailable/);
  } finally { holdCodingProbe = false; }
});


test('the deferred failed-task verification keeps the managed Backup Git path after description ends', async () => {
  const snapshot = await fixture();
  const {sourceBuild} = await import('./seedScenario.fixture.js');
  const {task} = await sourceBuild('failed', 'dependency-failed');
  holdCodingProbe = true;
  try {
    const description = await coding.describeManagedDependencies(snapshot.root);
    assert.deepEqual(description.failed.map(entry => entry.taskId), [task.id]);
    // The returned proof survives the entire caller scope; this is a fresh read of the failed artifact.
    await description.failed[0].verify();
    await assert.rejects(coding.inspectProject({path: snapshot.repo}), /Fixture developer tools unavailable/);
  } finally { holdCodingProbe = false; }
});
