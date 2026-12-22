/** RB3 phone-chat isolation (lane rb3-phone-isolation), scope items 4 and 5: this lane changes where phone chat reads
 *  knowledge from, and nothing about Recall or the local models.
 *  Owner Ruling 23: Recall stays enabled by default (even after chats are removed).
 *  Owner Ruling 22: the existing models are reused and Recall keeps working as today.
 *  Temp HOME only; no model is loaded and nothing is downloaded. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-recall-guard-')));
const previous = {home: process.env.HOME, model: process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR};
process.env.HOME = home; delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
test.after(async () => { process.env.HOME = previous.home; if (previous.model !== undefined) process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = previous.model; await fs.rm(home, {recursive: true, force: true}); });
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const source = (file: string) => fs.readFile(path.join(repo, file), 'utf8');
const REVISION = '614241f622f53c4eeff9890bdc4f31cfecc418b3';

test('R23 guard: automatic Chat Recall remains enabled and explicit memory questions retain deterministic handling', async () => {
  const recall = await import('./conversationRecall.js');
  assert.equal(recall.isExplicitRecallRequest('What did we decide about the budget?'), true);
  const route = await source('server/routes/aiRuntime.ts');
  assert.equal(recall.declinesHistory('What did we decide about the budget?'), false);
  assert.equal(recall.declinesHistory('Use only this message. What is 17 plus 26?'), true);
  assert.match(route, /const manualRecall = body\.recallScope !== undefined \|\| body\.recallLimit !== undefined;/);
  // Ordinary automatic Recall and manual search remain available. The named-survey
  // shorthand stays in desktop Chat. Comparisons also allow desktop Reasoning.
  // Both need a first turn free of continuations, supplied files and project sources.
  const surveyRules = [
    'const explicit = conversationRecall.isExplicitRecallRequest(latestUserText);',
    'const survey = !manualRecall && mode === "chat" && recallExperience === "zeroos" && canonicalContext?.experience === "zeroos" && Boolean(conversationRecall.earlierSurveyCount(latestUserText));',
    'const comparison = !manualRecall && (mode === "chat" || mode === "reasoning") && recallExperience === "zeroos" && canonicalContext?.experience === "zeroos" && !canonicalContext.documentFormat && !canonicalContext.dataCard && Boolean(conversationRecall.earlierComparison(latestUserText));',
    'const earlierSurvey = (survey || comparison) && messages.length === 1 && !continuation && !documentSelection && !projectSource;',
    'const explicitRecallRequested = earlierSurvey || explicit;',
    'const recallRequested = (explicit || !survey || earlierSurvey) && recallExperience !== null && latestUserText.trim().length > 0 && (manualRecall || !conversationRecall.declinesHistory(latestUserText));',
    'if (recallRequested) {',
  ];
  const flat = route.replace(/\s+/g, ' ');
  for (const rule of surveyRules) assert.ok(flat.includes(rule), 'Check Recall eligibility and opt-out handling for ' + rule);
});

test('R23 guard: no Recall-off default exists anywhere in shipped code, and the phone isolation code never touches Recall', async t => {
  const {execFileSync} = await import('node:child_process');
  // live-typing-1 (12), BA 94fce31 note 4: the file list comes from git; an archive checkout without git or a repository
  // skips this guard (reported as a skip with the reason) instead of failing.
  // rb3-69183 (13), BA 081cf6e note 6: a bare repo (GIT_DIR) prints "false" with exit 0, so check the answer too.
  let workTree: boolean;
  try { workTree = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim() === 'true'; } catch { workTree = false; }
  if (!workTree) { t.skip('git or a git work tree is not available here (archive checkout or bare GIT_DIR): the shipped-file list needs git ls-files'); return; }
  const files = execFileSync('git', ['ls-files', 'server', 'shared', 'src', 'scripts'], {cwd: repo, encoding: 'utf8'}).split('\n')
    .filter(f => /\.(?:ts|tsx|mjs|js)$/.test(f) && !/\.test\.|\.fixture\./.test(f));
  assert.ok(files.length > 50);
  const offers: string[] = [];
  for (const f of files) {
    const text = await source(f);
    if (/\b(?:recall|semanticRecall)(?:Enabled|On|Default)\s*[:=]\s*false\b/i.test(text) || /disableRecall|RECALL_DISABLED|recallOff/i.test(text)) offers.push(f);
  }
  assert.deepEqual(offers, []);
  for (const f of ['server/sharedKnowledge.ts', 'server/phoneChatAccount.ts']) {
    const text = await source(f);
    assert.doesNotMatch(text, /from ['"]\.\/(?:semantic\w*|conversationRecall|recall\w*)\.js['"]/, f);
    assert.doesNotMatch(text, /closeSemanticAdmission|writeApproval|semantic-recall-approval/, f);
  }
  const setup = await source('scripts/qualification-setup.mjs');
  assert.match(setup, /R23 \(Recall on by default, even after wipes\)/);
  assert.match(setup, /await writeApproval\(JSON\.stringify\(model\.capturedAfter,null,2\)\+'\\n'\);/, 'setup still approves the moved model');
});

test('R22 guard: the Recall model and MLX runtime locations are unchanged and the model is the S6 pin (gate 2026-12-07-205-recall-e5)', async () => {
  const {SEMANTIC_MODEL_METADATA} = await import('./semanticExecution.js');
  assert.deepEqual({...SEMANTIC_MODEL_METADATA}, {modelId: 'intfloat/multilingual-e5-small', revision: REVISION,
    weightsSha256: '1a55775f53449dac10a2bcbc312469fac40b96d53198c407081a831f81c98477', dimension: 384, maxSeqLength: 512, pooling: 'attention-mask mean', normalization: 'L2',
    queryPrefix: 'query: ', passagePrefix: 'passage: ', encoder: 'zeroos-mlx-bert-v1'});
  const {semanticModelPath} = await import('./semanticRecall.js');
  assert.equal(semanticModelPath(), path.join(home, 'ZeroOS', 'models', 'recall', 'multilingual-e5-small-' + REVISION));
  const recall = await source('server/semanticRecall.ts'), mlx = await source('server/mlxRuntime.ts'), setup = await source('scripts/qualification-setup.mjs');
  assert.match(recall, /if \(qualifiedRoot\) return path\.join\(qualifiedRoot, "runtime", "mlx", "bin", "python"\);/);
  assert.match(mlx, /if \(selected\) return path\.join\(selected, "runtime\/mlx\/bin\/python"\);/);
  assert.match(mlx, /return path\.join\(home, "ZeroOS", "runtime\/mlx\/bin\/python"\);/);
  assert.match(setup, /const modelRelative='models\/recall\/'\+semantic\.SEMANTIC_MODEL_DIRECTORY;/);
  assert.match(setup, /\{key:'runtime',label:'MLX runtime',relative:'runtime\/mlx'\}/);
});

test('R22 guard: a phone reply (Owner or person) never opens the models or runtime folders', async () => {
  const sk = await import('./sharedKnowledge.js');
  const {boundPhoneChat, touchedPaths, syntheticReply, SYNTHETIC_PERSON} = await import('./phoneChatIsolation.fixture.js');
  const b = await boundPhoneChat(await fs.mkdtemp(path.join(os.tmpdir(), 'phone-recall-guard-b-')));
  try {
    for (const principal of ['studio', SYNTHETIC_PERSON]) {
      const {paths, error} = await touchedPaths(() => b.as(principal, () => sk.personalReplyWithKnowledge([{role: 'user', content: 'Hello'}], new AbortController().signal, () => {}, async () => syntheticReply('hi'))));
      assert.equal(error, undefined, principal);
      assert.deepEqual(paths.filter(p => /[\\/](?:models|runtime)(?:[\\/]|$)/.test(p)), [], principal);
    }
  } finally { await fs.rm(b.base, {recursive: true, force: true}); }
});
