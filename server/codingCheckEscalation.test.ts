import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

// Mocked clock/I/O only: execute the actual watchdog monitoring/cleanup loop.
// Moving pending KILL behind observation makes the grace-crossing case fail.
async function simulate(mismatch=false) {
  const source=await fs.readFile(new URL('./codingCheckWatchdog.ts',import.meta.url),'utf8');
  const start=source.indexOf('  const systemEnv='),end=source.indexOf('  result.reason=',start);
  assert.ok(start>=0&&end>start);
  const body=stripTypeScriptTypes(source.slice(start,end));
  const identities=[{pid:11,sec:101,usec:1,group:11,status:2},{pid:12,sec:102,usec:2,group:11,status:2}];
  let now=1000, observations=0;
  const events:{at:number,args:string[]}[]=[];
  const result={startedAt:1000,peakProcesses:0,peakGeneratedBytes:0,signals:[],cleanup:{helperAttempts:[],rootHandleAttempts:[]},status:'running',settlement:''};
  const execFileSync=(_file:string,args:string[],options:{timeout:number})=>{
    events.push({at:now,args});
    if(args[0]==='observe') {
      if(++observations===1)return JSON.stringify(identities);
      if(observations>2)now+=options.timeout;
      throw new Error('monitoring fault');
    }
    const identity=identities.find(p=>String(p.pid)===args[1]);assert.ok(identity);
    assert.deepEqual(args.slice(1,4),[identity.pid,identity.sec,identity.usec].map(String),'exact start identity sent for helper revalidation');
    if(args[4]==='15')now+=70;
    if(mismatch&&identity.pid===12)throw Object.assign(new Error('reused PID'),{status:75});
    return '';
  };
  const invoke=new Function('fs','job','child','result','execFileSync','Date','setTimeout',`return (async()=>{
    let cause='',unknown=false,terminationAt=0,rootExited=false,closed=false,exitAt=0,stopped=false,disconnected=false;
    const custody=undefined,group=child.pid;
    const seen=new Map(),knownAlive=new Map(),signalled=new Set();
    function terminate(reason,status){if(!cause){cause=reason;result.status=status;terminationAt=Date.now();}}
    function signalRoot(){} // Root handle guards are separately tested in the seven-group repair suite.
    ${body}
    return result;
  })()`);
  await invoke({readdir:async()=>[]},{scratch:'/scratch',output:'/output',helper:'/owned-helper',limits:{graceMs:150,drainMs:700,wallMs:8000,processes:32,generatedBytes:1000}},{pid:11},result,execFileSync,{now:()=>now},(callback:()=>void,ms:number)=>{now+=ms;callback();});
  return {result,events};
}
test('F1 mocked ordering: due identity-checked KILL precedes hanging observation, without duplicate attempts or false settlement',async()=>{
  const {result,events}=await simulate();
  const signals=events.filter(e=>e.args[0]==='signal');
  assert.deepEqual(signals.map(e=>e.args.slice(1)),[['11','101','1','15'],['12','102','2','15'],['11','101','1','9'],['12','102','2','9']]);
  const hanging=events.filter(e=>e.args[0]==='observe')[2];
  assert.ok(signals.filter(e=>e.args[4]==='9').every(e=>e.at<=hanging.at));
  assert.equal(result.status,'unknown');assert.equal(result.settlement,'unknown');
  assert.equal((result.cleanup as {monitoringLost?:boolean}).monitoringLost,true);
});
test('F1 mocked identity refusal removes the stale identity before escalation',async()=>{
  const {result,events}=await simulate(true);
  assert.deepEqual(events.filter(e=>e.args[0]==='signal'&&e.args[1]==='12').map(e=>e.args[4]),['15']);
  assert.ok(events.some(e=>e.args[0]==='signal'&&e.args[1]==='11'&&e.args[4]==='9'));
  assert.equal(result.status,'unknown');assert.equal(result.settlement,'unknown');
});
