/** SSE #2: startup replay of a stranded registered-provisioning marker. Routine-safe: disposable roots and synthetic
 *  people (registeredPrincipals.fixture), no sockets, providers or live data. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {registeredFoundation} from './registeredPrincipals.fixture.js';
import {createIdentityRuntime} from './identity.js';
import {readContentLayout} from './contentLayout.js';
import {replayProvisionMarker,ProvisionReplayRefusal,QUARANTINE_DIR} from './provisionReplay.js';

const MARKER='.zeroos-layout-incomplete.json';
const exists=(p:string)=>fs.lstat(p).then(()=>true,()=>false);
async function tree(root:string){const out:Record<string,string>={};async function walk(d:string){for(const n of (await fs.readdir(d)).sort()){const p=path.join(d,n),s=await fs.lstat(p);if(s.isDirectory()){out[path.relative(root,p)+'/']='dir';await walk(p);}else out[path.relative(root,p)]=createHash('sha256').update(await fs.readFile(p)).digest('hex');}}await walk(root);return out;}
const fresh=(root:string)=>createIdentityRuntime({directory:path.join(root,'identity'),listenerAudience:'private-personal',lifetimes:{admin:{idleMs:1,absoluteMs:2},personal:{idleMs:1,absoluteMs:2}}});

/** endHostAdmin() while publish() is creating personal/<id>/conversations: the guard throws inside the hook (marker
 *  written, identity not yet replaced), the writer latches and the marker is stranded. */
async function stranded(t:test.TestContext){
  const f=await registeredFoundation(t),revision=(await f.store()).revision;
  const descriptor=await fs.readFile(path.join(f.root,'content-layout.json')),identity=await fs.readFile(path.join(f.root,'identity/store.json'));
  const mkdir=fs.mkdir.bind(fs);let partition='';
  const stub=mock.method(fs,'mkdir',async(...args:Parameters<typeof fs.mkdir>)=>{const p=String(args[0]);
    if(p.startsWith(f.root+'/personal/')&&p.endsWith('/conversations')){partition=path.basename(path.dirname(p));f.runtime.endHostAdmin();}
    return mkdir(...args);});
  try{await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Interrupted',expectedRevision:revision}));}finally{stub.mock.restore();}
  assert.ok(partition);assert.equal(await exists(path.join(f.root,MARKER)),true,'marker stranded');
  assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),identity,'identity not replaced');
  return {f,partition,descriptor,identity};
}

test('endHostAdmin() mid-publish: restart rolls back, quarantines the partial partition and serves again',async t=>{
  const {f,partition,descriptor}=await stranded(t);
  const partial=await tree(path.join(f.root,'personal',partition));
  const r=fresh(f.root);t.after(()=>r.close({timeoutMs:2000}));
  assert.notEqual(await r.open(),'unreadable');
  assert.equal(await exists(path.join(f.root,MARKER)),false);
  assert.deepEqual(await fs.readFile(path.join(f.root,'content-layout.json')),descriptor,'descriptor is the exact previous bytes');
  assert.equal(await exists(path.join(f.root,'personal',partition)),false);
  const [held]=await fs.readdir(path.join(f.root,QUARANTINE_DIR));assert.match(held,/^provision-/);
  assert.deepEqual(await tree(path.join(f.root,QUARANTINE_DIR,held,partition)),partial,'partial bytes preserved, never deleted');
  assert.doesNotThrow(()=>readContentLayout(f.root,2));
});

test('replay is idempotent: twice in a row, and after a crash before the marker is removed',async t=>{
  const {f,partition,descriptor}=await stranded(t);
  const unlink=fs.unlink.bind(fs);let crash=true;
  const stub=mock.method(fs,'unlink',async(p:Parameters<typeof fs.unlink>[0])=>{if(crash&&String(p).endsWith(MARKER)){crash=false;throw Object.assign(Error('synthetic crash'),{code:'EIO'});}return unlink(p);});
  try{await assert.rejects(replayProvisionMarker(f.root),/synthetic crash/);}finally{stub.mock.restore();}
  assert.equal(await exists(path.join(f.root,MARKER)),true,'marker still fences after the crash');
  assert.equal(await replayProvisionMarker(f.root),'rolled-back');
  assert.equal(await replayProvisionMarker(f.root),'none');
  assert.deepEqual(await fs.readFile(path.join(f.root,'content-layout.json')),descriptor);
  const held=await fs.readdir(path.join(f.root,QUARANTINE_DIR));assert.equal(held.length,1);
  assert.deepEqual(await fs.readdir(path.join(f.root,QUARANTINE_DIR,held[0])),[partition]);
});

test('a hash mismatch refuses with a clear reason and leaves every byte untouched',async t=>{
  const {f}=await stranded(t);
  const file=path.join(f.root,'content-layout.json'),d=JSON.parse(await fs.readFile(file,'utf8'));
  d.revision+=7;await fs.writeFile(file,JSON.stringify(d,null,2)+'\n'); // neither the previous nor the published descriptor
  const before=await tree(f.root);
  await assert.rejects(replayProvisionMarker(f.root),(e:unknown)=>e instanceof ProvisionReplayRefusal&&e.reason==='descriptor-mismatch'&&/replay refused \(descriptor-mismatch\)/.test(e.message));
  const lines:string[]=[];t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
  const r=fresh(f.root);assert.equal(await r.open(),'unreadable');
  assert.ok(lines.some(l=>l.includes('provision-replay')&&l.includes('result=refused reason=descriptor-mismatch')));
  assert.deepEqual(await tree(f.root),before,'refusal changes nothing');
});

test('a crash after the descriptor but before the identity commit restores the exact previous descriptor',async t=>{
  const {durableIdentityIO}=await import('./identity.js');let inject=false;
  const f=await registeredFoundation(t,{read:durableIdentityIO.read,write:async(dir,bytes)=>{if(inject)throw Error('synthetic crash before the identity commit');await durableIdentityIO.write(dir,bytes);}});
  const revision=(await f.store()).revision,descriptor=await fs.readFile(path.join(f.root,'content-layout.json'));inject=true;
  await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Interrupted',expectedRevision:revision}));
  assert.notDeepEqual(await fs.readFile(path.join(f.root,'content-layout.json')),descriptor,'published descriptor on disk');
  assert.equal(await replayProvisionMarker(f.root),'rolled-back');
  assert.deepEqual(await fs.readFile(path.join(f.root,'content-layout.json')),descriptor);
  assert.doesNotThrow(()=>readContentLayout(f.root,2));
  const r=fresh(f.root);t.after(()=>r.close({timeoutMs:2000}));assert.notEqual(await r.open(),'unreadable');
});

test('completion quarantines an unexpected record without deleting it; a second replay is a no-op',async t=>{
  const {durableIdentityIO}=await import('./identity.js');let inject=false;
  const f=await registeredFoundation(t,{read:durableIdentityIO.read,write:async(dir,bytes)=>{await durableIdentityIO.write(dir,bytes);if(inject)throw Error('synthetic crash after the identity commit');}});
  const revision=(await f.store()).revision;inject=true;
  await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Interrupted',expectedRevision:revision}));
  const m=JSON.parse(await fs.readFile(path.join(f.root,MARKER),'utf8'));
  const unexpected=path.join(f.root,'personal',m.partitionId,'conversations','unexpected.json');await fs.writeFile(unexpected,'preserve every byte\n');
  assert.equal(await replayProvisionMarker(f.root),'completed');assert.equal(await replayProvisionMarker(f.root),'none');
  const held=path.join(f.root,QUARANTINE_DIR,'provision-'+m.operationId);const [name]=await fs.readdir(held);
  assert.equal(await fs.readFile(path.join(held,name),'utf8'),'preserve every byte\n');
  assert.equal(await exists(unexpected),false);assert.doesNotThrow(()=>readContentLayout(f.root,2));
});

test('A3: a marker naming a partition another person owns refuses rollback and leaves every byte untouched',async t=>{
  const {f}=await stranded(t);
  const store=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));
  const owner=store.accounts.find((a:{partitionId?:string})=>a.partitionId)!;assert.ok(owner,'fixture has an owned partition');
  const file=path.join(f.root,MARKER),m=JSON.parse(await fs.readFile(file,'utf8'));
  for(const forged of [{...m,partitionId:owner.partitionId},{...m,principal:owner.id}]){
    await fs.writeFile(file,JSON.stringify(forged,null,2)+'\n',{mode:0o600});
    const before=await tree(f.root);
    await assert.rejects(replayProvisionMarker(f.root),(e:unknown)=>e instanceof ProvisionReplayRefusal&&e.reason==='partition-owned');
    assert.deepEqual(await tree(f.root),before,'refusal changes nothing; the owner partition is not quarantined');
    assert.equal(await exists(path.join(f.root,'personal',owner.partitionId)),true);
  }
});

test('A3: rollback also refuses a descriptor-only owner of the marker partition',async t=>{
  const {f}=await stranded(t);
  const markerFile=path.join(f.root,MARKER),m=JSON.parse(await fs.readFile(markerFile,'utf8'));
  const descriptorFile=path.join(f.root,'content-layout.json'),d=JSON.parse(await fs.readFile(descriptorFile,'utf8'));
  // A descriptor may reference the partition even if Identity does not. Forge matching old-descriptor bytes/hash so the
  // ownership check, not a hash mismatch or an Identity owner, is what must stop rollback.
  d.partitions.push({principal:'person_'+'f'.repeat(32),partitionId:m.partitionId,relativePath:'personal/'+m.partitionId,profile:'personal-text-projects-v1'});
  const bytes=JSON.stringify(d,null,2)+'\n';await fs.writeFile(descriptorFile,bytes);
  m.previousDescriptorSha256=createHash('sha256').update(bytes).digest('hex');await fs.writeFile(markerFile,JSON.stringify(m,null,2)+'\n');
  const before=await tree(f.root);
  await assert.rejects(replayProvisionMarker(f.root),(e:unknown)=>e instanceof ProvisionReplayRefusal&&e.reason==='partition-owned');
  assert.deepEqual(await tree(f.root),before,'descriptor-only owner is not quarantined; refusal has no effects');
});
