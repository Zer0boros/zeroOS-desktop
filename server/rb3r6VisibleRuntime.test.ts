// rb3-r6 v3 (Coordinator): runtime pins, not literal greps. Each message is produced by the running code and must not
// use owner as a word or carry the internal principal id: product read errors (codingProductForms productMessages),
// GET /session/status scope (routes/session.ts handler), the shared identity unavailability text, the Supervisor
// boot stage 4 message (an in-process boot with synthetic runtime stubs, as a05BioVaultSupervisor does), and the
// /permissions/status display label. Base fails on the label and on stage 4; it has no principalLabel field.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test,{mock} from 'node:test';
const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'rb3r6-visible-'));
const root=path.join(temporary,'ZeroOS');
const noop=async()=>{};
mock.module('node:os',{namedExports:{...os,homedir:()=>temporary},defaultExport:{...os,homedir:()=>temporary}});
const {ConfigurationError}=await import('./configErrors.js');
function stub(name:string,namedExports:Record<string,unknown>){mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});}
stub('config',{readConfig:async()=>({dataRoot:root,layoutVersion:1}),writeConfig:async()=>{throw new Error('Configuration mutation forbidden in synthetic test');},DEFAULT_CONFIG:{dataRoot:root,layoutVersion:1},ConfigurationError,configFilePath:()=>path.join(temporary,'config.json'),publishPrivateConnection:()=>{throw new Error('synthetic: no private connection');},privateConnectionCertificatePaths:()=>{throw new Error('synthetic: no private connection');}});
const runtime=()=>({state:'ready',loaded:true,reasoningAvailable:true,model:'synthetic',runtime:'synthetic'});
stub('modelProvider',{localMlxProvider:{status:runtime,start:async()=>runtime(),load:async()=>runtime(),stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});
stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const BAD=/\bowner\b|local-owner/i;
const clean=(label:string,messages:string[])=>{assert.ok(messages.length>0,label);for(const m of messages){assert.equal(typeof m,'string',label);assert.doesNotMatch(m,BAD,`${label}: ${m}`);}};

test('product read errors: every productMessages text (and the OWNER_REVIEW_REQUIRED one) is owner-free',async()=>{
 const forms=await import('./codingProductForms.js');
 const texts=Object.values(forms.productMessages);assert.ok(texts.length>=11);clean('productMessages',texts);
 assert.equal(forms.productMessages.OWNER_REVIEW_REQUIRED,'An explicit Mac admin review is required.');
});
test('GET /session/status: the route handler sends a Mac admin scope',async()=>{
 const {handle}=await import('./routes/session.js');const sent:unknown[]=[];
 const handled=await handle({req:{method:'GET'},res:{},url:new URL('http://127.0.0.1/session/status'),sendJson:(_r:unknown,code:number,body:unknown)=>{sent.push([code,body]);},readJson:async()=>({}),streamUpload:async()=>{}} as never);
 assert.equal(handled,true);assert.equal(sent.length,1);const [code,body]=sent[0] as [number,{ok:boolean;data:{scope:string;transport:string}}];
 assert.equal(code,200);assert.equal(body.data.scope,'local Mac admin session');clean('session status',[body.data.scope,body.data.transport]);
});
test('shared identity unavailability texts are owner-free',async()=>{
 const {IDENTITY_UNAVAILABLE}=await import('../shared/contracts/identity.js');
 clean('IDENTITY_UNAVAILABLE',Object.values(IDENTITY_UNAVAILABLE));assert.match(IDENTITY_UNAVAILABLE.disabled,/one local Admin session/);
});
test('Supervisor boot stage 4 (Security) message, produced by an in-process boot, names the Mac admin Permission Engine',async()=>{
 const {create}=await import('./dataRoot.js');assert.equal((await create(root)).ok,true);
 const supervisor=await import('./supervisor.js');
 supervisor.start();let stage;
 for(let i=0;i<400&&!stage;i++){const s=supervisor.status();const b=s.bootStages[4];if(b&&b.state!=='running'&&b.state!=='pending'&&b.message!=='Checking...')stage=b;else if(s.lifecycle==='startup_failed'||s.lifecycle==='recovery')break;else await new Promise(r=>setTimeout(r,25));}
 await supervisor.waitForCurrentTransition();
 const s=supervisor.status();
 if(s.lifecycle==='ready'||s.lifecycle==='active'){supervisor.stop();await supervisor.waitForCurrentTransition();}
 assert.ok(stage,`stage 4 ran: ${JSON.stringify(s.bootStages.map(b=>[b.name,b.state,b.message]))}`);
 assert.equal(stage.name,'Security');
 assert.match(stage.message,/local Mac admin Permission Engine active/);clean('boot stage 4',[stage.message]);
 clean('boot stage messages',s.bootStages.map(b=>b.message).filter(Boolean));
});
test('/permissions/status display label is Mac admin; the raw principal is the only internal-id string',async()=>{
 const pe=await import('./permissions.js');const st=await pe.statusAtRoot(root) as Record<string,unknown>;
 assert.equal(st.principal,'local-owner');assert.equal(st.principalLabel,'Admin');clean('principalLabel',[st.principalLabel as string]);
});
test.after(async()=>{await fs.rm(temporary,{recursive:true,force:true});});
