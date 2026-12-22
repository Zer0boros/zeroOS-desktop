import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {mock, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {localMlxProvider} from './modelProvider.js';
import {requireApprovedMacModels, roleBoundChat, roleBoundPersonalText} from './roleModels.js';
import {closedCallerProvider} from './codingCallerBootstrap.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** N106 A: shipped files that may still name the fixed worker, and why (gate REV2 §5.1/§5.2). Every other
 *  shipped server file must reach models only through the configured-role resolver. */
const ALLOWED: Record<string, string> = {
  'modelProvider.ts': 'definition of the primary worker handle',
  'roleModels.ts': 'the role runtime primary and the unconfigured engineering composition only',
  'supervisor.ts': 'lifecycle stop, status and capability controls (parts B and D)',
  'ramPolice.ts': 'status observation only',
  'routes/models.ts': 'manual controls, Admin delegation is part D',
  'routes/aiRuntime.ts': 'Vision and Image only, owned by the sibling Vision/Image gate',
  'researchRuntime.ts': 'runResearch has no shipped caller',
  'agentReviewer.ts': 'no shipped importer',
  'agentBroker.ts': 'runRuntimeTurn is reached only from agentReviewer',
  'codingHarness/cli.ts': 'engineering CLI, not shipped',
  'codingBenchmark/engineAgent.ts': 'Model Tester injects its selected provider; only the engineering harness uses the default',
  'bootstrap.ts': 'engineering composition, kept out of production',
};

async function shippedServerFiles(directory = here, prefix = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) found.push(...await shippedServerFiles(path.join(directory, entry.name), relative + '/'));
    else if (entry.name.endsWith('.ts') && !/\.(test|fixture|worker)\.ts$|Fixture\.ts$/.test(entry.name)) found.push(relative);
  }
  return found;
}

test('N106 A: no shipped ingress outside the reviewed list names the fixed worker', async () => {
  const offending: string[] = [];
  for (const file of await shippedServerFiles()) {
    const text = await fs.readFile(path.join(here, file), 'utf8');
    if (/\blocalMlxProvider\b/.test(text) && !(file in ALLOWED)) offending.push(file);
  }
  assert.deepEqual(offending.sort(), []);
});

test('N106 A: direct requests never fall back to the fixed worker and Vision/Image are its only uses there', async () => {
  const text = await fs.readFile(path.join(here, 'routes/aiRuntime.ts'), 'utf8');
  assert.doesNotMatch(text, /\?\?\s*localMlxProvider/);
  const uses = [...text.matchAll(/localMlxProvider\.(\w+)/g)].map(match => match[1]);
  assert.deepEqual(uses, ['vision', 'status', 'image']);
  assert.match(text, /localMlxProvider\.status\(\)\.imageProfile/, 'the extra observation reads only the Imagine size profile');
  assert.doesNotMatch(text, /trustedFrontendOrigin\([^)]*\)\)\s*\{\s*const \{ openRoleModel \}/);
  assert.match(text, /const codingScope = canonicalContext\?\.codingModelScope;/);
  assert.match(text, /openRoleModel\(codingScope \|\| mode === 'coding' \|\| codingProfile \? 'coding' : 'chat',\s*signal \?\? new AbortController\(\)\.signal, codingScope\);/);
  assert.match(text, /mode === 'reasoning' && provider\.status\(\)\.reasoningAvailable !== true\) \{\s*throw new ModelLibraryError\('This model can chat\. It does not support Reasoning\.'\)/);
  const research = await fs.readFile(path.join(here, 'researchRuntime.ts'), 'utf8');
  assert.match(research, /runDocumentResearch\(admission:DocumentResearchAdmission,signal:AbortSignal,provider:ResearchProvider\)/);
});

test('N106 A: role-bound Chat and phone text refuse without a configured Chat model and never wake the fixed worker', async t => {
  requireApprovedMacModels();
  const chat = mock.method(localMlxProvider, 'chat', async () => { throw new Error('fixed worker must not be called'); });
  const personal = localMlxProvider.personalText
    ? mock.method(localMlxProvider as Required<typeof localMlxProvider>, 'personalText', async () => { throw new Error('fixed worker must not be called'); })
    : undefined;
  const start = mock.method(localMlxProvider, 'start', async () => { throw new Error('fixed worker must not start'); });
  t.after(() => { chat.mock.restore(); personal?.mock.restore(); start.mock.restore(); });
  await assert.rejects(roleBoundChat('chat').chat([{role: 'user', content: 'hello'}], 16, 'chat'),
    {name: 'ModelLibraryError', message: /Choose an approved model/});
  await assert.rejects(roleBoundPersonalText('chat')([{role: 'user', content: 'hello'}], new AbortController().signal, () => {}),
    {name: 'ModelLibraryError', message: /Choose an approved model/});
  assert.equal(chat.mock.callCount(), 0);
  assert.equal(personal?.mock.callCount() ?? 0, 0);
  assert.equal(start.mock.callCount(), 0);
});

test('N106 A: the structured Caller has no fixed-worker binding and refuses at admission', () => {
  const status = closedCallerProvider.status();
  assert.equal(status.loaded, false);
  assert.notEqual(status.state, 'ready');
  assert.equal(closedCallerProvider.generateCaller, undefined);
  assert.equal(closedCallerProvider.countCallerTokens, undefined);
  assert.notEqual(closedCallerProvider.id, localMlxProvider.id);
});

test('N106 A: Coding Build, the legacy patch runner and the advisory review open the Coding role', async () => {
  const agent = await fs.readFile(path.join(here, 'codingAgent.ts'), 'utf8');
  assert.doesNotMatch(agent, /\blocalMlxProvider\b/);
  assert.match(agent, /modelLease = await openRoleModel\('coding', execution\.runtimeSignal\);/);
  assert.match(agent, /patchLease = await openRoleModel\('coding'/);
  const review = await fs.readFile(path.join(here, 'routes/codingReview.ts'), 'utf8');
  assert.match(review, /openRoleModel\('coding',signal,\{access,conversationId,scopeKey:studioModelScope\(input\.identity\.dataRoot\)\}\)/);
  assert.match(review, /finally\{await lease\.release\(\);\}/);
  const bio = await fs.readFile(path.join(here, 'routes/biovault.ts'), 'utf8');
  assert.match(bio, /provider: roleBoundChat\('chat'\)/);
});

test('N106 D: the Model Tester engine cannot read the engineering CLI model override', async () => {
  const engine = await fs.readFile(path.join(here, 'codingBenchmark/engineAgent.ts'), 'utf8');
  assert.doesNotMatch(engine, /ZEROOS_MAIN_MODEL/);
});
