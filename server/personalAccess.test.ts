// RB3 phone phase 1 (installed production build, route A). Guards:
//  - a production install without a stored privateConnection profile opens NO phone access (and never the legacy :8443 tuple);
//  - only the portless loopback stored profile (https://zeroos.home.arpa, rpId zeroos.home.arpa) is accepted;
//  - replies on the installed build follow the frozen profile flag only (phase 2 gate: personalAccessReplies.test.ts);
//  - the preview loader and schema-2 (no Personal selection) are unchanged.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {execFileSync} from 'node:child_process';
import {loadPersonalPreview,loadPersonalAccess,loadPersonalSelection,initializeSelectedIdentity,inventoryDigest} from './personalPreview.js';
import {RequiredRootBinding} from './identitySelection.js';
import {previewFixture} from './personalPreview.fixture.js';
import {accessFixture,publishedAccess,PORTLESS,INVENTORY} from './personalAccess.fixture.js';
import {privateCaddyfile} from './privateTransport.js';
import {composePrivateAccess} from './privateAccess.js';
import {createIdentityRuntime} from './identity.js';
import {PERSONAL_REPLY_LIMITS} from '../shared/contracts/personalReply.js';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';

test('guard: production without a stored privateConnection profile opens no phone access',async t=>{
 const f=await accessFixture(t);
 assert.equal(loadPersonalAccess(f.binding,f.release),null,'no profile => closed, never the legacy :8443 authority');
 assert.equal(loadPersonalSelection(f.binding,f.release),null);
 assert.equal(loadPersonalPreview(f.binding,f.release),null,'the preview loader never selects a production access package');
 const closed=composePrivateAccess({} as never,f.binding,undefined);assert.equal(closed.selected,false);await assert.rejects(closed.start(),/not been qualified/);
 // Schema-2 / plain production (no Personal selection at all) is unchanged: nothing selected.
 const plain=new RequiredRootBinding({...f.binding.selection,personalAccess:undefined});
 assert.equal(loadPersonalSelection(plain,f.release),null);assert.equal(loadPersonalAccess(null,f.release),null);
});

test('portless route-A profile gives the stored-profile authority https://zeroos.home.arpa with rpId zeroos.home.arpa',async t=>{
 const p=await publishedAccess(t),a=loadPersonalAccess(p.binding,p.release)!;assert.equal(loadPersonalSelection(p.binding,p.release)!.authority.origin,a.authority.origin);
 assert.equal(a.kind,'access');assert.equal(a.personalReplies,false);
 assert.equal(a.transport.personalRelease,undefined);
 const installed=new RequiredRootBinding({...p.binding.selection,personalAccess:{...p.binding.selection.personalAccess!,nativeInventoryRequired:true}});
 assert.equal(loadPersonalAccess(installed,p.release)!.transport.personalRelease,p.release);
 assert.deepEqual({...a.authority},{mode:'stored-profile',origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',host:'zeroos.home.arpa',port:443});
 assert.equal(a.target.origin,'https://zeroos.home.arpa');assert.equal(a.transport.address,'127.0.0.1');assert.equal(a.transport.listenPort,8443);
 assert.equal(a.transport.socket,path.join(p.workspace,'private-control','listener.sock'));assert.equal(a.transport.caDirectory,path.join(p.workspace,'private-ca'));
 assert.ok(!a.transport.socket.startsWith(p.root+'/')&&!a.transport.caDirectory.startsWith(p.root+'/'),'custody stays outside content');
 const caddyfile=privateCaddyfile(a.transport);assert.match(caddyfile,/ https_port 8443\n/);assert.match(caddyfile,/\nhttps:\/\/zeroos\.home\.arpa \{\n bind 127\.0\.0\.1\n/);assert.doesNotMatch(caddyfile,/zeroos\.home\.arpa:8443/);
 assert.match(a.assets['/'],/<meta name="zeroos-personal-origin" content="https:\/\/zeroos\.home\.arpa">/);
 a.assertCurrent();a.assertProvisioned();
 // WebAuthn/identity follow the same tuple: a runtime with this authority accepts it in composition.
 const identity=createIdentityRuntime({directory:path.join(p.root,'identity'),listenerAudience:'host-local',remotePreview:true,privateAuthority:a.authority,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});
 await identity.open();t.after(()=>identity.close({timeoutMs:100}));
 const resource=composePrivateAccess(identity,p.binding,a);assert.notEqual(resource.selected,false);assert.equal(resource.running(),false,'composition never starts');
 assert.throws(()=>composePrivateAccess(identity,p.binding,a,async()=>({}) as never),/not enabled by the install profile/,'phase 2: no reply provider without the profile flag');
 assert.throws(()=>composePrivateAccess(identity,new RequiredRootBinding({...p.binding.selection,scope:'preview'}),a),/installed Personal access/);
 assert.throws(()=>composePrivateAccess(identity,p.binding,{...a,kind:undefined}),/disposable preview/,'an access selection without its kind is the preview path and refuses production');
});

test('legacy :8443 origin, non-loopback bind and missing listenPort are refused in production',async t=>{
 let checked=0;
 for(const extra of [{},{origin:LEGACY_PRIVATE_ORIGIN},{...PORTLESS,listenPort:undefined}]){
  const clean=Object.fromEntries(Object.entries({...extra}).filter(([,v])=>v!==undefined));
  let p;try{p=await publishedAccess(t,clean);}catch{continue;} // A shape the shared parser already refuses never publishes.
  assert.throws(()=>loadPersonalAccess(p.binding,p.release),/portless loopback/,JSON.stringify(clean));checked++;
 }
 assert.equal(checked,3,'every refused shape was actually published and refused by the installed loader');
});

test('replies flag on the installed build loads (phase 2); the reply proxy budget (proxySeconds) stays >= the phone client (clientMs)',async t=>{
 const f=await accessFixture(t,true);
 assert.equal(loadPersonalAccess(f.binding,f.release),null,'replies on without a stored profile is still closed');
 const p=await publishedAccess(t,PORTLESS,true),a=loadPersonalAccess(p.binding,p.release)!;assert.equal(a.personalReplies,true);
 // parallel-gen-1: the web client waits 650 s (ceiling 600 s + margins), was 300 s.
 assert.ok(PERSONAL_REPLY_LIMITS.proxySeconds>=300&&PERSONAL_REPLY_LIMITS.clientMs===650000&&PERSONAL_REPLY_LIMITS.httpMs<=PERSONAL_REPLY_LIMITS.clientMs);
 // Inspect the configuration the proxy actually receives for each supported mode.
 for(const [settings,seconds] of [
  [{...a.transport,personalReplies:true as const},PERSONAL_REPLY_LIMITS.proxySeconds],
  [{...a.transport,personalReplies:undefined,authority:{...a.transport.authority!,personalTools:true as const}},PERSONAL_REPLY_LIMITS.proxySeconds],
  [{...a.transport,personalReplies:undefined},20],
 ] as const)assert.ok(privateCaddyfile(settings).includes('write '+seconds+'s'),'expected proxy write timeout '+seconds);

});

test('selection exactness: scope, release, schema, address, both kinds',async t=>{
 const p=await publishedAccess(t),s=p.binding.selection,access=s.personalAccess!;
 const variants:Array<[Record<string,unknown>,RegExp]>=[[{scope:'preview'},/selection/],[{personalAccess:{...access,schema:2}},/selection/],[{personalAccess:{...access,address:'10.0.0.1'}},/selection/],
  [{personalAccess:{...access,personalReplies:false}},/selection/],[{personalAccess:{...access,release:p.release+'-x'}},/selection/],[{workspaceParent:p.root},/namespace/]];
 for(const [change,error] of variants)assert.throws(()=>loadPersonalAccess(new RequiredRootBinding({...s,...change} as never),p.release),error,JSON.stringify(Object.keys(change)));
 const f=await previewFixture(t);
 assert.throws(()=>loadPersonalSelection(new RequiredRootBinding({...s,personalPreview:f.binding.selection.personalPreview}),p.release),/Conflicting/);
});

test('installed package drift refuses: marker, assets, source inventory, a stray preview marker',async t=>{
 const p=await publishedAccess(t),a=loadPersonalAccess(p.binding,p.release)!;
 await fs.writeFile(path.join(p.release,'personal-preview.json'),'{}');assert.throws(a.assertCurrent,/Conflicting/);await fs.unlink(path.join(p.release,'personal-preview.json'));
 a.assertCurrent();
 await fs.writeFile(path.join(p.release,'product-source-inventory.json'),JSON.stringify({...INVENTORY,'extra.ts':'c'.repeat(64)}));assert.throws(a.assertCurrent,/inventory/);
 await fs.writeFile(path.join(p.release,'product-source-inventory.json'),JSON.stringify(INVENTORY));a.assertCurrent();
 await fs.appendFile(path.join(p.release,'personal-dist/personal.js'),'drift');assert.throws(a.assertCurrent,/asset/);
 await fs.appendFile(path.join(p.release,'personal-access.json'),' ');assert.throws(a.assertCurrent,/selection changed/);
});

test('TS inventory digest equals the Python installer digest (sorted keys, compact, ASCII escapes)',()=>{
 const values=[INVENTORY,{},{'b':'1','a':'2'},{'z\u00ff\u{1F600}':'x'}];
 const py=JSON.parse(execFileSync('python3',['-B','-c','import sys,json,hashlib\nprint(json.dumps([hashlib.sha256(json.dumps(v,sort_keys=True,separators=(",",":")).encode()).hexdigest() for v in json.loads(sys.stdin.read())]))'],{input:JSON.stringify(values)}).toString());
 assert.deepEqual(values.map(inventoryDigest),py);
});

test('fresh installed store gets the remote section; plain production stays schema 2',async t=>{
 const f=await accessFixture(t);let effects=0;
 await initializeSelectedIdentity(f.binding,()=>{effects++;},f.release);assert.equal(effects,1);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8')).schemaVersion,3);
 const g=await accessFixture(t);await initializeSelectedIdentity(new RequiredRootBinding({...g.binding.selection,personalAccess:undefined}),()=>{},g.release);
 assert.notEqual(JSON.parse(await fs.readFile(path.join(g.root,'identity/store.json'),'utf8')).schemaVersion,3,'no Personal selection => no remote section (unchanged)');
});

test('preview path unchanged: the preview loader still refuses production and keeps the legacy authority without a profile',async t=>{
 const f=await previewFixture(t),pv=loadPersonalPreview(f.binding,f.release)!;
 assert.equal('kind' in pv,false);assert.equal(pv.authority.origin,LEGACY_PRIVATE_ORIGIN);assert.equal(loadPersonalSelection(f.binding,f.release)!.authority.origin,LEGACY_PRIVATE_ORIGIN);
 assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,scope:'production'}),f.release),/selection/);
 assert.throws(()=>loadPersonalAccess(new RequiredRootBinding({...f.binding.selection,personalAccess:{...f.binding.selection.personalPreview!,address:'127.0.0.1'}} as never),f.release),/selection/);
});

test('entry and supervisor: installed access keeps automatic Start and skips the preview OFF session',async()=>{
 const entry=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8'),sup=await fs.readFile(new URL('./supervisor.ts',import.meta.url),'utf8');
 assert.match(entry,/preview && !\('kind' in preview\) \? preview\.assertCurrent : undefined/);
 assert.match(sup,/if\(!preview\|\|preview\.kind==='access'\)return;/);
 assert.match(entry,/supervisor\.startPrivateAccess\(\(\)=>\{preview\.assertCurrent\(\);preview\.assertProvisioned\(\);\},false\)/,'one start mode at Start, text and Projects until models are ready');
});
