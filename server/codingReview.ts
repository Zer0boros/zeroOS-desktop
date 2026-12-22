import path from 'node:path';
import { persistedCodingCandidate, type CodingCandidate } from './codingCandidate.js';
import type { CodingEvidence } from './codingAgent.js';
import type { BuildRun, BuildStep } from './codingBuild.js';

// Selected risk-ordering, mode and passive-document semantics adapted from
// Gentleman-Programming/gentle-ai at 4acaf4241beae1e0c977c92dfe406a270f8d40de,
// internal/reviewtransaction/risk.go. See docs/licenses/coding-review-risk-MIT.txt.
// This is a zero-specific bounded policy, not the donor's semantic/sink engine.
export const CODING_REVIEW_LIMITS = Object.freeze({ entries:200, evidenceBytes:768*1024, inputBytes:2*1024*1024 });
type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
type RiskReason = {path:string;code:'zero-authority-path'|'executable-transition'|'passive-document'|'analysis-unsupported';detail:string};
const compare = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;

// One rule per evidenced zero path family so every entry can be checked against
// tracked files (no dead names). Matching is case-insensitive throughout.
const rule = (id:string, source:string) => Object.freeze({id, pattern:new RegExp(source, 'i')});
const names = (prefix:string, list:readonly string[], suffix:string) => list.map(name => rule(prefix + name, `^${prefix.replace(/[.]/g, '\\.')}${name.replace(/[.]/g, '\\.')}${suffix}`));
export const CODING_REVIEW_AUTHORITY_RULES = Object.freeze([
  ...names('server/', ['coding','permissions','agent','supervisor','config','storage','backup','restore','dataRoot','lifecycle','security',
    'deployment','mlxRuntime','modelProvider','biovault','health','appleHealth'], '[^/]*\\.[a-z]+$'),
  ...names('server/', ['index','requestGuard','fsIdentity','callerAuthorityForms','conversations','memory','knowledge','assets','projects',
    'conversationCodingAdapter','conversationCodingReservation','conversationLifecycle',
    'relocationValidation','signalShutdown','volumes','ordinaryOperations',
    'stateIntegrity','volumeSafety','projectPurge','purgeMaintenance','managedCapture'], '\\.ts$'),
  rule('server/native/', '^server/native/'),
  // Every route module registers Supervisor HTTP controls; types.ts is type-only.
  rule('server/routes/', '^server/routes/(?!types\\.ts$)[^/]+\\.ts$'),
  rule('shared/contracts/', '^shared/contracts/'),
  ...names('native/', ['ControllerHost','ControllerStartup','ControllerRelease','ControllerApp','ControllerWindow','FrontendHost','FrontendServer',
    'FrontendServiceMain','SessionHost','WindowHost','ReleaseLocation','ZER0App','DictationBridge','DictationPolicy','LocalDictation',
    'DockActivityBridge','QuitPolicy'].map(name => `(?:zeroos|zer0)/${name}`), '\\.swift$'),
  rule('native/build*.py', '^native/(?:zeroos|zer0)/build[^/]*\\.py$'),
  rule('native/archive-helper/main.c', '^native/archive-helper/main\\.c$'),
  ...names('scripts/', ['native_installation','bundle_signing','desktop_release','launcher','launch_profiles','owned_runtime','controller_intents',
    'controller_startup','stage-owned-runtime','restore_promotion','backup-zeroos-data','restore-zeroos-data','verify-zeroos-data-backup',
    'backup-python','backup_inventory','rollback-biovault','rollback-python-site','rollback_kit','rollback_python','validate-safe','validate-safe-build',
    'validate-safe-manifest','package-source','startup-entry','startup-preload','startupTrace'], '\\.[a-z]+$'),
  ...names('scripts/', ['installation-profiles/','release-profiles/','environment-contracts/'], ''),
  ...names('docs/', ['security/','architecture-gates/'], ''),
  ...names('docs/', ['architecture-change-gate.md','architecture-decision-register.md'], '$'),
  // Binding operational contracts, including new ones, are authority even as prose.
  rule('docs/*-contract.md', '^docs/[^/]+-contract\\.md$'),
  ...names('', ['AGENTS.md','ZEROOS-DECISIONS.md','ZEROOS-STATE.md','package.json','package-lock.json','server/archiveEngine.lock.json'], '$'),
]);

function authorityPath(name:string) {
  // Only identified test/fixture files are excluded, not arbitrary directories
  // named "tests" (which may contain real production authority).
  if (/\.(?:test|fixture)\.[cm]?[jt]sx?$/.test(name) || /^native\/(?:zeroos|zer0)\/tests\//.test(name)) return false;
  return CODING_REVIEW_AUTHORITY_RULES.some(entry => entry.pattern.test(name));
}

function passivePath(name:string) {
  const lower=name.toLowerCase(),base=path.posix.basename(lower);
  if (!lower.endsWith('.md') || !(lower.startsWith('docs/') || /^(?:readme|changelog|license)(?:\.[^.]+)?\.md$/.test(base) && !lower.includes('/'))) return false;
  // Operational documents are inputs to agents/configuration, not passive prose.
  return !/(?:^|[/. _-])(?:agents?|claude|gemini|kimi|soul|tools?|skills?|copilot|commands?|prompts?|rules?|runtime|instructions?|workflows?|config(?:uration)?|templates?)(?:[/. _-]|$)/.test(lower)
    && !lower.split('/').some(segment=>segment.startsWith('.'));
}
function passiveText(text:string) {
  // Deliberately narrow complete-image proof: prose Markdown only. Executable
  // directives, embedded markup, code fences, front matter and template syntax
  // are unsupported, even when unchanged in a whole-file replacement.
  const value=text.replace(/^\uFEFF/,'');
  return !value.startsWith('#!') && !/^(?:---|\+\+\+)\s*(?:\r?\n|$)/.test(value)
    && !/[<>`{}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|~~~|\]\(|^\s*\.\.\s+.*::/m.test(value);
}

/** Pure advisory policy over structured complete images; never parses review as hunks. */
export function projectCodingReviewRisk(input:CodingCandidate) {
  if (input.entries.length > CODING_REVIEW_LIMITS.entries) throw new Error('Review risk entry bound exceeded; no partial projection.');
  const candidate=persistedCodingCandidate(input),reasons:RiskReason[]=[],unsupportedPaths:string[]=[];
  let high=false,allPassive=true;
  for (const entry of candidate.entries) {
    const hot=authorityPath(entry.path),transition=entry.before?.mode!==entry.after?.mode
      && [entry.before?.mode,entry.after?.mode].includes('100755');
    const passive=!hot && !transition && passivePath(entry.path)
      && [entry.before,entry.after].every(image=>image===null || image.mode==='100644' && passiveText(image.text));
    if (hot) { high=true;reasons.push({path:entry.path,code:'zero-authority-path',detail:'Explicit zero authority or operational hot path.'}); }
    if (transition) { high=true;reasons.push({path:entry.path,code:'executable-transition',detail:'Executable file addition, removal or mode transition.'}); }
    if (passive) reasons.push({path:entry.path,code:'passive-document',detail:'Both complete images satisfy the bounded non-executable prose policy.'});
    else {
      allPassive=false;unsupportedPaths.push(entry.path);
      reasons.push({path:entry.path,code:'analysis-unsupported',detail:'Content semantics are outside this path/mode/passive policy; no compiler or sink analysis performed.'});
    }
  }
  const level:RiskLevel=high?'HIGH':allPassive?'LOW':'MEDIUM';
  reasons.sort((a,b)=>compare(a.path,b.path)||compare(a.code,b.code));
  return {version:1 as const,policy:'zero-coding-risk-v1' as const,level,reasons,
    analysis:{kind:'path-mode-passive' as const,completeness:allPassive?'bounded-passive' as const:'incomplete' as const,
      unsupportedPaths,entries:candidate.entries.length,
      limitations:['Risk routing only; no vulnerability verdict, compiler support, changed-line count or semantic/sink analysis.']}};
}

function runOutcome(run:BuildRun) {
  const result=run.result;
  if (run.state!=='settled' || !result) return 'unknown' as const;
  if (result.status==='unavailable' || result.status==='unknown' || result.status==='not_started') return result.status;
  if (result.settlement!=='confirmed_foreground') return 'unknown' as const;
  if (result.status==='passed') return result.exitCode===0 && result.exitSignal===null?'successful_command_exit' as const:'unknown' as const;
  if (result.status==='failed') return 'recorded_failure' as const;
  return result.status; // cancelled, timed_out and limit_exceeded remain distinct.
}

/** Recorded history only. No receipt-file access, model assertions or applicability inference. */
export function projectCodingReviewEvidence(evidence:readonly CodingEvidence[],steps:readonly BuildStep[],runs:readonly BuildRun[]|undefined) {
  if (evidence.length>200 || steps.length>200 || (runs?.length??0)>40
    || Buffer.byteLength(JSON.stringify([evidence,steps,runs]))>CODING_REVIEW_LIMITS.evidenceBytes)
    throw new Error('Review evidence bound exceeded; no truncated records.');
  const runSteps=steps.filter(step=>step.action==='RUN');
  return {
    checks:{availability:evidence.length?'recorded' as const:'none_recorded' as const,
      records:evidence.map((record,index)=>({provenance:{source:'task.evidence' as const,index},record:structuredClone(record),
        outcome:record.ok?'recorded_ok' as const:'recorded_not_ok' as const})),
      limitation:'Stored ok:false does not distinguish check failure from unavailable tooling. Labels and detail are retained verbatim, not interpreted as stronger evidence.'},
    runs:{availability:runs?.length?'recorded' as const:runSteps.length?'unavailable' as const:'no_run' as const,
      steps:steps.flatMap((record,index)=>record.action==='RUN'?[{provenance:{source:'task.build.steps' as const,index},record:structuredClone(record)}]:[]),
      records:(runs??[]).map((record,index)=>({provenance:{source:'task.build.runs' as const,index},record:structuredClone(record),outcome:runOutcome(record)})),
      limitation:'A settled successful exit is command execution evidence only. Released or unresolved custody never becomes successful evidence. No receipt file is re-authenticated.'},
    sufficiency:{meaningfulTests:'unverified' as const,finalCandidateApplicability:'unverified' as const,
      reason:'Recorded checks and RUN history do not supply a trusted binding of meaningful assertions to the final candidate bytes.'},
  };
}

/** Freeze the complete bounded value, including nested provenance and evidence. */
export function freezeCodingReviewInput<T>(value:T):Readonly<T> {
  if (Buffer.byteLength(JSON.stringify(value))>CODING_REVIEW_LIMITS.inputBytes) throw new Error('Review input exceeds the complete in-memory bound.');
  const freeze=(item:unknown):void=>{if(item && typeof item==='object' && !Object.isFrozen(item)){for(const child of Object.values(item))freeze(child);Object.freeze(item);}};
  freeze(value);return value;
}
