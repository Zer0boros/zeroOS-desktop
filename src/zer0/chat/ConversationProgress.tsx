import {Fragment} from 'react';
import type {BuildRunView,BuildStepView} from '../../../shared/buildObservation';
import {CopyText} from '../../components/zeroos/CopyText';
import type {BuildState} from '../state/buildController';
import {FileLabel,timelineStepLabel,type FileOpen} from './BuildTimeline';
import {CODEX_COPY} from './codexCopy';
import {TIMELINE_COPY} from './timelineCopy';
import {recordedNodeCommand} from './commandText';
import {PlanList} from './PlanList';
import {commandOutput,isTestRun,latestCommands,testsThatRan,testSummary,userBuildProse} from './runPresentation';

const C=CODEX_COPY.activity;
type FileGroup={kind:'create'|'edit'|'explore';steps:BuildStepView[]};
type ProgressItem=FileGroup|{kind:'gap';n:number}|{kind:'plan';n:number}|{kind:'tests';n:number}|{kind:'command';run:BuildRunView}|{kind:'note';n:number;text:string};

function collectProgress(state:BuildState,finalSummary:string|null){
 const groups:ProgressItem[]=[];
 const seenNotes=new Set<string>(finalSummary?[finalSummary]:[]);
 const commands=latestCommands(state.runs);
 const runSteps=state.steps.filter(step=>step.action==='RUN');
 // The journal has no run ID. Use position only when the observation proves one receipt per recorded RUN.
 const positioned=runSteps.length===state.runs.length&&state.steps.length===state.task?.stepCount&&state.runs.length===state.task.runCount&&!state.cursor;
 const firstTest=commands.find(isTestRun);
 const lastTest=commands.filter(isTestRun).at(-1);
 const appendRun=(run:BuildRunView,n:number)=>{
  if(!commands.includes(run))return;
  if(isTestRun(run)){if(run===lastTest)groups.push({kind:'tests',n});}
  else if(run.state!=='released'&&run.result?.status!=='not_started')groups.push({kind:'command',run});
 };
 // The latest step can arrive before the intervening pages.
 let previousStep:number|undefined;
 for(const step of state.steps){
  if(previousStep!==undefined&&step.n>previousStep+1)groups.push({kind:'gap',n:step.n});
  previousStep=step.n;
  if(step.action==='RUN'){
   const run=positioned?state.runs[runSteps.indexOf(step)]:undefined;
   if(run)appendRun(run,step.n);
   continue;
  }
  if(step.outcome!=='confirmed'||step.action==='FINAL')continue;
  const note=userBuildProse(step.modelNote);
  if(note&&!seenNotes.has(note)){groups.push({kind:'note',n:step.n,text:note});seenNotes.add(note);}
  if(step.action==='PLAN'){
   if(!groups.some(group=>group.kind==='plan'))groups.push({kind:'plan',n:step.n});
   continue;
  }
  const kind=step.action==='CREATE'?'create':step.action==='EDIT'||step.action==='WRITE'?'edit':
   step.action==='READ'||step.action==='LIST'?'explore':null;
  if(!kind)continue;
  const previous=groups.at(-1);
  if(previous?.kind===kind)previous.steps.push(step);
  else groups.push({kind,steps:[step]});
 }
 if(!positioned)for(const [i,run] of commands.entries())appendRun(run,-i-1);
 if(firstTest&&!groups.some(group=>group.kind==='tests'))groups.push({kind:'tests',n:0});
 if(state.task?.plan&&!groups.some(group=>group.kind==='plan'))groups.unshift({kind:'plan',n:0});
 return groups;
}

function CommandRecord({run}:{run:BuildRunView}){
 const copy=CODEX_COPY.live.commands;
 const command=recordedNodeCommand(run.argv),output=commandOutput(run);
 const tests=testsThatRan(run);
 const count=tests?.status==='passed'?CODEX_COPY.runTruth.passed(tests.counts.passed):tests?.status==='failed'?CODEX_COPY.runTruth.failed(tests.counts.failed):null;
 const label=run.state==='unknown'?C.commandUnconfirmed:run.result?.status==='failed'?C.commandFailed:run.state==='settled'?C.ranCommand:C.runningCommand;
 return <details className="zer0-timeline-group zer0-command-step">
  <summary>{label} · <code>{command}</code></summary>
  {count&&<p>{count}{tests?.current===false?CODEX_COPY.runTruth.earlierVersion:''}</p>}
  <div className="zer0-command-step-actions"><CopyText text={command} label={copy.copyCommand}/>{output&&<CopyText text={output} label={copy.copyOutput}/>}</div>
  {output&&<pre tabIndex={0} className="zer0-build-output" aria-label={copy.output}>{output}</pre>}
 </details>;
}

export function TestsProgress({state,details=false}:{state:BuildState;details?:boolean}){
 const tests=testSummary(state);
 const runs=latestCommands(state.runs).filter(run=>isTestRun(run)&&run.state==='settled'&&run.result?.settlement==='confirmed_foreground'&&run.result.status!=='not_started');
 const commands=runs.map(run=><CommandRecord key={run.id} run={run}/>);
 if(details)return <section aria-label="Tests"><p><strong>{tests.label}</strong></p>{tests.reason&&<p>{tests.reason}</p>}{commands}</section>;
 const label=tests.state==='passed'||tests.state==='failed'?tests.label.replace(/^Tests/,CODEX_COPY.runTruth.ranTests):tests.label;
 return commands.length?<details className="zer0-timeline-group"><summary>{label}</summary>{commands}</details>:
  <p className="zer0-timeline-line">{tests.label}</p>;
}

function FilesProgress({group,files}:{group:FileGroup;files:FileOpen}){
 const rows=[...new Map(group.steps.filter(step=>step.path&&step.path!=='.').map(step=>[step.path,step])).values()];
 const label=group.kind==='create'?C.created(rows.length):group.kind==='edit'?C.edited(rows.length):
  rows.some(step=>step.action==='READ')?C.explored(rows.filter(step=>step.action==='READ').length):C.exploredFolder;
 if(!rows.length)return <p className="zer0-timeline-line">{label}</p>;
 return <details className="zer0-timeline-group">
  <summary>{label}</summary>
  <ul className="zer0-timeline-sub">{rows.map(step=><li key={step.n}><FileLabel label={timelineStepLabel(step)} step={step} files={files}/></li>)}</ul>
 </details>;
}

export function ConversationProgress({state,finalSummary,files}:{state:BuildState;finalSummary:string|null;files:FileOpen}){
 const groups=collectProgress(state,finalSummary);
 if(!groups.length)return null;
 return <div className="zer0-timeline" aria-label={CODEX_COPY.live.region}>
  {groups.map(group=>{
   if(group.kind==='gap')return <p key={`gap-${group.n}`} className="zer0-source-caption">{TIMELINE_COPY.notLoaded}</p>;
   if(group.kind==='plan')return <PlanList key="plan" task={state.task??undefined} activity={state}/>;
   if(group.kind==='tests')return <TestsProgress key="tests" state={state}/>;
   if(group.kind==='note')return <p key={`note-${group.n}`} className="zer0-codex-activity-note">{group.text}</p>;
   if(group.kind==='command')return <CommandRecord key={group.run.id} run={group.run}/>;
   return <Fragment key={group.steps[0].n}><FilesProgress group={group} files={files}/></Fragment>;
  })}
 </div>;
}
