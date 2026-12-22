// Synthetic qualification-consumer regression. Trusted selection is injected;
// this does not qualify actual Python/native startup or execute a model.
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const url=n=>new URL('../server/'+n,import.meta.url).href;
const top=await fs.mkdtemp('/private/tmp/qualification-consumers-');
const home=path.join(top,'home'),root=path.join(home,'zeroos-qualification/data'),config=path.join(home,'zeroos-qualification/.zeroos');
process.env.HOME=home;
delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
let selected=true;
mock.module(url('qualification.ts'),{namedExports:{qualificationDataRoot:()=>selected?root:null,qualificationConfigurationDirectory:()=>selected?config:path.join(home,'.zeroos'),assertQualificationRoot:()=>{}}});
const area=path.join(root,'workspace'),primary=path.join(area,'project');
const owned=path.join(config,'coding-worktrees/task_11111111-1111-1111-1111-111111111111');
let target=owned;
await fs.mkdir(primary,{recursive:true});await fs.mkdir(owned,{recursive:true});
const identity={path:area,device:1,inode:2};
mock.module(url('codingCandidate.ts'),{namedExports:{codingRepositoryIdentity:async()=>({commonPath:primary,commonDevice:1,commonInode:2})}});
const listWorktrees=async()=>({stdout:Buffer.from(`worktree ${primary}\0worktree ${target}\0`)});
mock.module(url('codingGit.ts'),{namedExports:{codingGit:listWorktrees,runCodingGit:listWorktrees}});
mock.module(url('codingBuildProject.ts'),{namedExports:{canonicalDirectory:async()=>identity}});
mock.module(url('fsIdentity.ts'),{namedExports:{sameDirectory:()=>true}});
const {assertManagedUsageStep,measureManagedUsage}=await import(url('codingManagedUsage.ts'));
// 205 S6 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D1, D8): semanticRecall imports the shared mapped-release
// check and interpreter resolver from mlxRuntime. This source tree has no ai-runtime.json, so the release is not mapped and
// Recall takes the development route checked below; mlxRuntime is replaced by that answer so its Supervisor graph is not loaded.
mock.module(url('mlxRuntime.ts'),{namedExports:{mappedReleaseFolder:()=>undefined,resolveMlxInterpreter:()=>{throw new Error('A mapped release is not exercised here');}}});
const recall=await import(url('semanticRecall.ts'));
test('selected qualification worktrees are measured; ordinary and unrelated worktrees refuse',async()=>{
 const usage=await measureManagedUsage(identity,[primary],true);
 assert.equal(usage.worktrees[0].path,owned);
 target=path.join(home,'.zeroos/coding-worktrees',path.basename(owned));
 await assert.rejects(measureManagedUsage(identity,[primary],true),/unowned worktree/);
 target=path.join(top,path.basename(owned));
 await assert.rejects(measureManagedUsage(identity,[primary],true),/unowned worktree/);
});
test('storage measurement reports the deadline reached while reading a small working folder', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const readdir = fs.readdir;
  t.mock.method(fs, 'readdir', async (...args) => {
    const names = await readdir(...args);
    if (args[0] === area) now = 10_001;
    return names;
  });
  await assert.rejects(measureManagedUsage(identity, []), {
    message: 'The storage check took longer than 10 seconds. Try again when the Mac is less busy.',
  });
});

test('storage measurement admits its exact limits and reports the first exceeded limit', t => {
  let now = 10_000;
  const clock = t.mock.method(performance, 'now', () => now);
  assert.doesNotThrow(() => assertManagedUsageStep(1_000_000, 0));
  now++;
  assert.throws(() => assertManagedUsageStep(1_000_000, 0), {
    message: 'The storage check took longer than 10 seconds. Try again when the Mac is less busy.',
  });
  const calls = clock.mock.callCount();
  assert.throws(() => assertManagedUsageStep(1_000_001, 0), {
    message: 'The storage check reached its 1,000,000-step limit. For a new chat, choose a smaller working location in Settings.',
  });
  assert.equal(clock.mock.callCount(), calls);
});

test('qualification Recall cannot silently select ordinary model/runtime; normal mode and explicit model selection survive',()=>{
 assert.ok(recall.semanticModelPath().startsWith(path.join(root,'models/recall')+'/'));
 assert.equal(recall.semanticRuntimeDependencies()[0],path.join(root,'runtime/mlx/bin/python'));
 process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR=path.join(top,'explicit-model');
 assert.equal(recall.semanticModelPath(),path.join(top,'explicit-model'));
 assert.equal(recall.semanticRuntimeDependencies()[0],path.join(root,'runtime/mlx/bin/python'));
 delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
 selected=false;
 assert.ok(recall.semanticModelPath().startsWith(path.join(home,'ZeroOS/models/recall')+'/'));
 assert.equal(recall.semanticRuntimeDependencies()[0],path.join(home,'ZeroOS/runtime/mlx/bin/python'));
 selected=true;
});
test.after(async()=>{mock.restoreAll();await fs.rm(top,{recursive:true,force:true});});
