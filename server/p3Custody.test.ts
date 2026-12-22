import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import {custodyFixture} from './p3Custody.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody,planP3Custody,p3CustodyPaths,P3CustodyUnavailable} from './p3Custody.js';
import {RequiredRootBinding} from './identitySelection.js';
const selected=async(f:Awaited<ReturnType<typeof custodyFixture>>)=>readP3Custody(f.binding,f.storeId,(await loadP3Artifacts(f.binding,f.release))!);
test('closed fixed custody distinguishes absent, partial, prepared and configured without reading the CA key',async t=>{
 const absent=await custodyFixture(t);assert.equal(await selected(absent),null);await fs.mkdir(absent.paths.root,{mode:0o700});await fs.mkdir(absent.paths.slot,{mode:0o700});await assert.rejects(selected(absent),P3CustodyUnavailable);
 for(const state of ['prepared','configured'] as const){const f=await custodyFixture(t,state),open=sync.openSync;let secretReads=0;const watch=t.mock.method(sync,'openSync',(...args:Parameters<typeof sync.openSync>)=>{if(String(args[0]).endsWith('/ca-key.pem'))secretReads++;return open(...args);});const s=await selected(f);watch.mock.restore();assert.equal(secretReads,0);assert.equal(s?.view.state,state);assert.equal(!!s?.input,state==='configured');assert.equal(JSON.stringify(s?.view).includes('ca-key'),false);assert.deepEqual(s?.input?.child.args,state==='configured'?[]:undefined);}
});
test('closed records, wrong store, unknown material, links, modes and escaping paths refuse without modification',async t=>{
 for(const kind of ['duplicate','extra','store','mode','link','unknown','bytes']){const f=await custodyFixture(t,'prepared'),file=path.join(f.paths.slot,'bundle.json'),raw=await fs.readFile(file,'utf8');
 if(kind==='duplicate')await fs.writeFile(file,raw.replace('"schema":1','"schema":1,"schema":1'));
 if(kind==='extra')await fs.writeFile(file,JSON.stringify({...JSON.parse(raw),directory:'/arbitrary'}));
 if(kind==='store')await fs.writeFile(file,raw.replace(f.storeId,'other'));
 if(kind==='mode')await fs.chmod(path.join(f.paths.slot,'leaf-key.pem'),0o644);
 if(kind==='link')await fs.link(path.join(f.paths.slot,'leaf.pem'),path.join(f.base,'linked'));
 if(kind==='unknown')await fs.writeFile(path.join(f.paths.slot,'unknown'),'preserve');
 if(kind==='bytes')await fs.writeFile(path.join(f.paths.slot,'leaf.pem'),'invalid');
 const before=await fs.readFile(file);await assert.rejects(selected(f));assert.deepEqual(await fs.readFile(file),before);
 }
 const f=await custodyFixture(t);assert.throws(()=>p3CustodyPaths(new RequiredRootBinding({...f.binding.selection,workspaceParent:'/private/tmp/'+'x'.repeat(80)}),f.storeId));
});
test('captured immutable loss invalidates once; mutable node files are not pinned and unsubscribe owns the poll',async t=>{
 const f=await custodyFixture(t,'configured'),s=(await selected(f))!,tls=s.input!.tls;let invalidations=0,active=0;const interval=globalThis.setInterval,clear=globalThis.clearInterval;
 t.mock.method(globalThis,'setInterval',((...args:Parameters<typeof setInterval>)=>{active++;return interval(...args);}) as typeof setInterval);t.mock.method(globalThis,'clearInterval',((handle:ReturnType<typeof setInterval>|undefined)=>{if(handle)active--;return clear(handle);}) as typeof clearInterval);
 assert.equal(active,0);assert(tls.valid());const detach=tls.onInvalidated(()=>invalidations++);assert.equal(active,1);
 await fs.writeFile(path.join(f.paths.node,'tailscaled.state'),'new mutable state',{mode:0o600});assert(tls.valid());
 const file=path.join(f.paths.slot,'leaf.pem'),raw=await fs.readFile(file);await fs.rename(file,file+'.retained');await fs.writeFile(file,raw,{mode:0o600});assert.equal(tls.valid(),false);assert.equal(invalidations,1);assert.equal(tls.valid(),false);detach();detach();assert.equal(active,0);assert.equal(invalidations,1);
});
test('plan binds one absent or prepared state and derived node paths without effect',async t=>{
 const f=await custodyFixture(t),a=(await loadP3Artifacts(f.binding,f.release))!,p=planP3Custody(f.binding,f.storeId,a,'prepare');assert.match(p.proposal.serverId,/^srv[a-z2-7]{16}$/);assert.equal(p.proposal.origin,'https://zeroos.home.arpa');await assert.rejects(fs.stat(f.paths.root));
 const prepared=await custodyFixture(t,'prepared'),b=(await loadP3Artifacts(prepared.binding,prepared.release))!;assert.throws(()=>planP3Custody(prepared.binding,prepared.storeId,b,'prepare'));assert.throws(()=>planP3Custody(prepared.binding,prepared.storeId,b,'configure',{...prepared.node,directory:'/arbitrary'}));const q=planP3Custody(prepared.binding,prepared.storeId,b,'configure',prepared.node);assert.deepEqual(q.proposal.node,prepared.node);q.check();
});

test('first subscription after immutable loss delivers exactly one terminal notification',async t=>{
 const f=await custodyFixture(t,'configured'),s=(await selected(f))!,tls=s.input!.tls;await fs.unlink(path.join(f.paths.slot,'leaf.pem'));let calls=0;const detach=tls.onInvalidated(()=>calls++);assert.equal(calls,1);assert.equal(tls.valid(),false);detach();assert.equal(calls,1);
});
