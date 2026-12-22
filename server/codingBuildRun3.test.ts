import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_LIMITS, newBuildProgress, newBuildProgressBare, newBuildProgressWithPlan, parseBuildProgress, runBuildLoop, type BuildProgress } from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

async function scenario(actions: Record<string, unknown>[], options: {
  capacity?: number; contextBytes?: number; checkpoint?: (root:string)=>Promise<void>; setup?: (root:string)=>Promise<void>;
  /** When true, start plan-less (for exercising a real PLAN pair in messages). */
  bare?: boolean;
  onStepBoundary?: () => Promise<
    | { action: 'continue' }
    | { action: 'pause'; reasonCode: string; reason: string }
    | { action: 'deliver'; userText: string; engineLine: string }
  >;
} = {}) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'build-run3-')));
  await fs.mkdir(path.join(root,'app'));await options.setup?.(root);
  const saved: BuildProgress[]=[];const calls:AIRuntimeMessage[][]=[];
  const prompt='Exact Owner requirements: café 🚀\nKeep every character.';
  const progress=options.bare ? newBuildProgressBare() : newBuildProgressWithPlan();
  if(options.contextBytes)Object.assign(progress.limits,{contextBytes:options.contextBytes});
  const provider={id:'local-mlx',status:()=>({loaded:true,state:'ready',model:'fixture',runtime:'fixture'}),
    countCallerTokens:async(messages:AIRuntimeMessage[])=>({promptTokens:Buffer.byteLength(JSON.stringify(messages)),contextWindowTokens:options.capacity??131072}),
    generateCaller:async(messages:AIRuntimeMessage[],selection: {maxTokens:number},_signal:AbortSignal,hooks:{inspectWire:(wire:string)=>void;beforeDispatch:()=>Promise<void>})=>{
      assert.ok(Buffer.byteLength(JSON.stringify(messages))+selection.maxTokens <= (options.capacity??131072),'actual provider context fits');
      calls.push(structuredClone(messages));hooks.inspectWire(JSON.stringify({messages}));await hooks.beforeDispatch();
      return {text:JSON.stringify({kind:'zeroos.build-action',version:1,...actions.shift()}),provider:'local-mlx',model:'fixture',runtime:'fixture',mode:'coding',callerResponseFormat:'json-object'};
    }} as unknown as ModelProvider;
  const pending=runBuildLoop({progress,worktree:root,roots:['app'],prompt,allowed:rel=>rel==='app'||rel.startsWith('app/'),checkpoint:async()=>options.checkpoint?.(root),signal:new AbortController().signal,persist:async p=>{saved.push(p);},provider,unconfirmed:()=>{},modelSeen:async()=>{},
    ...(options.onStepBoundary ? { onStepBoundary: options.onStepBoundary } : {})});
  return {root,prompt,saved,calls,pending};
}

test('new limits use reviewed session ceilings; old closed limit shapes retain exact values',()=>{
  assert.equal(BUILD_LIMITS.steps,200);assert.equal(BUILD_LIMITS.wallMs,3600000);assert.equal(BUILD_LIMITS.turnTokens,4096);assert.equal(BUILD_LIMITS.tokens,2000000);assert.equal(BUILD_LIMITS.historyBytes,524288);
  const old={version:1,mode:'build',limits:{steps:32,wallMs:120000,tokens:131072,turnTokens:2048,contextBytes:131072,responseBytes:65536,fileBytes:65536,entries:200,historyBytes:262144},steps:[],chargedTokens:0};
  assert.deepEqual(parseBuildProgress(old),old);
  const run2={...old,limits:{...old.limits,historyBytes:524288,runs:40,runTailBytes:2048}};
  assert.deepEqual(parseBuildProgress(run2),run2);
  assert.throws(()=>parseBuildProgress({...old,limits:{...old.limits,runs:40}}));
  assert.throws(()=>parseBuildProgress({...old,limits:{...old.limits,unknown:1}}));
  assert.throws(()=>parseBuildProgress({...old,runs:[]}));
  assert.throws(()=>parseBuildProgress({...old,steps:[{n:1,action:'RUN',outcome:'confirmed',summary:'no legacy authority'}]}));
});

test('CREATE and WRITE create nested parents under existing approved root',async()=>{
  const f=await scenario([{action:'CREATE',path:'app/css/style.css',text:'body{}'},{action:'WRITE',path:'app/js/main.js',text:'true;'},{action:'FINAL',summary:'done'}]);
  try{await f.pending;assert.equal(await fs.readFile(path.join(f.root,'app/css/style.css'),'utf8'),'body{}');assert.equal(await fs.readFile(path.join(f.root,'app/js/main.js'),'utf8'),'true;');assert.ok(f.saved.at(-1)!.steps.every(s=>s.outcome==='confirmed'));}finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('partial mkdir interruption retains unknown step and parents without file confirmation',async()=>{
  const f=await scenario([{action:'CREATE',path:'app/css/deep/style.css',text:'body{}'}],{checkpoint:async root=>{if(await fs.lstat(path.join(root,'app/css')).catch(()=>null))throw new Error('synthetic interruption');}});
  try{await assert.rejects(f.pending,/synthetic interruption/);assert.equal(f.saved.at(-1)!.steps[0].outcome,'unknown');assert.ok((await fs.lstat(path.join(f.root,'app/css'))).isDirectory());await assert.rejects(fs.lstat(path.join(f.root,'app/css/deep/style.css')),{code:'ENOENT'});}finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('old bodies compact to omission markers for actual capacity while exact Owner input remains',async()=>{
  // B14: system prompt grew (~184B) for SEARCH/DRAFT_*; bump capacity so the same omit-path still fits.
  const f=await scenario([{action:'READ',path:'app/large.txt'},{action:'WRITE',path:'app/output.txt',text:'z'.repeat(10000)},{action:'FINAL',summary:'done'}],{capacity:9200,setup:async root=>fs.writeFile(path.join(root,'app/large.txt'),'x'.repeat(10000))});
  try{await f.pending;assert.equal(f.calls.length,3);assert.ok(JSON.stringify(f.calls[1]).includes('omitted'));assert.ok(JSON.stringify(f.calls[2]).includes('omitted'));for(const messages of f.calls)assert.equal(messages[1].content,JSON.stringify({task:f.prompt,approvedRoots:['app']}));assert.deepEqual(f.saved.at(-1)!.steps.map(s=>s.action),['READ','WRITE','FINAL']);}finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('irreducible Owner input stops before generation with truthful context limit',async()=>{
  const f=await scenario([{action:'FINAL',summary:'never'}],{capacity:4097});
  try{await assert.rejects(f.pending,/BUILD_CONTEXT_LIMIT/);assert.equal(f.calls.length,0);assert.equal(f.saved.at(-1)!.stopReason,'context_limit');}finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('nested creation refuses absent approved root and substituted parent without outside effects',async()=>{
  for(const kind of ['missing-root','symlink','file'] as const) {
    const outside=await fs.mkdtemp(path.join(os.tmpdir(),'build-run3-outside-'));
    const f=await scenario([{action:'CREATE',path:'app/css/deep/style.css',text:'bad'},{action:'FINAL',summary:'refused'}],{setup:async root=>{
      if(kind==='missing-root')await fs.rmdir(path.join(root,'app'));
      else if(kind==='symlink')await fs.symlink(outside,path.join(root,'app/css'));
      else await fs.writeFile(path.join(root,'app/css'),'file');
    }});
    try{await f.pending;assert.equal(f.saved.at(-1)!.steps[0].outcome,'refused');assert.deepEqual(await fs.readdir(outside),[]);if(kind==='missing-root')await assert.rejects(fs.lstat(path.join(f.root,'app')),{code:'ENOENT'});}finally{await fs.rm(f.root,{recursive:true,force:true});await fs.rm(outside,{recursive:true,force:true});}
  }
});

test('new session supports more than 32 steps with bounded cumulative charging',async()=>{
  const f=await scenario([...Array.from({length:35},()=>({action:'LIST',path:'app'})),{action:'FINAL',summary:'done'}]);
  try{await f.pending;assert.equal(f.saved.at(-1)!.steps.length,36);assert.equal(f.saved.at(-1)!.stopReason,'final');assert.ok(f.saved.at(-1)!.chargedTokens<=2000000);}finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('byte-bound compaction keeps original prompt and durable history',async()=>{
  // Bound must clear the pinned system+Owner framing (~4 KiB today); body still forces a compact.
  const bound=6000;
  const f=await scenario([{action:'READ',path:'app/large.txt'},{action:'FINAL',summary:'done'}],{contextBytes:bound,setup:async root=>fs.writeFile(path.join(root,'app/large.txt'),'x'.repeat(10000))});
  try{await f.pending;assert.ok(JSON.stringify(f.calls[1]).includes('omitted'));assert.ok(Buffer.byteLength(JSON.stringify(f.calls[1]))<=bound);assert.equal(f.calls[1][1].content,f.calls[0][1].content);assert.equal(f.saved.at(-1)!.steps[0].outcome,'confirmed');}finally{await fs.rm(f.root,{recursive:true,force:true});}
});


test('B10 PLAN pair and Owner task survive compaction under pressure',async()=>{
  const planItems=[{text:'keep-plan-alpha'},{text:'keep-plan-beta'},{text:'keep-plan-gamma'}];
  const f=await scenario([
    {action:'READ',path:'app/a.txt'},
    {action:'PLAN',items:planItems},
    {action:'READ',path:'app/b.txt'},
    {action:'WRITE',path:'app/out.txt',text:'z'.repeat(12000)},
    {action:'FINAL',summary:'done'},
  ],{bare:true,capacity:14000,setup:async root=>{
    await fs.writeFile(path.join(root,'app/a.txt'),'a'.repeat(12000));
    await fs.writeFile(path.join(root,'app/b.txt'),'b'.repeat(12000));
  }});
  try{
    await f.pending;
    const last=f.calls.at(-1)!;
    assert.equal(last[0].role,'system');
    assert.equal(last[1].content,JSON.stringify({task:f.prompt,approvedRoots:['app']}));
    const wire=JSON.stringify(last);
    assert.ok(wire.includes('keep-plan-alpha'),'PLAN body remains visible');
    assert.ok(wire.includes('keep-plan-beta'));
    assert.ok(wire.includes('omitted'),'some bulky pair was compacted');
    const planOmitted=last.some(m=>m.role==='assistant' && m.content.includes('"action":"PLAN"') && m.content.includes('omitted'));
    assert.equal(planOmitted,false,'PLAN pair must not be omitted');
    assert.deepEqual(f.saved.at(-1)!.steps.map(s=>s.action),['READ','PLAN','READ','WRITE','FINAL']);
    assert.ok(f.saved.at(-1)!.plan?.items.some(i=>i.text==='keep-plan-alpha'));
  }finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('B10 prefers compacting LIST/READ before WRITE under tight capacity',async()=>{
  // WRITE is older; READ is newer. Old FIFO would omit WRITE first; B10 omits READ first.
  const writeText='W'.repeat(2000);
  const f=await scenario([
    {action:'WRITE',path:'app/out.txt',text:writeText},
    {action:'READ',path:'app/large.txt'},
    {action:'FINAL',summary:'done'},
  ],{capacity:16000,setup:async root=>fs.writeFile(path.join(root,'app/large.txt'),'R'.repeat(7000))});
  try{
    await f.pending;
    const atFinal=f.calls[2]!;
    const readOmitted=atFinal.some(m=>m.role==='assistant' && m.content.includes('"action":"READ"') && m.content.includes('omitted'));
    const writeStill=atFinal.some(m=>m.role==='assistant' && m.content.includes(writeText));
    assert.ok(readOmitted,'newer READ pair compacted in preference to older WRITE');
    assert.ok(writeStill,'older WRITE body kept (not FIFO-oldest)');
    for(const messages of f.calls)assert.equal(messages[1].content,JSON.stringify({task:f.prompt,approvedRoots:['app']}));
  }finally{await fs.rm(f.root,{recursive:true,force:true});}
});

test('B10 steer injections do not break compaction pair mapping',async()=>{
  let boundaries=0;
  const f=await scenario([
    {action:'READ',path:'app/large.txt'},
    {action:'WRITE',path:'app/out.txt',text:'z'.repeat(8000)},
    {action:'FINAL',summary:'done'},
  ],{
    capacity:14000,
    setup:async root=>fs.writeFile(path.join(root,'app/large.txt'),'x'.repeat(8000)),
    onStepBoundary:async()=>{
      boundaries+=1;
      if(boundaries===2) return {action:'deliver',userText:'steer-pin-xyz',engineLine:'engine-steer-xyz'};
      return {action:'continue'};
    },
  });
  try{
    await f.pending;
    assert.ok(boundaries>=2);
    const wire=JSON.stringify(f.calls);
    assert.ok(wire.includes('steer-pin-xyz'));
    assert.ok(wire.includes('engine-steer-xyz'));
    assert.ok(wire.includes('omitted'));
    // Steer user messages remain (not treated as step pairs / not crushed by index math).
    const last=f.calls.at(-1)!;
    assert.ok(last.some(m=>m.role==='user' && m.content.includes('steer-pin-xyz')));
    assert.ok(last.some(m=>m.role==='user' && m.content.includes('engine-steer-xyz')));
    for(const messages of f.calls)assert.equal(messages[1].content,JSON.stringify({task:f.prompt,approvedRoots:['app']}));
    assert.deepEqual(f.saved.at(-1)!.steps.map(s=>s.action),['READ','WRITE','FINAL']);
    assert.equal(f.saved.at(-1)!.stopReason,'final');
  }finally{await fs.rm(f.root,{recursive:true,force:true});}
});
