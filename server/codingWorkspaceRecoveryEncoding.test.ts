import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID,randomBytes } from 'node:crypto';
import { workspaceHash,emptyWorkspaceFields,workspaceRecoveryHeadroom,recoverySourceObjects,parseWorkspaceRecoveryFields, type WorkspaceFields,type WorkspaceRecoveryFields,type WorkspaceRecoveryDecision, type WorkspaceWrite } from './codingWorkspaceForms.js';
const id=(p:string)=>p+'_'+randomUUID(),hash=()=>randomBytes(32).toString('hex');
/** All 24 completed calls plus the final pending allocation batch. The actual
 * serialized allocator durably publishes presence before another call, and a
 * required failure latches. Thus at most its current two-artifact edit batch can
 * be incomplete; 48 simultaneously reserved hashes is not a reachable turn. */
test('maximal 24-call custody, two decisions, topology, fulfilment and temps fit real 65536 pretty-JSON allowance',()=>{
 const n=Number.MAX_SAFE_INTEGER,turnId=id('wu'),workspaceId=id('ws'),freshId=id('wu'),root={path:'/synthetic/workspace',dev:n,ino:n};
 const producer={pid:2147483647,sec:n,usec:999999,pgid:2147483647,incarnation:id('ai')};
 const slot={turnId,producer,observer:{path:'/'+Array(4).fill('\x01'.repeat(254)).join('/'),sha256:hash()},helper:{path:'/'+Array(4).fill('\x01'.repeat(254)).join('/'),sha256:hash()},allowance:65536 as const,claims:[] as {writeId:string}[],fulfilments:[] as WorkspaceRecoveryFields['recoverySlots'][number]['fulfilments']};
 const fields:WorkspaceFields & WorkspaceRecoveryFields={...emptyWorkspaceFields(),workspaces:[{id:workspaceId,root,registeredAt:n}],threads:[{id:id('wt'),workspaceId,revision:2,turns:[{id:turnId,requestText:'old',requestSha:workspaceHash('old'),idempotencyId:'old',sessionId:id('as'),state:'unknown'},{id:freshId,requestText:'fresh',requestSha:workspaceHash('fresh'),idempotencyId:'fresh',sessionId:id('as'),state:'completed'}]}],reservations:[{workspaceId,turnId,writeIds:[],state:'active'},{workspaceId,turnId:freshId,writeIds:[],state:'released'}],recoverySlots:[slot,{...slot,turnId:freshId,claims:[],fulfilments:[]}],resolutions:[]};
 for(let i=0;i<24;i++){
  const before=hash(),after=hash(),writeId=id('ww'),relative=Array(255).fill('d').join('/')+'/f'+i,parent=root.path+'/'+relative.slice(0,relative.lastIndexOf('/'));
  fields.artifacts.push(...[before,after].map(sha256=>({sha256,kind:'new' as const,bytes:262144,relative:'coding/tasks/workspace-artifacts/'+sha256,allocation:{turnId,state:i===23?'reserved' as const:'present' as const}})));
  const w:WorkspaceWrite={id:writeId,turnId,callId:id('ac'),op:'edit',relative,root,parent,expected:{dev:n,ino:n,sha256:before,mode:511,size:262144},newSha256:after,handoff:parent+'/.zer0-'+writeId.slice(3),prepared:{type:'prepared',dev:n,ino:n,parentDev:n,parentIno:n,parentPath:parent,pid:2147483647,sec:n,usec:999999,created:Array.from({length:255},(_,j)=>Array(j+1).fill('d').join('/'))},helper:{pid:2147483647,sec:n,usec:999999,exit:null,signal:null,settled:false},state:'authorized',observed:null,dispositions:[]};
  fields.writes.push(w);fields.reservations[0].writeIds.push(w.id);slot.claims.push({writeId:w.id});
 }
 const sources=recoverySourceObjects(fields,turnId,hash()),common=[JSON.stringify(['group',producer.pgid,'empty']),JSON.stringify(['producer',0,'absent',producer.pid,producer.sec,producer.usec])],external=[JSON.stringify(['root',0,n,n])];
 for(let i=0;i<24;i++){
  common.push(JSON.stringify(['worker',i,'absent',producer.pid,producer.sec,producer.usec]));
  external.push(JSON.stringify(['target',i,'file',n,n,262144,hash()]),JSON.stringify(['handoff',i,'file',n,n,262144,hash()]),JSON.stringify(['parent',i,n,n]),JSON.stringify(['dirs',i,'d'.repeat(255)]),JSON.stringify(['publication',i,'historical_outcome']));
 }
 for(let i=0;i<2;i++){const a=fields.artifacts.at(-2+i)!;common.push(JSON.stringify(['artifact',i,'absent']),JSON.stringify(['temp',i,randomUUID(),n,n,262144,hash()]));}
 common.push(JSON.stringify(['store-temp',randomUUID(),n,n,100000,hash()]));
 const decision=(action:WorkspaceRecoveryDecision['action'],facts:string[],suffix:string):WorkspaceRecoveryDecision=>({idempotencyId:suffix.repeat(128),turnId,action,principal:'local-owner',at:n,reason:action==='keep_workspace_isolated'?'Owner kept workspace isolated':'Owner confirmed verified current files',publisher:producer,sources,facts,evidenceSha:workspaceHash(JSON.stringify(facts)),retainedBytes:624288});
 fields.resolutions.push(decision('keep_workspace_isolated',common,'\x01'),decision('continue_from_verified_current_files',[...common,...external],'\x02'));
 slot.fulfilments.push(...fields.artifacts.slice(-2).map(a=>({sha256:a.sha256,bytes:a.bytes,byTurnId:freshId,at:n,retained:common.filter(row=>JSON.parse(row)[0]==='temp'&&JSON.parse(row)[1]===fields.artifacts.slice(-2).findIndex(x=>x.sha256===a.sha256)).map(row=>{const f=JSON.parse(row);f[1]=0;return JSON.stringify(f);})})));
 const parsed=parseWorkspaceRecoveryFields({recoverySlots:fields.recoverySlots,resolutions:fields.resolutions},fields);
 const charged=[slot,...parsed.resolutions].reduce((sum,v)=>sum+Buffer.byteLength(JSON.stringify(v,null,2).split('\n').map(line=>'    '+line).join('\n'))+2,0);
 assert.ok(charged<=65536,'actual persisted bytes '+charged);assert.equal(workspaceRecoveryHeadroom({...fields,resolutions:fields.resolutions.slice(0,1)}),65536-[slot,fields.resolutions[0]].reduce((sum,v)=>sum+Buffer.byteLength(JSON.stringify(v,null,2).split('\n').map(line=>'    '+line).join('\n'))+2,0));assert.equal(workspaceRecoveryHeadroom(fields),0);
 console.log(JSON.stringify({kind:'R17_CAPACITY',calls:24,canonicalArtifacts:48,pendingBatch:2,topologyPrefixes:6120,decisions:2,fulfilments:2,prettyRecoveryBytes:charged,reserve:65536,remaining:65536-charged,retainedByteCharge:624288,publicationSpace:'second complete metadata image + existing 4096 operational headroom'}));
 const damaged=structuredClone(fields);damaged.resolutions[0].facts[0]='["group",2,"empty"]';assert.throws(()=>parseWorkspaceRecoveryFields({recoverySlots:damaged.recoverySlots,resolutions:damaged.resolutions},damaged));
});
