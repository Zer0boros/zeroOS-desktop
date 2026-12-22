import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, config, fixture, sessions, runtimeState, git, fs, path, home } from './codingRuntime.fixture.js';

async function loss(root: string) {
  const owner = await sessions.openCodingAgentSessions(root);
  const state = await runtimeState(root);
  const stopping = owner.stop({ sessionId: state.id, incarnation: state.incarnation });
  await owner.flush();
  return { stopping };
}
async function noSuccess(root: string) {
  const state = await runtimeState(root);
  assert.equal(state.terminalResult, null);
  assert.equal(state.events.some(event => event.kind === 'COMPLETED'), false);
  const task = JSON.parse(await fs.readFile(path.join(root, 'coding/store.json'), 'utf8')).tasks[0];
  assert.notEqual(task.status, 'review_ready'); assert.equal(task.binding, undefined);
}
const source = (file: unknown) => String(file).includes('/src');

test('RAM await loses Runtime authority before admitting any context enumeration or source read', async t => {
  const f = await fixture(); let fenced = false, enumeration = 0, sourceReads = 0, stopping: Promise<unknown> | undefined;
  controls.ramSample = async () => { const lost = await loss(f.root); fenced = true; stopping = lost.stopping; };
  const readdir = fs.readdir.bind(fs), stat = fs.stat.bind(fs), read = fs.readFile.bind(fs);
  t.mock.method(fs, 'readdir', async (...args: Parameters<typeof fs.readdir>) => { if (fenced && source(args[0])) enumeration++; return readdir(...args); });
  t.mock.method(fs, 'stat', async (...args: Parameters<typeof fs.stat>) => { if (fenced && source(args[0])) enumeration++; return stat(...args); });
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => { if (fenced && source(args[0])) sourceReads++; return read(...args); });
  await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence RAM before source context' }); await stopping;
  assert.equal(fenced, true); assert.equal(enumeration, 0); assert.equal(sourceReads, 0); assert.equal(controls.providerCalls, 0); await noSuccess(f.root);
});

test('context walk loses authority after admitted readdir and admits no next source enumeration', async t => {
  const f = await fixture(); await fs.mkdir(path.join(f.repo, 'src/nested')); await fs.writeFile(path.join(f.repo, 'src/nested/next.txt'), 'next\n');
  await git(f.repo, 'add', '.'); await git(f.repo, 'commit', '-m', 'nested context fixture');
  let fenced = false, hit = false, after = 0, stopping: Promise<unknown> | undefined;
  const readdir = fs.readdir.bind(fs), stat = fs.stat.bind(fs), read = fs.readFile.bind(fs);
  t.mock.method(fs, 'readdir', async (...args: Parameters<typeof fs.readdir>) => {
    if (fenced && source(args[0])) after++;
    const result = await readdir(...args);
    if (!hit && String(args[0]) === path.join(f.repo, 'src')) { hit = true; const lost = await loss(f.root); fenced = true; stopping = lost.stopping; }
    return result;
  });
  t.mock.method(fs, 'stat', async (...args: Parameters<typeof fs.stat>) => { if (fenced && source(args[0])) after++; return stat(...args); });
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => { if (fenced && source(args[0])) after++; return read(...args); });
  await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence nested context enumeration' }); await stopping;
  assert.equal(hit, true); assert.equal(after, 0); assert.equal(controls.providerCalls, 0); await noSuccess(f.root);
});

test('readContext loses authority during first admitted file and does not read the next context file', async t => {
  const f = await fixture(); await fs.writeFile(path.join(f.repo, 'src/next.txt'), 'next source\n'); await git(f.repo, 'add', '.'); await git(f.repo, 'commit', '-m', 'second context fixture');
  let fenced = false, hit = false, after = 0, stopping: Promise<unknown> | undefined;
  const read = fs.readFile.bind(fs), realpath = fs.realpath.bind(fs), lstat = fs.lstat.bind(fs);
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
    const file = String(args[0]); if (fenced && source(file)) after++;
    const result = await read(...args);
    if (!hit && file.endsWith('/src/base.txt') && !file.startsWith(f.repo + '/')) { hit = true; const lost = await loss(f.root); fenced = true; stopping = lost.stopping; }
    return result;
  });
  t.mock.method(fs, 'realpath', async (...args: Parameters<typeof fs.realpath>) => { if (fenced && source(args[0])) after++; return realpath(...args); });
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => { if (fenced && source(args[0])) after++; return lstat(...args); });
  await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence between two context files', targetPaths: ['src/base.txt', 'src/next.txt'] }); await stopping;
  assert.equal(hit, true); assert.equal(after, 0); assert.equal(controls.providerCalls, 0); await noSuccess(f.root);
});

test('applying sync write drains after root loss but admits no candidate directory or Git patch effect', async t => {
  const f = await fixture(), replacement = await fs.mkdtemp(path.join(home, 'replacement-'));
  let fenced = false, hit = false, directories = 0, gitAfter = 0;
  const rename = fs.rename.bind(fs), mkdir = fs.mkdir.bind(fs);
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (!hit && String(args[1]) === path.join(f.root, 'coding/store.json')) {
      const task = JSON.parse(await fs.readFile(args[0], 'utf8')).tasks[0];
      if (task?.status === 'applying') { hit = true; await config.writeConfig({ dataRoot: replacement }); fenced = true; }
    }
    return rename(...args);
  });
  t.mock.method(fs, 'mkdir', async (...args: Parameters<typeof fs.mkdir>) => { if (fenced && String(args[0]).startsWith(path.join(f.root, 'coding/tasks'))) directories++; return mkdir(...args); });
  controls.beforeGit = async () => { if (fenced) gitAfter++; };
  const task = await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence after applying store write' });
  assert.equal(hit, true); assert.equal(directories, 0); assert.equal(gitAfter, 0); assert.equal(controls.patchEffects, 0);
  await assert.rejects(fs.stat(path.join(f.root, 'coding/tasks', task.id)), /ENOENT/); assert.deepEqual(await fs.readdir(replacement), []); await noSuccess(f.root);
});

test('create-worktree revparse completes as admitted work but loss prevents every clean-read admission', async t => {
  const f = await fixture(); let fenced = false, hit = false, gitAfter = 0, sourceAfter = 0, stopping: Promise<unknown> | undefined;
  controls.afterGit = async (cwd, args) => {
    if (!hit && cwd === f.repo && args.join(' ') === 'rev-parse HEAD') { hit = true; const lost = await loss(f.root); fenced = true; stopping = lost.stopping; }
  };
  controls.beforeGit = async () => { if (fenced) gitAfter++; };
  const lstat = fs.lstat.bind(fs), open = fs.open.bind(fs), opendir = fs.opendir.bind(fs);
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => { if (fenced && String(args[0]).startsWith(f.repo)) sourceAfter++; return lstat(...args); });
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => { if (fenced && String(args[0]).startsWith(f.repo)) sourceAfter++; return open(...args); });
  t.mock.method(fs, 'opendir', async (...args: Parameters<typeof fs.opendir>) => { if (fenced && String(args[0]).startsWith(f.repo)) sourceAfter++; return opendir(...args); });
  await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence before primary clean verification' }); await stopping;
  assert.equal(hit, true); assert.equal(gitAfter, 0); assert.equal(sourceAfter, 0); assert.equal(controls.worktreeAdds, 0); await noSuccess(f.root);
});

test('binding repository identity loses authority after admitted Git and performs no next identity read or publication', async t => {
  const f = await fixture(); let hit = false, fenced = false, after = 0, stopping: Promise<unknown> | undefined;
  controls.afterGit = async (cwd, args) => {
    // Identify the binding consumer's live async frame; assertions concern real
    // subsequent IO/publication, never implementation source text.
    if (!hit && cwd === f.repo && args.join(' ') === 'rev-parse --show-toplevel' && new Error().stack?.includes('bindCandidate')) {
      hit = true; const lost = await loss(f.root); fenced = true; stopping = lost.stopping;
    }
  };
  controls.beforeGit = async () => { if (fenced) after++; };
  const realpath = fs.realpath.bind(fs), stat = fs.stat.bind(fs);
  t.mock.method(fs, 'realpath', async (...args: Parameters<typeof fs.realpath>) => { if (fenced && String(args[0]).startsWith(f.repo)) after++; return realpath(...args); });
  t.mock.method(fs, 'stat', async (...args: Parameters<typeof fs.stat>) => { if (fenced && String(args[0]).startsWith(f.repo)) after++; return stat(...args); });
  await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence in binding identity acquisition' }); await stopping;
  assert.equal(hit, true); assert.equal(after, 0); await noSuccess(f.root);
});

test('confirmation recapture loses authority after its admitted filesystem await and admits no next capture read or binding', async t => {
  const f = await fixture(); let hit = false, fenced = false, after = 0, stopping: Promise<unknown> | undefined;
  const owned = (file: unknown) => String(file).includes('/.zeroos/coding-worktrees/');
  controls.beforeGit = async () => { if (fenced) after++; };
  const realpath = fs.realpath.bind(fs), lstat = fs.lstat.bind(fs), open = fs.open.bind(fs), opendir = fs.opendir.bind(fs);
  t.mock.method(fs, 'realpath', async (...args: Parameters<typeof fs.realpath>) => {
    if (fenced && owned(args[0])) after++;
    const confirming = !hit && owned(args[0]) && new Error().stack?.includes('confirmCodingCandidate');
    const value = await realpath(...args);
    if (confirming) { hit = true; const lost = await loss(f.root); fenced = true; stopping = lost.stopping; }
    return value;
  });
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => { if (fenced && owned(args[0])) after++; return lstat(...args); });
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => { if (fenced && owned(args[0])) after++; return open(...args); });
  t.mock.method(fs, 'opendir', async (...args: Parameters<typeof fs.opendir>) => { if (fenced && owned(args[0])) after++; return opendir(...args); });
  await coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence during integrated candidate confirmation recapture' }); await stopping;
  assert.equal(hit, true); assert.equal(after, 0); await noSuccess(f.root);
});
