/** Trusted, per-job, detached watchdog. Uses only Node builtins and the fixed
 * native helper; fixture code cannot read/write its control directory. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifySealedJob, emptyReceipt, codingCheckEnvironment, checkInputIdentities, type SealedCheckJob, type ProcessIdentity, type CheckReceipt } from './codingCheckRunner.ts';

export type ForegroundCustody = {identity:{pid:number;sec:number;usec:number};signal:AbortSignal;onExec:()=>void};
export async function watchCodingCheck(job: SealedCheckJob, custody?:ForegroundCustody) {
  const result=emptyReceipt(job);
  if(custody)result.limitations=[...result.limitations.slice(0,5),'Run33 internal workspace CHECK; no caller/model loop, dependency acquisition or CHECK recovery disposition.'];
  if(custody)result.custodyObservation={successfulSamples:0,emptySamples:0,retainedIdentities:0,overflowSample:null};
  let disconnected=false, stopped=false;
  if(custody){stopped=custody.signal.aborted;custody.signal.addEventListener('abort',()=>{stopped=true;},{once:true});}
  else {process.stdin.setEncoding('utf8'); process.stdin.on('data',s=>{if(String(s).includes('stop'))stopped=true;});
  process.stdin.on('end',()=>{disconnected=true;}); process.stdin.resume();}
  process.on('SIGTERM',()=>{stopped=true;}); process.on('SIGINT',()=>{stopped=true;});
  async function publish() {
    result.finishedAt=Date.now();result.durationMs=result.finishedAt-result.startedAt;
    if(custody&&Buffer.byteLength(JSON.stringify(result))>262144)throw new Error('Private result capacity');
    const tmp=path.join(job.control,'receipt.tmp');const file=await fs.open(tmp,'wx',0o600);try{await file.writeFile(JSON.stringify(result));if(custody)await file.sync();}finally{await file.close();}await fs.rename(tmp,path.join(job.control,'receipt.json'));if(custody){const dir=await fs.open(job.control,'r');try{await dir.sync();}finally{await dir.close();}}
  }
  try {await verifySealedJob(job);} catch(e) {result.reason=String(e);await publish();return;}
  if(disconnected||stopped){result.status='cancelled';result.reason='stop_before_start';await publish();return;}
  const child=spawn(job.helper,[custody?'launch-custody':'launch',String(job.limits.fileBytes),'/usr/bin/sandbox-exec','-p',result.profile,job.executable,...job.argv],{
    cwd:job.candidate,detached:!custody,stdio:['ignore','pipe','pipe',custody?'pipe':'ignore'],env:codingCheckEnvironment(job)});
  if(custody)child.stdio[3]?.on('data',(b:Buffer)=>{if(b.toString()==='E')custody.onExec();});
  const group=custody?custody.identity.pid:child.pid;
  let rootExited=false, closed=false, exitAt=0, error='', cause='', unknown=false, terminationAt=0;
  const seen=new Map<number,ProcessIdentity>(); const signalled=new Set<string>();
  // Retain the last confirmed live identities when an observation fails.
  const knownAlive=new Map<number,ProcessIdentity>();
  const rootAttempts=new Set<number>();
  function signalRoot(signal:15|9) {
    // A retained JS object/PID is not ownership proof. ChildProcess.kill uses
    // Node's live child handle, and returns false if that handle has closed.
    // Recheck exit fields on every attempt; `killed` only means a signal was sent.
    if(custody||rootExited||child.exitCode!==null||child.signalCode!==null||rootAttempts.has(signal))return;
    rootAttempts.add(signal);
    try {result.cleanup.rootHandleAttempts.push({signal,accepted:child.kill(signal===15?'SIGTERM':'SIGKILL')});}
    catch(e) {result.cleanup.rootHandleAttempts.push({signal,accepted:false,error:String(e)});}
  }
  const output={stdout:{hash:createHash('sha256'),chunks:[] as Buffer[],bytes:0,retained:0},stderr:{hash:createHash('sha256'),chunks:[] as Buffer[],bytes:0,retained:0}};
  function terminate(reason:string,status:CheckReceipt['status']) {if(!cause){cause=reason;result.status=status;terminationAt=Date.now();}}
  for(const name of ['stdout','stderr'] as const)child[name]!.on('data',(bytes:Buffer)=>{
    const stream=output[name];stream.hash.update(bytes);stream.bytes+=bytes.length;
    const retain=Math.min(bytes.length,16384-stream.retained);if(retain>0){stream.chunks.push(bytes.subarray(0,retain));stream.retained+=retain;}
    if(output.stdout.bytes+output.stderr.bytes>job.limits.outputBytes)terminate('output','limit_exceeded');
  });
  child.on('error',e=>{error=e.message;});
  child.once('exit',(code,sig)=>{rootExited=true;exitAt=Date.now();result.exitCode=code;result.exitSignal=sig;});
  child.once('close',()=>{closed=true;});
  await new Promise<void>(resolve=>{child.once('spawn',resolve);child.once('error',()=>resolve());});
  if(!child.pid){result.reason=error||'spawn_failed';await publish();return;}
  try {await fs.writeFile(path.join(job.control,'started.json'),JSON.stringify({pid:child.pid,watchdog:process.pid}),{flag:'wx',mode:0o600});}
  catch {unknown=true;terminate('control_write_failed','unknown');}
  result.startedAt=Date.now();
  const systemEnv={PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'};
  function signalKnown() {
      const sig=Date.now()-terminationAt>=job.limits.graceMs?9:15;
      for(const p of knownAlive.values()){
        const key=`${p.pid}:${p.sec}:${p.usec}:${sig}`;
        if(signalled.has(key))continue;
        const until=terminationAt+(sig===15?job.limits.graceMs:job.limits.graceMs+job.limits.drainMs);
        const remaining=until-Date.now();if(remaining<=0)break;
        signalled.add(key); // At most one helper attempt per identity and phase.
        const attempt={pid:p.pid,sec:p.sec,usec:p.usec,signal:sig};
        try {
          execFileSync(job.helper,['signal',String(p.pid),String(p.sec),String(p.usec),String(sig)],{timeout:Math.min(1000,remaining),env:systemEnv,stdio:'pipe'});
          // Helper exit 0 can also mean already absent; never equate it to exit proof.
          result.signals.push(attempt);result.cleanup.helperAttempts.push({...attempt,outcome:'completed'});
        }catch(e){
          unknown=true;
          const mismatch=(e as {status?:number}).status===75;
          result.cleanup.helperAttempts.push({...attempt,outcome:mismatch?'identity_mismatch':'unavailable'});
          if(mismatch)knownAlive.delete(p.pid); // Never target a replacement identity.
        }
      }
      const rootSignal=Date.now()-terminationAt>=job.limits.graceMs?9:15;
      const rootAttempt=result.cleanup.helperAttempts.find(a=>a.pid===child.pid&&a.signal===rootSignal);
      if(unknown&&(!rootAttempt||rootAttempt.outcome==='unavailable'))signalRoot(rootSignal);
  }
  async function generated() {
    let total=0,entries=0;
    async function visit(dir:string,root=false){
      let names:string[];
      try {names=await fs.readdir(dir);}
      catch(e) {
        const code=(e as NodeJS.ErrnoException).code;
        if(!root&&(code==='ENOENT'||code==='ENOTDIR'))return;
        throw e;
      }
      for(const name of names){
      if(++entries>10000)throw new Error('Generated inventory limit');
      const full=path.join(dir,name);
      let st;
      try {st=await fs.lstat(full);}
      catch(e) {if((e as NodeJS.ErrnoException).code==='ENOENT')continue;throw e;}
      if(st.isDirectory()&&!st.isSymbolicLink())await visit(full);else if(st.isFile())total+=st.size;
      // Never follow a fixture-created link into other inputs/host paths.
    }}
    await visit(job.scratch,true);await visit(job.output,true);return total;
  }
  let emptySamples=0;
  for(;;){
    if(cause&&Date.now()-terminationAt>=job.limits.graceMs+job.limits.drainMs){unknown=true;break;}
    // Due escalation owns this window before another blocking observation.
    if(cause&&Date.now()-terminationAt>=job.limits.graceMs)signalKnown();
    // Signaling can block too; re-evaluate the deadline and phase afterwards.
    if(cause&&Date.now()-terminationAt>=job.limits.graceMs+job.limits.drainMs){unknown=true;break;}
    const alive:ProcessIdentity[]=[];
    let sampleSucceeded=false;
    // TERM-phase observations stop at grace; due KILL was attempted above.
    const phaseEnd=terminationAt+(Date.now()-terminationAt<job.limits.graceMs?job.limits.graceMs:job.limits.graceMs+job.limits.drainMs);
    const observationTimeout=cause?Math.max(1,Math.min(1000,phaseEnd-Date.now())):1000;
    try {
      const raw: string=execFileSync(job.helper,[custody?'observe-custody':'observe',String(group),...[...seen.keys()].map(String)],{encoding:'utf8',timeout:observationTimeout,maxBuffer:1024*1024,env:systemEnv});
      let rows:ProcessIdentity[];
      if(custody){const sample=JSON.parse(raw) as {complete:boolean;group:number;observer:{pid:number;sec:number;usec:number};members:ProcessIdentity[];identities:ProcessIdentity[]};if(sample.complete!==true||sample.group!==group||!sample.observer)throw new Error('Incomplete custody sample');
        const own=sample.members.find(p=>p.pid===custody.identity.pid);if(!own||own.sec!==custody.identity.sec||own.usec!==custody.identity.usec||own.group!==group||own.status===5)throw new Error('Custodian ownership lost');
        rows=[...sample.members,...sample.identities].filter(p=>!(p.pid===own.pid&&p.sec===own.sec&&p.usec===own.usec)&&!(p.pid===sample.observer.pid&&p.sec===sample.observer.sec&&p.usec===sample.observer.usec));
      }else rows=JSON.parse(raw) as ProcessIdentity[];
      const current: Map<number,ProcessIdentity>=new Map(rows.map(p=>[p.pid,p]));
      for(const p of current.values()){
        const before=seen.get(p.pid);
        if(before&&(before.sec!==p.sec||before.usec!==p.usec)) {unknown=true;continue;}
        if(!before&&p.group!==group){unknown=true;continue;}
        if(custody&&!before&&seen.size>=128){unknown=true;result.custodyObservation!.overflowSample={members:current.size,unretained:[...current.values()].filter(p=>!seen.has(p.pid)).length,sha256:createHash('sha256').update(raw).digest('hex')};terminate('lifetime_identities','limit_exceeded');continue;}
        seen.set(p.pid,p);
        if(p.status!==5) {alive.push(p);if(p.group!==group)unknown=true;}
      }
      knownAlive.clear();for(const p of alive)knownAlive.set(p.pid,p);
      result.peakProcesses=Math.max(result.peakProcesses,alive.length);
      if(alive.length>job.limits.processes)terminate('processes','limit_exceeded');
      const bytes=await generated();result.peakGeneratedBytes=Math.max(result.peakGeneratedBytes,bytes);
      if(bytes>job.limits.generatedBytes)terminate('storage','limit_exceeded');
      sampleSucceeded=true;if(custody)result.custodyObservation!.successfulSamples++;
    }catch{unknown=true;result.cleanup.monitoringLost=true;}
    if(unknown)terminate('observation_unconfirmed','unknown');
    if(stopped)terminate('stop','cancelled');else if(disconnected)terminate('backend_disconnect','cancelled');
    if(Date.now()-result.startedAt>=job.limits.wallMs)terminate('deadline','timed_out');
    if(rootExited && !alive.length && !closed && Date.now()-exitAt>=job.limits.drainMs){unknown=true;terminate('unaccounted_child_or_stream','unknown');}
    if(cause)signalKnown();
    emptySamples=sampleSucceeded&&alive.length===0?emptySamples+1:0;
    if(custody){result.custodyObservation!.emptySamples=emptySamples;result.custodyObservation!.retainedIdentities=seen.size;}
    if(rootExited&&closed&&emptySamples>=2)break;
    if(cause&&Date.now()-terminationAt>job.limits.graceMs+job.limits.drainMs){unknown=true;break;}
    await new Promise(r=>setTimeout(r,25));
  }
  result.observed=[...seen.values()];
  result.cleanup.rootExitObserved=rootExited;
  result.cleanup.knownUnresolved=[...knownAlive.values()].filter(p=>!(rootExited&&p.pid===child.pid));
  result.settlement=unknown?'unknown':'confirmed_foreground';
  result.status=unknown?'unknown':cause?result.status:result.exitCode===0?'passed':'failed';
  result.reason=cause||error||'exit';
  if(!unknown){
    try{result.inputsUnchanged=JSON.stringify(await checkInputIdentities(job))===JSON.stringify(job.inputs);if(!result.inputsUnchanged){result.status='unknown';result.reason='inputs_changed';result.settlement='unknown';}}
    catch{result.status='unknown';result.reason='input_verification_unavailable';result.settlement='unknown';}
  }
  for(const name of ['stdout','stderr'] as const){const s=output[name];let retained=s.retained;const raw=Buffer.concat(s.chunks);if(custody){let lo=0,hi=retained;while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(Buffer.byteLength(JSON.stringify(raw.subarray(0,mid).toString('utf8')))<=16384)lo=mid;else hi=mid-1;}retained=lo;}result[name]={text:raw.subarray(0,retained).toString('utf8'),bytes:s.bytes,retainedBytes:retained,omittedBytes:s.bytes-retained,sha256:s.hash.digest('hex')};}
  // Parser rejection/harness denial is unavailable, never an unrestricted retry.
  if(result.status==='failed'&&/sandbox-exec:|sandbox_apply:/.test(result.stderr.text)){result.status='unavailable';result.reason='sandbox_start_refused';}
  await publish();
  child.stdout!.destroy();child.stderr!.destroy();child.unref();
}
if(path.resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
  try{await watchCodingCheck(JSON.parse(await fs.readFile(process.argv[2],'utf8')));process.exit(0);}
  catch{process.stderr.write('Check watchdog failed; settlement UNKNOWN.\n');process.exit(1);}
}
