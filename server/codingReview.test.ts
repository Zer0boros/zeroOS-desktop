import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidateBetweenSeedFiles, type CodingSeedFile } from './codingCandidate.js';
import type { BuildRun, BuildStep } from './codingBuild.js';
import * as review from './codingReview.js';
import { projectCodingReviewRisk, projectCodingReviewEvidence } from './codingReview.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function candidate(name: string, text = 'A plain paragraph.\n', before?: string, mode: CodingSeedFile['mode'] = '100644') {
  return candidateBetweenSeedFiles(before === undefined ? [] : [{path:name, mode:'100644', text:before}], [{path:name, mode, text}]);
}
const { readPublicGuardFiles } = await import(new URL('../scripts/repository-privacy.mjs', import.meta.url).href) as {
  readPublicGuardFiles: (root: string) => Promise<Array<[string, Buffer]> | null>;
};
const root = fileURLToPath(new URL('..', import.meta.url));
const packaged = await readPublicGuardFiles(root);
const tracked = packaged
  ? packaged.map(([name]) => name)
  : execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

// In a ZIP, only these engineering records have no shipped representative.
// Exercise their risk rules against the original paths in both contexts.
const privateRules = [
  'docs/architecture-decision-register.md', 'docs/*-contract.md',
  'ZEROOS-DECISIONS.md', 'ZEROOS-STATE.md',
];

test('Run2 F1: actual tracked authority and operational surfaces are HIGH', () => {
  for (const name of [
    'scripts/restore_promotion.py', 'scripts/backup-zeroos-data.sh', 'scripts/restore-zeroos-data.sh',
    'scripts/verify-zeroos-data-backup.sh', 'scripts/backup-python.sh', 'scripts/backup_inventory.py', 'scripts/rollback-biovault.sh',
    'scripts/rollback-python-site.py', 'scripts/rollback_kit.py', 'scripts/rollback_python.py',
    'scripts/validate-safe.mjs', 'scripts/validate-safe-build.mjs', 'scripts/validate-safe-manifest.json', 'scripts/package-source.sh',
    'scripts/startup-entry.mjs', 'scripts/startup-preload.cjs', 'scripts/startupTrace.mjs',
    'server/index.ts', 'server/routes/core.ts', 'server/routes/dispatch.ts', 'server/routes/lifecycle.ts', 'server/routes/session.ts',
    'server/routes/biovault.ts', 'server/routes/continuity.ts', 'server/routes/models.ts', 'server/routes/ram.ts',
    'server/conversationCodingAdapter.ts', 'server/conversationCodingReservation.ts', 'server/conversationLifecycle.ts',
    'server/biovault.ts', 'server/biovaultImports.ts', 'server/biovaultLegacy.ts', 'server/healthAdmission.ts',
    'server/healthAdmissionFile.ts', 'server/healthAnswer.ts', 'server/appleHealth.ts', 'server/appleHealthGeneration.ts',
    'server/appleHealthResources.ts', 'server/stateIntegrity.ts', 'server/volumeSafety.ts', 'server/projectPurge.ts',
    'server/purgeMaintenance.ts', 'server/managedCapture.ts',
    'native/archive-helper/main.c', 'native/zer0/LocalDictation.swift', 'native/zer0/DictationPolicy.swift',
    'native/zeroos/ControllerWindow.swift', 'package.json', 'package-lock.json', 'server/archiveEngine.lock.json']) {
    assert.ok(tracked.includes(name), `fixture must be a tracked path: ${name}`);
    const risk = projectCodingReviewRisk(candidate(name));
    assert.equal(risk.level, 'HIGH', name); assert.ok(risk.reasons.some(r => r.code === 'zero-authority-path'), name);
  }
  // Type-only and presentation surfaces stay MEDIUM rather than HIGH.
  for (const name of ['server/routes/types.ts', 'native/zer0/ThemePresentation.swift', 'scripts/doctor_history.py']) {
    assert.ok(tracked.includes(name), name); assert.equal(projectCodingReviewRisk(candidate(name)).level, 'MEDIUM', name);
  }
});

test('Run5: relocation, signal shutdown, volume ejection and ordinary-operation admission owners are HIGH', () => {
  for (const name of ['server/relocationValidation.ts', 'server/signalShutdown.ts', 'server/volumes.ts', 'server/ordinaryOperations.ts']) {
    assert.ok(tracked.includes(name), name);
    const risk = projectCodingReviewRisk(candidate(name, 'export const changed = 2;\n', 'export const changed = 1;\n'));
    assert.equal(risk.level, 'HIGH', name); assert.ok(risk.reasons.some(r => r.code === 'zero-authority-path'), name);
  }
  // Unknown code is still MEDIUM, never implicit approval.
  assert.equal(projectCodingReviewRisk(candidate('server/unlistedHelper.ts')).level, 'MEDIUM');
});

test('Run2 F1: every authority catalog rule matches at least one tracked non-test path', () => {
  const rules = (review as Record<string, unknown>).CODING_REVIEW_AUTHORITY_RULES as readonly {id:string;pattern:RegExp}[];
  assert.ok(Array.isArray(rules) && rules.length > 0, 'catalog rules must be inspectable');
  const live = tracked.filter(name => !/\.(?:test|fixture)\.[cm]?[jt]sx?$/.test(name));
  const dead = rules.filter(rule => !live.some(name => rule.pattern.test(name))).map(rule => rule.id);
  assert.deepEqual(dead.sort(), packaged ? [...privateRules].sort() : []);
});

test('Run2 F2: binding contracts, decision records and agent/state instructions are HIGH even as prose', () => {
  for (const name of ['docs/managed-autosave-contract.md', 'docs/project-controls-contract.md', 'docs/conversation-coding-contract.md',
    'docs/conversation-experience-contract.md', 'docs/architecture-decision-register.md', 'AGENTS.md', 'ZEROOS-DECISIONS.md', 'ZEROOS-STATE.md']) {
    assert.equal(tracked.includes(name), !packaged || name === 'AGENTS.md', name);
    assert.equal(projectCodingReviewRisk(candidate(name, 'Only plain prose now.\n', 'Earlier plain prose.\n')).level, 'HIGH', name);
    assert.equal(projectCodingReviewRisk(candidate(name)).level, 'HIGH', name);
  }
  assert.equal(projectCodingReviewRisk(candidate('docs/new-thing-contract.md')).level, 'HIGH');
  // Ordinary passive documentation keeps positive-proof LOW.
  for (const name of ['README.md', 'CHANGELOG.md', 'docs/INCIDENTS.md', 'docs/development-log.md', 'docs/contracting-notes.md']) {
    assert.equal(projectCodingReviewRisk(candidate(name, 'New prose.\n', 'Old prose.\n')).level, 'LOW', name);
  }
});

test('Run2 F3: authority rules match independent of path letter case', () => {
  for (const name of ['Docs/security/x.md', 'DOCS/Architecture-Gates/x.md', 'Shared/Contracts/x.ts', 'Server/Native/x.c', 'agents.md'])
    assert.equal(projectCodingReviewRisk(candidate(name)).level, 'HIGH', name);
});

test('policy v1: explicit product authority and native Swift surfaces are HIGH, independent of language support', () => {
  for (const name of ['server/codingAgent.ts', 'server/permissions.ts', 'server/agentToolBroker.ts',
    'server/backup.ts', 'server/config.ts', 'server/requestGuard.ts', 'server/fsIdentity.ts',
    'server/callerAuthorityForms.ts', 'server/conversations.ts', 'server/routes/dataRoot.ts',
    'server/native/zeroos-volume-identity.c', 'server/routes/coding.ts', 'shared/contracts/scopedAccess.ts',
    'native/zer0/SessionHost.swift', 'native/zer0/FrontendServer.swift', 'native/zeroos/ControllerHost.swift',
    'scripts/native_installation.py', 'scripts/bundle_signing.py']) {
    const risk = projectCodingReviewRisk(candidate(name));
    assert.equal(risk.version, 1); assert.equal(risk.level, 'HIGH', name);
    assert.ok(risk.reasons.some(r => r.code === 'zero-authority-path'), name);
    assert.equal(risk.analysis.completeness, 'incomplete');
  }
});

test('LOW requires passive path, both complete images and ordinary non-executable mode', () => {
  for (const c of [candidate('docs/guide.md'), candidate('README.md', 'New prose\n', 'Old prose\n'),
    candidateBetweenSeedFiles([{path:'docs/old.md',mode:'100644',text:'Old prose\n'}], [])]) {
    assert.equal(projectCodingReviewRisk(c).level, 'LOW');
  }
  for (const name of ['AGENTS.md', 'docs/skills/guide.md', '.github/guide.md', 'docs/build.mdx',
    'docs/guide.html', 'settings.json', 'app/model.swift', 'src/component.ts', 'docs/architecture-change-gate.md']) {
    assert.notEqual(projectCodingReviewRisk(candidate(name)).level, 'LOW', name);
  }
  for (const text of ['#!/bin/sh\necho hi\n', '\uFEFF#!/bin/sh\n', '<script>alert(1)</script>\n',
    '---\nexecute: true\n---\n', '```js\nrun()\n```\n']) {
    assert.equal(projectCodingReviewRisk(candidate('docs/guide.md', text)).level, 'MEDIUM');
    assert.equal(projectCodingReviewRisk(candidate('docs/guide.md', 'Now prose\n', text)).level, 'MEDIUM');
  }
});

test('executable addition, deletion and mode transitions are HIGH, and unchanged executable mode cannot be LOW', () => {
  assert.equal(projectCodingReviewRisk(candidate('docs/guide.md', 'Prose\n', undefined, '100755')).level, 'HIGH');
  assert.equal(projectCodingReviewRisk(candidate('docs/guide.md', 'Prose\n', 'Prose\n', '100755')).level, 'HIGH');
  assert.equal(projectCodingReviewRisk(candidateBetweenSeedFiles([{path:'old.md',mode:'100755',text:'Old\n'}], [])).level, 'HIGH');
  assert.equal(projectCodingReviewRisk(candidateBetweenSeedFiles([{path:'a.md',mode:'100755',text:'Old\n'}], [{path:'a.md',mode:'100644',text:'Old\n'}])).level, 'HIGH');
  assert.equal(projectCodingReviewRisk(candidateBetweenSeedFiles([{path:'a.md',mode:'100755',text:'Old\n'}], [{path:'a.md',mode:'100755',text:'New\n'}])).level, 'MEDIUM');
});

test('policy is deterministic, whole-file volume is not risk and unsupported analysis is explicit', () => {
  const c = candidate('src/example.ts', 'const value = 2;\n', 'const value = 1;\n');
  const risk = projectCodingReviewRisk(c);
  assert.equal(risk.level, 'MEDIUM'); assert.deepEqual(risk.analysis.unsupportedPaths, ['src/example.ts']);
  assert.deepEqual(projectCodingReviewRisk(c), risk);
  assert.equal(projectCodingReviewRisk(candidate('README.md', 'Prose\n'.repeat(5000))).level, 'LOW');
  assert.equal(projectCodingReviewRisk(candidate('server/codingAgent.test.ts')).level, 'MEDIUM');
  assert.equal(projectCodingReviewRisk(candidate('native/zer0/ThemePresentation.swift')).level, 'MEDIUM');
  assert.throws(() => projectCodingReviewRisk({...c, review:'forged minimal hunk'}), /review|content/i);
  const many = candidateBetweenSeedFiles([], Array.from({length:201}, (_,i) => ({path:`docs/${String(i).padStart(3,'0')}.md`,mode:'100644' as const,text:'prose'})));
  assert.throws(() => projectCodingReviewRisk(many), /bound/i);
});

const run = (status: NonNullable<BuildRun['result']>['status'], state: BuildRun['state'] = 'settled'): BuildRun => ({
  id:'br_00000000-0000-0000-0000-000000000000', argv:['--test','test.js'], state, at:1,
  producer:{pid:1,sec:1,usec:0,pgid:1,incarnation:'synthetic'},bundle:'/synthetic/unused',
  result:{status,settlement:'confirmed_foreground',exitCode:status==='passed'?0:1,exitSignal:null,durationMs:1,stdout:'exact output\n',stderr:''},
});
const steps: BuildStep[] = [{n:1,action:'RUN',outcome:'confirmed',summary:'untrusted tests passed'}];

test('evidence preserves exact provenance and separates no RUN, missing records, failure, unknown and command exit', () => {
  const evidence = [{label:'TypeScript',ok:false,detail:'Unavailable: trusted compiler absent.'}, {label:'Static check',ok:true,detail:'Exact detail\n'}];
  const noRun = projectCodingReviewEvidence(evidence, [], undefined);
  assert.equal(noRun.runs.availability, 'no_run');
  assert.equal(projectCodingReviewEvidence([], steps, undefined).runs.availability, 'unavailable');
  assert.equal(projectCodingReviewEvidence([], [], []).checks.availability, 'none_recorded');
  assert.deepEqual(noRun.checks.records.map(r=>r.record), evidence);
  assert.deepEqual(noRun.checks.records.map(r=>r.provenance), [{source:'task.evidence',index:0},{source:'task.evidence',index:1}]);
  assert.equal(noRun.checks.records[0].outcome, 'recorded_not_ok');
  const records = [run('passed'), run('failed'), run('unavailable'), run('unknown'), run('passed','released'), run('passed','running')];
  const view = projectCodingReviewEvidence(evidence, steps, records);
  assert.deepEqual(view.runs.records.map(r=>r.outcome), ['successful_command_exit','recorded_failure','unavailable','unknown','unknown','unknown']);
  assert.deepEqual(view.runs.records.map(r=>r.record), records);
  assert.deepEqual(view.runs.records[0].provenance, {source:'task.build.runs',index:0});
  assert.equal(view.sufficiency.meaningfulTests, 'unverified');
  assert.equal(view.sufficiency.finalCandidateApplicability, 'unverified');
  const contradictory=run('passed');contradictory.result!.exitCode=1;
  assert.equal(projectCodingReviewEvidence([],steps,[contradictory]).runs.records[0].outcome,'unknown');
});
