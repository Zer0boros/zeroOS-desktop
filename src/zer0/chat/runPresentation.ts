import type {BuildRunView} from '../../../shared/buildObservation';
import type {BuildState} from '../state/buildController';
import {CODEX_COPY} from './codexCopy';

export const isTestRun=(run:BuildRunView)=>run.argv[0]==='--test';

export function latestCommands(runs:readonly BuildRunView[]){
 const latest=new Map<string,BuildRunView>();
 for(const run of runs){const key=JSON.stringify(run.argv);latest.delete(key);latest.set(key,run);}
 return [...latest.values()];
}

export function testsThatRan(run:BuildRunView){
 const result=run.result;
 if(run.state!=='settled'||result?.settlement!=='confirmed_foreground')return null;
 return result.tests??null;
}

type TestState='passed'|'failed'|'working'|'didNotRun'|'incomplete';
type Tests={state:TestState;label:string;reason?:string};
export function testSummary(state:Pick<BuildState,'runs'|'task'|'cursor'|'stale'>):Tests{
 const copy=CODEX_COPY.runTruth;
 const recorded=latestCommands(state.runs).filter(isTestRun);
 const runs=recorded.filter(run=>testsThatRan(run)?.current!==false);
 if(state.stale||state.cursor||state.runs.length<(state.task?.runCount??0))return {state:'incomplete',label:copy.unavailable};
 if(runs.some(run=>run.state==='running'||run.state==='claimed'||run.state==='bootstrap_bound'||run.state==='group_bound')){
  return {state:'working',label:copy.working};
 }
 if(!runs.length){
  if(recorded.length)return {state:'incomplete',label:copy.unavailable,reason:copy.noCurrentTests};
  const task=state.task;
  const requested=task?.plan?.items.some(item=>!!item.testStatus||archivedTestStep(item.text,item.check))
   || archivedTestStep(task?.prompt??'',undefined);
  return {state:'didNotRun',label:copy.didNotRun,...(!task?.active&&requested?{reason:copy.noCommandStarted}:{})};
 }
 const readings=runs.map(testsThatRan);
 const failed=readings.reduce((total,receipt)=>total+(receipt?.counts.failed??0),0);
 if(failed>0)return {state:'failed',label:copy.failed(failed)};
 if(runs.every((run,index)=>readings[index]?.status==='passed'&&run.result?.exitCode===0)){
  const passed=readings.reduce((total,receipt)=>total+(receipt?.counts.passed??0),0);
  if(passed>0)return {state:'passed',label:copy.passed(passed)};
 }
 if(runs.every(run=>run.result?.status==='not_started'&&run.result.settlement==='not_started')){
  return {state:'didNotRun',label:copy.didNotRun,reason:copy.couldNotStart};
 }
 if(runs.some(run=>run.result?.status==='failed'&&run.result.settlement==='confirmed_foreground')){
  return {state:'failed',label:copy.commandFailed};
 }
 return {state:'incomplete',label:copy.unavailable,reason:copy.noVerifiedResults};
}

const internal=/\b(?:Blocked|BUILD_[A-Z0-9_]+|Pipe EOF|(?:task|draft|run)_[a-z0-9][a-z0-9_-]{3,}|Step journal|Confirmed by ZER0)\b/i;
const testClaim=/\b(?:test(?:s|ing)?|assertions?|suites?|specs?|checks?|node:test)\b[^;.!?\n]*\b(?:pass(?:es|ed|ing)?|fail(?:ed|s|ing)?|succeed(?:ed|s)?|ran|run successfully|green|working|complete(?:d)?)\b|\b(?:all|[0-9]+)\s+\w+\s+(?:pass(?:ed)?|fail(?:ed)?)(?=\W|$)|\b(?:ran|passed|failed|verified)\b[^;.!?\n]*\btests?\b/i;
/** Model prose may describe the project. Test outcomes come from receipts. */
export function userBuildProse(text:string|null|undefined){
 const raw=text?.trim();
 if(!raw||/^(?:done|finished|complete)[.!]?$/i.test(raw))return null;
 return raw.split('\n').map(line=>line.split(/(?<=[.!?])\s+|;\s*/).filter(part=>!internal.test(part)&&!testClaim.test(part)).join(' ')).join('\n').trim()||null;
}

export function archivedTestStep(text:string,check:string|undefined){
 return /\b(?:run|execute|verify|check)(?:\s+\w+){0,4}\s+tests?\b/i.test(text)
  || /^(?:(?:node|unit|app)\s+)?tests?$|^node:test$/i.test(check?.trim()??'');
}

export function commandOutput(run:BuildRunView){
 // Only confirmed command streams are output. Engine diagnostics belong to non-running or unconfirmed receipts.
 if(run.state!=='settled'||run.result?.settlement!=='confirmed_foreground'||run.result.status==='not_started')return '';
 return [run.result.stdout,run.result.stderr].map(stream=>stream.trimEnd()).filter(Boolean).join('\n');
}
