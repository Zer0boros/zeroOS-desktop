/** Connection07 W66: the Personal page served at '/' names the one process-selected authority origin in
 * <meta name="zeroos-personal-origin">. The value comes from the immutable profile/legacy selection in
 * loadPersonalPreview, never from Host or forwarded headers. Disk bytes and the asset-integrity binding stay unchanged. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY,PERSONAL_ORIGIN_META,withPersonalAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {RequiredRootBinding} from './identitySelection.js';
import {loadPersonalPreview} from './personalPreview.js';
import {previewFixture} from './personalPreview.fixture.js';
import {initializeIdentityStore} from './identity.js';
import {createPrivateHandler} from './privateListener.js';
import {PRIVATE_HOST,privateRequestGuard} from './privateRequestGuard.js';

const metaValues=(html:string)=>[...html.matchAll(/<meta\s+name="zeroos-personal-origin"\s+content="([^"]*)">/g)].map(m=>m[1]);
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');

test('W66: legacy preview serves exactly one authority meta naming the legacy origin; disk bytes and asset hashes unchanged',async t=>{
 const f=await previewFixture(t),disk=await fs.readFile(path.join(f.release,'personal-dist/index.html'),'utf8');
 const preview=loadPersonalPreview(f.binding,f.release)!;
 assert.equal(PERSONAL_ORIGIN_META,'zeroos-personal-origin');
 assert.deepEqual(metaValues(preview.assets['/']),[LEGACY_PRIVATE_AUTHORITY.origin]);
 assert.equal(preview.assets['/'],withPersonalAuthority(disk,LEGACY_PRIVATE_AUTHORITY.origin),'only the meta is added');
 assert.equal(metaValues(disk).length,0,'on-disk asset is not rewritten');
 assert.equal(sha(await fs.readFile(path.join(f.release,'personal-dist/index.html'))),f.binding.selection.personalPreview!.assets['index.html'],'asset-integrity hash is over the unmodified disk bytes');
 assert.doesNotThrow(()=>preview.assertCurrent(),'integrity check still passes after serving');
 assert.equal(Object.isFrozen(preview.assets),true);
});

test('W66: stored profile serves its own authority origin, not the legacy one',async t=>{
 const f=await previewFixture(t),store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 const stored:PrivateConnectionProfile={version:1,origin:'https://alpha.example.test:8443',rpId:'alpha.example.test',bindAddress:'100.64.12.3',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:store.storeId};
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),raw=JSON.stringify({dataRoot:f.root,layoutVersion:1,privateConnection:stored});await fs.writeFile(file,raw);
 const c=await fs.stat(file),r=await fs.stat(f.root),binding=new RequiredRootBinding({...f.binding.selection,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:sha(raw)});
 const preview=loadPersonalPreview(binding,f.release)!;
 assert.deepEqual(metaValues(preview.assets['/']),['https://alpha.example.test:8443']);
 assert.equal(preview.assets['/'].includes(LEGACY_PRIVATE_AUTHORITY.origin),false,'no hard-coded legacy fallback for a configured profile');
});

test('W66: the served meta ignores Host and forwarded headers (serve test over loopback)',async t=>{
 const f=await previewFixture(t),preview=loadPersonalPreview(f.binding,f.release)!;
 const server=http.createServer(createPrivateHandler({privateAuthority:LEGACY_PRIVATE_AUTHORITY} as unknown as import('./identity.js').IdentityRuntime,f.binding,preview.assets));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));
 const port=(server.address() as {port:number}).port;
 const get=(headers:Record<string,string>)=>new Promise<{status:number;body:string}>((resolve,reject)=>{const q=http.request({host:'127.0.0.1',port,path:'/',method:'GET',headers,agent:false},res=>{let b='';res.setEncoding('utf8');res.on('data',d=>b+=d);res.on('end',()=>resolve({status:res.statusCode!,body:b}));});q.on('error',reject);q.end();});
 const plain=await get({host:PRIVATE_HOST});
 assert.equal(plain.status,200);assert.deepEqual(metaValues(plain.body),[LEGACY_PRIVATE_AUTHORITY.origin]);
 const forged=await get({host:PRIVATE_HOST,'x-forwarded-host':'evil.example:8443','x-forwarded-proto':'https','forwarded':'host=evil.example:8443;proto=https','x-original-host':'evil.example'});
 assert.equal(forged.status,200);assert.deepEqual(metaValues(forged.body),[LEGACY_PRIVATE_AUTHORITY.origin],'forwarded headers never select the meta');
 assert.equal(forged.body.includes('evil.example'),false);
 const foreign=await get({host:'evil.example:8443'});
 assert.equal(foreign.body.includes('evil.example'),false,'a foreign Host never reaches the meta');
 // W66-M4a (meta derived from Host) is equivalent only because the guard refuses a foreign Host before static serve; pin that refusal.
 assert.notEqual(foreign.status,200,'a foreign Host is refused before the page is served');
});

// W66-M4a (meta derived from Host) stays equivalent only while the guard's exact-Host check holds. Pin the near-miss Host
// variants a loosened check would accept: each is refused by the request guard before the page is served.
const hostVariants=(h:string)=>({uppercase:h.toUpperCase(),'trailing dot':h.replace(/:([0-9]+)$/,'.:$1'),'port missing':h.replace(/:[0-9]+$/,'')});
test('W66-M4a precondition: uppercase, trailing-dot and port-missing Host are refused by the guard before the page is served',async t=>{
 const f=await previewFixture(t),preview=loadPersonalPreview(f.binding,f.release)!;
 assert.equal(PRIVATE_HOST,'zeroos.home.arpa:8443');
 const variants=hostVariants(PRIVATE_HOST);assert.deepEqual(Object.values(variants),['ZEROOS.HOME.ARPA:8443','zeroos.home.arpa.:8443','zeroos.home.arpa']);
 for(const [name,host] of Object.entries(variants))assert.throws(()=>privateRequestGuard({method:'GET',url:'/',rawHeaders:['Host',host]},false,LEGACY_PRIVATE_AUTHORITY),/Personal request unavailable/,name);
 const server=http.createServer(createPrivateHandler({privateAuthority:LEGACY_PRIVATE_AUTHORITY} as unknown as import('./identity.js').IdentityRuntime,f.binding,preview.assets));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));
 const port=(server.address() as {port:number}).port;
 const get=(host:string)=>new Promise<{status:number;body:string}>((resolve,reject)=>{const q=http.request({host:'127.0.0.1',port,path:'/',method:'GET',headers:{host},agent:false},res=>{let b='';res.setEncoding('utf8');res.on('data',d=>b+=d);res.on('end',()=>resolve({status:res.statusCode!,body:b}));});q.on('error',reject);q.end();});
 assert.equal((await get(PRIVATE_HOST)).status,200,'control: the exact Host is served');
 for(const [name,host] of Object.entries(variants)){const r=await get(host);assert.equal(r.status,403,name);assert.deepEqual(metaValues(r.body),[],name);assert.equal(r.body.includes('</head>'),false,name+': page not served');}
});

test('W66: withPersonalAuthority refuses non-canonical origins, an existing meta and an ambiguous head',()=>{
 const html='<!doctype html><html><head><title>x</title></head><body></body></html>';
 assert.equal(withPersonalAuthority(html,'https://zeroos.home.arpa:8443'),'<!doctype html><html><head><title>x</title><meta name="zeroos-personal-origin" content="https://zeroos.home.arpa:8443"></head><body></body></html>');
 for(const bad of ['','http://zeroos.home.arpa:8443','https://zeroos.home.arpa:8443/','https://zeroos.home.arpa:8443"><script>','HTTPS://zeroos.home.arpa:8443','https://127.0.0.1:8443'])assert.throws(()=>withPersonalAuthority(html,bad),/Personal authority unavailable/,bad);
 assert.throws(()=>withPersonalAuthority(withPersonalAuthority(html,'https://zeroos.home.arpa:8443'),'https://zeroos.home.arpa:8443'),/already/);
 assert.throws(()=>withPersonalAuthority('<html><body></body></html>','https://zeroos.home.arpa:8443'),/head/);
 assert.throws(()=>withPersonalAuthority('<head></head><head></head>','https://zeroos.home.arpa:8443'),/head/);
});

test('W66: the shipped personal/index.html has exactly one </head> and no authority meta of its own',async()=>{
 const html=await fs.readFile('personal/index.html','utf8');
 assert.equal(html.split('</head>').length,2);assert.equal(html.includes(PERSONAL_ORIGIN_META),false);
 assert.deepEqual(metaValues(withPersonalAuthority(html,'https://zeroos.home.arpa:8443')),['https://zeroos.home.arpa:8443']);
});
