import {readPublicGuardFiles} from './repository-privacy.mjs';
// RB3 private connection setup step (scripts/private-connection-setup.mjs).
// Real product code throughout: selection binding (RequiredRootBinding), parsers,
// qualifyExternalPem with a disposable openssl PKI, publishPrivateConnection,
// loadPersonalPreview / loadPersonalAccess, initializeRemoteSection, privateCaddyfile,
// the association handler and the Python twin.
// Only selectRequiredIdentity and the release-side offline guard (scripts/privateConnectionGuard.mjs, which runs the
// release Python; tested on its own in scripts/private-connection-offline.test.py) are replaced: the selection is derived from
// the disposable preview namespace or the synthetic installed production workspace (temp home/<workspace>, e.g.
// zeroos-qualification) instead of the installed release markers.
// Team IDs are the repository's synthetic placeholders only.
import test,{mock,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSyncAll,{readFileSync,statSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
const mkdirSyncP=d=>mkdirSync(d,{recursive:true,mode:0o700});
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import net from 'node:net';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import * as selectionModule from '../server/identitySelection.ts';
import {initializeIdentityStore,parseIdentityStore} from '../server/identity.ts';
import {inventoryDigest,loadPersonalAccess,loadPersonalPreview as loadPreviewDirect} from '../server/personalPreview.ts';
import {create as createDataRoot} from '../server/dataRoot.ts';
import {privateConnectionCertificatePaths} from '../server/config.ts';
import {parseSelectedConfiguration,parsePrivateConnection} from '../shared/contracts/privateConnection.ts';
import {aasaBody,AASA_PATH} from '../shared/contracts/associatedDomains.ts';
import {privateCaddyfile} from '../server/privateTransport.ts';
import {withAssociation} from '../server/privateAssociation.ts';
import {makePki,installPem} from './browser-qualification/https-lab.ts';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const packaged=await readPublicGuardFiles(repo);
const guideOnly=packaged?{skip:'Private connection guide requires the engineering checkout.'}:{};
if(packaged)assert.ok(!packaged.some(([name])=>/^docs\/PRIVATE-CONNECTION-SETUP/i.test(name)));
const script=pathToFileURL(path.join(repo,'scripts/private-connection-setup.mjs')).href;
const TEAM='DUMMYTEAM0',OTHER='DUMMYTEAM1',APP=TEAM+'.local.zeroos.phone';
// Portless profile (SE, option A): Caddy on 127.0.0.1:8443, 443 forwarded on the Mac. MARKER is the preview's LAN address, which the profile no longer uses.
const ORIGIN='https://zeroos.home.arpa',RP='zeroos.home.arpa',BIND='127.0.0.1',LISTEN=8443,MARKER='192.168.1.20';
const sha=b=>createHash('sha256').update(b).digest('hex');
const top=await fs.mkdtemp(path.join(os.tmpdir(),'private-connection-setup-'));
after(()=>fs.rm(top,{recursive:true,force:true}));
const pki=await makePki(path.join(top,'pki'),{a:RP,b:'other.home.arpa'});

// Disposable release: the personal-preview.json marker and its assets, as loadPersonalPreview binds them.
const release=path.join(top,'release');
await fs.mkdir(path.join(release,'personal-dist'),{recursive:true});
const assets={'index.html':'<!doctype html><html><head><title>t</title></head><body></body></html>\n','personal.js':'void 0;\n','personal.css':'body{}\n'};
for(const [n,b] of Object.entries(assets))await fs.writeFile(path.join(release,'personal-dist',n),b);
const marker={schema:1,address:MARKER,productCommit:'a'.repeat(40),productTree:'b'.repeat(40),productInventorySha256:'c'.repeat(64),assets:Object.fromEntries(Object.entries(assets).map(([n,b])=>[n,sha(b)]))};
const markerBytes=JSON.stringify(marker);await fs.writeFile(path.join(release,'personal-preview.json'),markerBytes);

// Disposable installed production release: personal-access.json, its assets and the source inventory, as loadPersonalAccess binds them.
const prodRelease=path.join(top,'release-prod');
await fs.mkdir(path.join(prodRelease,'personal-dist'),{recursive:true});
for(const [n,b] of Object.entries(assets))await fs.writeFile(path.join(prodRelease,'personal-dist',n),b);
const INVENTORY={'server/index.ts':'d'.repeat(64)};
await fs.writeFile(path.join(prodRelease,'product-source-inventory.json'),JSON.stringify(INVENTORY));
const accessMarker={schema:1,address:BIND,productCommit:'a'.repeat(40),productTree:'b'.repeat(40),productInventorySha256:inventoryDigest(INVENTORY),assets:marker.assets};
const accessBytes=JSON.stringify(accessMarker);await fs.writeFile(path.join(prodRelease,'personal-access.json'),accessBytes);
const PERSONAL_ACCESS={...accessMarker,markerSha256:sha(accessBytes),release:prodRelease};

let state,hooks={};
function withoutFields(record,...keys){
 const copy={...record};for(const key of keys)delete copy[key];return copy;
}
function currentSelection(){
 const {base,root,home,configurationDirectory}=state,file=path.join(configurationDirectory,'config.json');
 const c=statSync(file),r=statSync(root);
 const kind=state.kind==='production'?{scope:'production',workspace:state.workspace,personalAccess:PERSONAL_ACCESS}:{scope:'preview',personalPreview:{...marker,markerSha256:sha(markerBytes),release}};
 return new selectionModule.RequiredRootBinding({mode:'production-required',root,home,configurationDirectory,workspaceParent:base,rootIdentity:[r.dev,r.ino],configSha256:sha(readFileSync(file)),configIdentity:[c.dev,c.ino],...kind});
}
let selects=0;
mock.module(pathToFileURL(path.join(repo,'server/identitySelection.ts')).href,{namedExports:{...selectionModule,selectRequiredIdentity:()=>{selects++;return hooks.select?hooks.select(selects):currentSelection();}}});
// The offline guard (clean OFF + locks held, release side): records its calls; hooks.guard replaces the answer.
const guardModule=await import('./privateConnectionGuard.mjs');let guards=[];
mock.module(pathToFileURL(path.join(repo,'scripts/privateConnectionGuard.mjs')).href,{namedExports:{...guardModule,holdOfflineGuard:async(rel,options)=>{
 const call={release:rel,dryRun:options?.dryRun===true,selectsBefore:selects,released:false};guards.push(call);
 if(hooks.guard)return hooks.guard(call);
 return {ok:true,workspace:state.workspace,release:async()=>{call.released=true;}};}}});

async function newPreview(){
 const home=await fs.mkdtemp(path.join(top,'home-'));
 const base=path.join(home,'zeroos-p2-preview-20261031rb3'),configurationDirectory=path.join(base,'.zeroos'),root=path.join(base,'ZeroOS');
 await fs.mkdir(configurationDirectory,{recursive:true,mode:0o700});await fs.mkdir(path.join(root,'personal'),{recursive:true,mode:0o700});
 await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:'2026-10-31T00:00:00.000Z'}));
 await fs.writeFile(path.join(root,'.zeroos-root'),'');
 await initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});
 const storeId=JSON.parse(await fs.readFile(path.join(root,'identity/store.json'),'utf8')).storeId;
 await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId,revision:1,partitions:[]}));
 await fs.writeFile(path.join(configurationDirectory,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}),{mode:0o600});
 state={kind:'preview',home,base,root,configurationDirectory,storeId,config:path.join(configurationDirectory,'config.json')};
 hooks={};selects=0;return state;
}
// Installed production after the U28 fresh setup: home/zeroos-qualification/{.zeroos/config.json, data}, an Identity store WITHOUT the
// remote section (as qualification-setup.mjs makes it), then Personal provisioning (layout 2; layout:1 = not provisioned yet).
// remote:true = a store from the installed first use.
async function newProduction({remote=false,layout=2,workspace='zeroos-qualification'}={}){
 const home=await fs.mkdtemp(path.join(top,'home-'));
 const base=path.join(home,workspace),configurationDirectory=path.join(base,'.zeroos'),root=path.join(base,'data');
 await fs.mkdir(configurationDirectory,{recursive:true,mode:0o700});await fs.mkdir(root,{recursive:true,mode:0o700});
 const created=await createDataRoot(root);assert.equal(created.ok,true,JSON.stringify(created));
 await initializeIdentityStore(path.join(root,'identity'),remote?{remotePreview:true}:{});
 const storeId=JSON.parse(await fs.readFile(path.join(root,'identity/store.json'),'utf8')).storeId;
 if(layout===2){ // after Personal provisioning: layout-2 root, empty personal parent, content layout bound to the store
  await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:'2026-10-31T00:00:00.000Z'}));
  await fs.mkdir(path.join(root,'personal'),{recursive:true,mode:0o700});
  await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId,revision:1,partitions:[]}));
 }
 await fs.writeFile(path.join(configurationDirectory,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:layout}),{mode:0o600});
 state={kind:'production',workspace,home,base,root,configurationDirectory,storeId,config:path.join(configurationDirectory,'config.json'),store:path.join(root,'identity/store.json')};
 hooks={};selects=0;guards=[];return state;
}
const pemPaths=()=>privateConnectionCertificatePaths(currentSelection(),{version:1,origin:ORIGIN,rpId:RP,bindAddress:BIND,listenPort:LISTEN,serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:state.storeId});
const placePem=(leaf='leaf-a')=>installPem(pki,leaf,pemPaths());
async function teamFile(content=TEAM+'\n',mode=0o600){const f=path.join(state.home,'team-id');await fs.writeFile(f,content,{mode});await fs.chmod(f,mode);return f;}

// Snapshot of every path, type, mode and byte under the namespace: refusals must leave it identical.
async function tree(dir=state.home){
 const out=[];
 for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:1)){
  const p=path.join(dir,e.name),s=await fs.lstat(p);
  out.push(path.relative(state.home,p)+' '+(s.mode&0o7777).toString(8)+' '+(s.isFile()?sha(await fs.readFile(p)):s.isDirectory()?'dir':s.isSymbolicLink()?'link':'other'));
  if(e.isDirectory())out.push(...await tree(p));
 }
 return out;
}
let run=0;
// Nothing of zeroOS answers in tests: the API probe gets a port that was just free (tests that need "running" listen on their own).
const freePort=async()=>{const s=net.createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));const {port}=s.address();await new Promise(ok=>s.close(ok));return port;};
const FREE_PORT=await freePort();process.env.ZEROOS_API_PORT=String(FREE_PORT);
// The default (caddy-internal) has its own end-to-end test; the other tests also exercise the external-pem certificate check.
const TODAY=['--certificate-provider','external-pem'];
async function setup(given,{stdin,raw}={}){
 const args=raw||given.includes('--certificate-provider')?given:[...given,...TODAY];
 const lines=[];const log=mock.method(console,'log',(...a)=>lines.push(a.join(' ')));const err=mock.method(console,'error',(...a)=>lines.push(a.join(' ')));
 const saved=process.argv,savedStdin=Object.getOwnPropertyDescriptor(process,'stdin');process.argv=[saved[0],path.join(top,'test-runner'),...args];const savedHome=process.env.HOME;process.env.HOME=state.home;
 if(stdin)Object.defineProperty(process,'stdin',{value:stdin,configurable:true,writable:true});
 try{await import(script+'?run='+(++run));return {ok:true,out:lines.join('\n')};}
 catch(error){lines.push(String(error.message));return {ok:false,out:lines.join('\n'),error};}
 finally{process.argv=saved;process.env.HOME=savedHome;if(stdin)Object.defineProperty(process,'stdin',savedStdin);process.exitCode=undefined;log.mock.restore();err.mock.restore();}
}
function masked(out){
 for(const s of [TEAM,OTHER,'DUMMYTEAM'])assert.ok(!out.includes(s),'Team ID printed');
 assert.ok(!out.includes(state.home),'home path printed');
}
async function refused(args,pattern,options={}){
 const before=await tree();const r=await setup(args,options);
 assert.equal(r.ok,false,r.out);assert.match(r.out,pattern);masked(r.out);
 assert.deepEqual(await tree(),before,'refusal changed the namespace');return r;
}
const profileOf=()=>parseSelectedConfiguration(JSON.parse(readFileSync(state.config,'utf8'))).privateConnection;

// Round trip through the product: one portless site (app + AASA) on 127.0.0.1 with https_port 8443; no second site.
async function assertServed(preview,tls){
 assert.equal(preview.transport.authority.mode,'stored-profile');assert.equal(preview.transport.authority.origin,ORIGIN);
 assert.equal(preview.transport.address,BIND);assert.equal(preview.transport.listenPort,LISTEN);
 assert.equal(preview.transport.association,true);assert.deepEqual(preview.associatedApps,{webcredentials:[APP]});
 const caddy=privateCaddyfile(preview.transport);
 assert.match(caddy,/^ https_port 8443$/m,'global https_port 8443');
 assert.ok(!/:443\b/.test(caddy)&&!/https_port 443|http_port/.test(caddy),'nothing binds 443 (portless authority, listener 8443)');
 assert.equal((caddy.match(/^https:\/\/\S+ \{$/gm)||[]).join(','),'https://zeroos.home.arpa {','exactly one portless site');
 assert.ok(!caddy.includes(':8443 {')&&!/X-ZeroOS-Site/.test(caddy),'no ported site and no site marker');
 assert.match(caddy,/^ bind 127\.0\.0\.1$/m);assert.ok(!caddy.includes(MARKER)&&!caddy.includes('0.0.0.0'),'loopback only');
 if(tls==='internal'){assert.equal(caddy.split('tls internal').length-1,1);assert.ok(!/tls \S+\.pem/.test(caddy));}
 else{assert.ok(!caddy.includes('tls internal'));assert.match(caddy,/tls \S+leaf\.pem \S+key\.pem/);}
 // The one site has no marker, so the handler serves the AASA there (privateAssociation.ts withAssociation 'none').
 const handler=withAssociation((req,res)=>{res.statusCode=599;res.end();},preview.transport.authority,preview.associatedApps);
 const server=http.createServer(handler);await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 try{
  const {port}=server.address();
  const get=(host,url=AASA_PATH)=>new Promise((ok,no)=>http.get({host:'127.0.0.1',port,path:url,headers:{host}},res=>{let b='';res.on('data',d=>b+=d);res.on('end',()=>ok({status:res.statusCode,body:b}));}).on('error',no));
  assert.deepEqual(await get(RP),{status:200,body:aasaBody({webcredentials:[APP]})});
  assert.equal((await get('zeroos.home.arpa:8443')).status,403,'only the exact portless RP host');
  assert.equal((await get(RP,'/')).status,599,'Personal (the app) gets every other path on the same site');
 }finally{server.close();}
}
// B-P2: the exact Caddyfile the real privateCaddyfile renders for our profile (caddy-internal, https_port 8443, portless authority,
// one site, bind 127.0.0.1, no 443 bind, no :80 redirect server). NS = the namespace folder (temp path in tests).
const PINNED_CADDYFILE=ns=>`{
 admin off
 persist_config off
 https_port 8443
 auto_https disable_redirects
 skip_install_trust
 grace_period 5s
 storage file_system {
  root ${ns}/private-ca
 }
 log default {
  output discard
 }
 servers {
  protocols h1 h2
  strict_sni_host on
  max_header_size 8KB
  timeouts {
   read_header 10s
   read_body 15s
   write 20s
   idle 5s
  }
 }
}
https://zeroos.home.arpa {
 bind 127.0.0.1
 tls internal
 request_body {
  max_size 1048576
 }
 reverse_proxy unix/${ns}/private-control/listener.sock {
  request_buffers 1048577
  header_up -X-Forwarded-For
  header_up -X-Forwarded-Host
  header_up -X-Forwarded-Proto
  header_up X-ZeroOS-Client-Addr {remote_host}
 }
}
`;
const pythonReads=()=>{const py=spawnSync('python3',['-c','import sys,json,pathlib;sys.path.insert(0,sys.argv[1]);import private_connection as p;v=json.load(open(sys.argv[2]));p.configuration(v);p.binding(v,pathlib.Path(v["dataRoot"]));print("ok")',path.join(repo,'scripts'),state.config],{encoding:'utf8'});assert.equal(py.stdout.trim(),'ok',py.stderr);};

test('dry run passes every check, prints the masked plan and changes nothing',async()=>{
 await newPreview();await placePem();const f=await teamFile();const before=await tree();
 const r=await setup(['--team-id-file',f,'--dry-run']);
 assert.equal(r.ok,true,r.out);masked(r.out);
 assert.match(r.out,/DRY RUN/);assert.match(r.out,/associated apps: 1 \(<TEAM_ID>\.local\.zeroos\.phone\)/);
 assert.match(r.out,/origin https:\/\/zeroos\.home\.arpa, RP zeroos\.home\.arpa, listen 127\.0\.0\.1:8443, certificate external-pem/);
 assert.match(r.out,/Dry run complete: nothing was changed\./);
 assert.deepEqual(await tree(),before);
});

test('real run saves the exact profile through the product writer and the server selects it',async()=>{
 await newPreview();await placePem();const f=await teamFile();
 const inode=statSync(state.config).ino;
 const r=await setup(['--team-id-file',f]);
 assert.equal(r.ok,true,r.out);masked(r.out);assert.match(r.out,/Next: start zeroOS, then enroll\./);
 const saved=JSON.parse(readFileSync(state.config,'utf8'));
 // The product writer's bytes and atomic replace (new inode), not an in-place write.
 assert.equal(readFileSync(state.config,'utf8'),JSON.stringify(saved,null,2)+'\n');assert.notEqual(statSync(state.config).ino,inode);
 assert.deepEqual(saved,{dataRoot:state.root,layoutVersion:2,privateConnection:{version:1,origin:ORIGIN,rpId:RP,bindAddress:BIND,serviceMode:'personal-text-projects',
  certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:state.storeId,associatedApps:{webcredentials:[APP]},listenPort:LISTEN}});
 assert.equal(statSync(state.config).mode&0o777,0o600);assert.equal(statSync(state.config).nlink,1);
 assert.deepEqual(parsePrivateConnection(saved.privateConnection,true),saved.privateConnection);
 const {loadPersonalPreview}=await import('../server/personalPreview.ts');
 await assertServed(loadPersonalPreview(currentSelection(),release),'pem');
 pythonReads();
});

test('stdin path works and is masked; a custom bundle ID is used',async()=>{
 await newPreview();await placePem();
 const r=await setup(['--team-id-file','-','--bundle-id','local.zeroos.other'],{stdin:Readable.from([Buffer.from(TEAM)])});
 assert.equal(r.ok,true,r.out);masked(r.out);assert.match(r.out,/\(<TEAM_ID>\.local\.zeroos\.other\)/);
 assert.deepEqual(profileOf().associatedApps,{webcredentials:[TEAM+'.local.zeroos.other']});
});

test('--team-id still works and is masked (discouraged: visible in the process list)',async()=>{
 await newPreview();await placePem();
 const r=await setup(['--team-id',OTHER]);
 assert.equal(r.ok,true,r.out);masked(r.out);
 assert.deepEqual(profileOf().associatedApps,{webcredentials:[OTHER+'.local.zeroos.phone']});
});

test('the CLI reads a piped Team ID and masks it in its refusal (real process, real stdin)',async()=>{
 // Run from the repository: it has no preview markers, so the real selection refuses after reading stdin.
 const tsx=path.join(repo,'node_modules/tsx/dist/loader.mjs');
 const p=spawnSync(process.execPath,['--import',pathToFileURL(tsx).href,path.join(repo,'scripts/private-connection-setup.mjs'),'--team-id-file','-'],{input:TEAM+'\n',encoding:'utf8',env:{...process.env,ZEROOS_DATA_DIR:''}});
 const out=p.stdout+p.stderr;
 assert.equal(p.status,1,out);assert.match(out,/Setup refused: /);assert.ok(!out.includes(TEAM),'Team ID printed');
});

const PROFILE_LINE='Profile: origin https://zeroos.home.arpa, RP zeroos.home.arpa, listen 127.0.0.1:8443, certificate caddy-internal, associated apps: 1 (<TEAM_ID>.local.zeroos.phone).';
// zeroOS Start forwards 443 (launcher.py: phone_link.up, tailscale serve --bg --tcp 443 tcp://127.0.0.1:8443); same line for both kinds.
const SITE_LINE='Site after restart: https://zeroos.home.arpa (app and apple-app-site-association), served on 127.0.0.1:8443; zeroOS Start forwards port 443 to it on the Mac (tailscale serve, TCP passthrough).';
const DRY_RUN_STDOUT=['zeroOS private connection setup: DRY RUN (nothing will be changed)',PROFILE_LINE,SITE_LINE,'Would save the profile into ~/zeroos-p2-preview-20261031rb3/.zeroos/config.json.','Dry run complete: nothing was changed.',''].join('\n');
// Installed production (the runbook quotes these lines).
// zeroos-qualification is the example workspace (identity.workspace); another value is tested below.
const RELEASE_LINE='Release: installed production build with phone access; workspace ~/zeroos-qualification, data root ~/zeroos-qualification/data (from the install profile).';
const PROD_SITE_LINE=SITE_LINE;
const PROD_DRY_RUN_STDOUT=['zeroOS private connection setup: DRY RUN (nothing will be changed)',RELEASE_LINE,PROFILE_LINE,PROD_SITE_LINE,
 'Remote section: would be added (store revision 1→2)',
 'Would save the profile into ~/zeroos-qualification/.zeroos/config.json.','Dry run complete: nothing was changed.',''].join('\n');
const PROD_REAL_STDOUT=['zeroOS private connection setup',RELEASE_LINE,PROFILE_LINE,PROD_SITE_LINE,
 'Remote section: added (store revision 1→2)',
 'Saved: ~/zeroos-qualification/.zeroos/config.json (mode 0600), read back through the installed production loader.',
 'Next: start zeroOS, then enroll. Nothing else was changed.',''].join('\n');
// The real CLI in a child process. Only the release selection is stubbed (as in-process, rebuilt from disk on every call);
// stdin, stdout, stderr, argv and exit code are the real process's.
function childRun(args,env={},entry=[path.join(repo,'scripts/private-connection-setup.mjs'),'--team-id-file','-']){
 const pre=path.join(top,'select-preload.mjs');
 writeFileSync(pre,`import {mock} from 'node:test';import {statSync,readFileSync} from 'node:fs';import {createHash} from 'node:crypto';
const m=await import(${JSON.stringify(pathToFileURL(path.join(repo,'server/identitySelection.ts')).href)});const s=JSON.parse(process.env.U28NP_SELECTION);
const sha=b=>createHash('sha256').update(b).digest('hex');
mock.module(${JSON.stringify(pathToFileURL(path.join(repo,'server/identitySelection.ts')).href)},{namedExports:{...m,selectRequiredIdentity:()=>{globalThis.__u28npSelected=process.env.U28NP_NEVER_SELECTED!=='1';const c=statSync(s.config),r=statSync(s.root);return new m.RequiredRootBinding({mode:'production-required',scope:s.scope,root:s.root,home:s.home,configurationDirectory:s.configurationDirectory,workspaceParent:s.base,rootIdentity:[r.dev,r.ino],configSha256:sha(readFileSync(s.config)),configIdentity:[c.dev,c.ino],...(s.workspace&&s.scope==='production'?{workspace:s.workspace}:{}),...(s.personalPreview?{personalPreview:s.personalPreview}:{personalAccess:s.personalAccess})});}}});
const g=await import(${JSON.stringify(pathToFileURL(path.join(repo,'scripts/privateConnectionGuard.mjs')).href)});
mock.module(${JSON.stringify(pathToFileURL(path.join(repo,'scripts/privateConnectionGuard.mjs')).href)},{namedExports:{...g,holdOfflineGuard:async()=>({ok:true,workspace:s.workspace,release:async()=>{}})}});
// As in an installed release (server/qualification.ts:34, FIX-B1): the configuration directory refuses until the release was selected.
const q=await import(${JSON.stringify(pathToFileURL(path.join(repo,'server/qualification.ts')).href)});
if(process.env.U28NP_INSTALLED==='1')mock.module(${JSON.stringify(pathToFileURL(path.join(repo,'server/qualification.ts')).href)},{namedExports:{...q,qualificationConfigurationDirectory:(...a)=>{if(!globalThis.__u28npSelected)throw Error('Installed Identity release is not selected; no ~/.zeroos default is permitted');return q.qualificationConfigurationDirectory(...a);}}});
`);
 const selection=state.kind==='production'?{...state,scope:'production',personalAccess:PERSONAL_ACCESS}:{...state,scope:'preview',personalPreview:{...marker,markerSha256:sha(markerBytes),release}};
 const tsx=pathToFileURL(path.join(repo,'node_modules/tsx/dist/loader.mjs')).href;
 return spawnSync(process.execPath,['--experimental-test-module-mocks','--no-warnings','--import',tsx,'--import',pathToFileURL(pre).href,...entry,...args],
  {input:TEAM+'\n',encoding:'utf8',cwd:top,env:{...process.env,HOME:state.home,ZEROOS_API_PORT:String(FREE_PORT),U28NP_SELECTION:JSON.stringify(selection),...env}});
}
function childMasked(p){
 for(const [name,text] of [['stdout',p.stdout],['stderr',p.stderr]]){
  for(const s of [TEAM,'DUMMYTEAM'])assert.ok(!text.includes(s),name+' carries the Team ID');
  assert.ok(!text.includes(state.home),name+' carries the home path');
 }
 assert.ok(p.stdout.includes('associated apps: 1 (<TEAM_ID>.local.zeroos.phone)'),'stdout shows the mask');
}
test('child process dry run: real CLI, piped synthetic Team ID; stdout and stderr each carry no Team ID and no home path; stdout shows <TEAM_ID>',async()=>{
 await newPreview();const before=await tree();
 const p=childRun(['--dry-run']);
 assert.equal(p.status,0,p.stdout+p.stderr);childMasked(p);
 assert.equal(p.stdout,DRY_RUN_STDOUT,'exact dry-run output (the runbook quotes these lines)');assert.equal(p.stderr,'');
 assert.deepEqual(await tree(),before,'dry run changed the namespace');
});

test('production child process: dry run then real run, real CLI and stdin; stdout/stderr separately masked; exact lines',async()=>{
 await newProduction();const before=await tree();
 const dry=childRun(['--dry-run']);
 assert.equal(dry.status,0,dry.stdout+dry.stderr);childMasked(dry);
 assert.equal(dry.stdout,PROD_DRY_RUN_STDOUT,'exact production dry-run output (the runbook quotes these lines)');assert.equal(dry.stderr,'');
 assert.deepEqual(await tree(),before,'production dry run changed something under the home');
 const real=childRun([]);
 assert.equal(real.status,0,real.stdout+real.stderr);childMasked(real);
 assert.equal(real.stdout,PROD_REAL_STDOUT,'exact production real-run output');assert.equal(real.stderr,'');
 assert.equal(profileOf().associatedApps.webcredentials[0],APP);
 const again=childRun(['--dry-run']);assert.equal(again.status,1);
 for(const text of [again.stdout,again.stderr])assert.ok(!text.includes('DUMMYTEAM')&&!text.includes(state.home),'refusal masked');
 assert.equal(again.stderr,'Setup refused: ~/zeroos-qualification/.zeroos/config.json already has a private connection profile. This step never changes an existing profile; start from a fresh U28 setup. Nothing changed.\n');
});

test('Team ID file refusals: link, readable by group or others, oversize, missing, not ours, bad value',async()=>{
 await newPreview();await placePem();
 const f=await teamFile();const link=path.join(state.home,'team-link');await fs.symlink(f,link);
 await refused(['--team-id-file',link],/is a link/);
 await fs.chmod(f,0o640);await refused(['--team-id-file',f],/can be read by others; run chmod 600/);
 await fs.chmod(f,0o604);await refused(['--team-id-file',f],/can be read by others/);
 await fs.chmod(f,0o600);await fs.writeFile(f,TEAM+' '.repeat(60));await refused(['--team-id-file',f],/larger than 64 bytes/);
 const hard=path.join(state.home,'team-hard');await fs.writeFile(f,TEAM);await fs.link(f,hard);await refused(['--team-id-file',f],/single link/);await fs.rm(hard);
 await refused(['--team-id-file',path.join(state.home,'absent')],/does not exist/);
 const uid=process.getuid;process.getuid=()=>uid()+1;try{await refused(['--team-id-file',f],/not owned by you/);}finally{process.getuid=uid;}
 await fs.writeFile(f,'dummyteam0');await refused(['--team-id-file',f],/exactly 10 upper-case letters or digits/);
 await fs.writeFile(f,'DUMMYTEAM0X');const r=await refused(['--team-id-file',f],/exactly 10/);assert.ok(!r.out.includes('DUMMYTEAM0X'));
 await fs.mkdir(path.join(state.home,'team-dir'),{mode:0o700});await refused(['--team-id-file',path.join(state.home,'team-dir')],/plain file/);
});

test('Team ID source refusals: none, both, twice, terminal stdin, oversize stdin, bad bundle ID',async()=>{
 await newPreview();await placePem();const f=await teamFile();
 await refused([],/Team ID is missing/);
 await refused(['--team-id-file',f,'--team-id',TEAM],/not both/);
 await refused(['--team-id',TEAM,'--team-id',OTHER],/given twice/);
 await refused(['--team-id-file','-'],/not from the terminal/,{stdin:Object.assign(Readable.from([]),{isTTY:true})});
 await refused(['--team-id-file','-'],/longer than 64 bytes/,{stdin:Readable.from([Buffer.from('A'.repeat(65))])});
 await refused(['--team-id-file',f,'--bundle-id','phone'],/--bundle-id must look like/);
 await refused(['--team-id-file',f,'--certificate-provider','self-signed'],/external-pem or caddy-internal/);
 await refused(['--team-id-file',f,'--bind-address','0.0.0.0'],/Unknown option/);
});

test('refuses while zeroOS seems to be running',async()=>{
 await newPreview();await placePem();const f=await teamFile();
 await fs.mkdir(path.join(state.base,'private-control'),{mode:0o700});await fs.writeFile(path.join(state.base,'private-control/listener.sock'),'');
 await refused(['--team-id-file',f],/zeroOS seems to be running \(~\/zeroos-p2-preview-20261031rb3\/private-control\/listener\.sock exists\)/);
});

test('refuses when any private connection profile already exists (no "already set" success)',async()=>{
 await newPreview();await placePem();const f=await teamFile();
 assert.equal((await setup(['--team-id-file',f])).ok,true);
 await refused(['--team-id-file',f],/already has a private connection profile/);
 await refused(['--team-id-file',f,'--dry-run'],/already has a private connection profile/);
});

test('refuses an enrolled store: any invitation, passkey or recorded authority',async()=>{
 for(const edit of [s=>{s.remote.invitations=[{id:'x'}];},s=>{s.remote.credentials=[{id:'x'}];},s=>{s.enrolledAuthority={origin:ORIGIN,rpId:RP};}]){
  await newPreview();await placePem();const f=await teamFile();
  const file=path.join(state.root,'identity/store.json');const store=JSON.parse(readFileSync(file,'utf8'));edit(store);await fs.writeFile(file,JSON.stringify(store));
  await refused(['--team-id-file',f],/already has an enrolled passkey or an invitation\. This step runs only before the first enrollment/);
 }
});

test('refuses without a store, outside the preview package, and on a changed configuration',async()=>{
 await newPreview();await placePem();const f=await teamFile();
 await fs.rename(path.join(state.root,'identity'),path.join(state.root,'identity-aside'));
 await refused(['--team-id-file',f],/no Identity store yet/);
 await newPreview();await placePem();const g=await teamFile();
 hooks.select=()=>null;await refused(['--team-id-file',g],/neither the RB3 preview with Personal .* nor the installed production build/);
 hooks.select=()=>{const b=currentSelection();return new selectionModule.RequiredRootBinding({...b.selection,scope:'production'});};await refused(['--team-id-file',g],/neither the RB3 preview/);
 hooks.select=()=>{const b=currentSelection();const rest=withoutFields(b.selection,'personalPreview');return new selectionModule.RequiredRootBinding(rest);};await refused(['--team-id-file',g],/neither the RB3 preview/);
 hooks.select=()=>{throw Error('Release identity marker is invalid.');};await refused(['--team-id-file',g],/no usable selection \(Release identity marker is invalid\.\)/);
 hooks.select=()=>{const b=currentSelection();return new selectionModule.RequiredRootBinding({...b.selection,configSha256:'0'.repeat(64)});};await refused(['--team-id-file',g],/does not pass the product check/);
});

test('external PEM: missing, wrong host and unsafe key are refused with a neutral folder description, never the storeId path',async()=>{
 await newPreview();const f=await teamFile();
 const noStore=r=>{assert.ok(!r.out.includes(state.storeId),'the refusal never names the storeId');assert.doesNotMatch(r.out,/\.zeroos-private-connection\/[0-9a-f-]{8,}/,'no custody path with a store id');return r;};
 noStore(await refused(['--team-id-file',f],/The (certificate in this install's private connection folder was refused|certificate folder is not safe)/));
 await placePem('leaf-b');noStore(await refused(['--team-id-file',f],/was refused .*Put leaf\.pem \(the certificate for zeroos\.home\.arpa/));
 await fs.rm(pemPaths().directory,{recursive:true});await placePem();await fs.chmod(pemPaths().privateKey,0o644);
 noStore(await refused(['--team-id-file',f],/was refused/));
});

test('external PEM: a raw file-system error on the certificate (EACCES, path with the storeId) is reported as one neutral word',async()=>{
 await newPreview();const f=await teamFile();await placePem();
 const {certificate,directory}=pemPaths();assert.ok(directory.endsWith(state.storeId),'the synthetic custody path carries the storeId');
 const before=await tree();let r,raw;
 const originalMode=(await fs.stat(certificate)).mode&0o7777;
 await fs.chmod(certificate,0o000);
 try{
  try{await fs.readFile(certificate);}catch(error){raw=error;}
  r=await setup(['--team-id-file',f]);
 }finally{await fs.chmod(certificate,originalMode);}
 assert.ok(raw&&raw.code==='EACCES'&&raw.message.includes(state.storeId),'the raw error names the storeId path (precondition)');
 assert.equal(r.ok,false,r.out);masked(r.out);assert.deepEqual(await tree(),before,'refusal changed the namespace');
 assert.match(r.out,/The certificate in this install's private connection folder was refused \(unreadable\)/);
 for(const bad of [state.storeId,certificate,directory,'.zeroos-private-connection/'+state.storeId,'EACCES','permission denied'])assert.ok(!r.out.includes(bad),`stdout/stderr never contain ${bad}`);
});

// SE parser probe: does this tree's real parser accept the C1 caddy-internal certificate?
const probe=extra=>{try{parsePrivateConnection({version:1,origin:ORIGIN,rpId:RP,bindAddress:BIND,serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:'3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e',...extra},true);return true;}catch{return false;}};
const ACCEPTS_C1=probe({certificate:{provider:'caddy-internal'}});
test('C1 is in the base: the real parser accepts certificate {provider:caddy-internal} (SE a4d6ff3)',()=>assert.equal(ACCEPTS_C1,true));

test('default profile for real: portless, 127.0.0.1:8443, caddy-internal, no certificate files, AASA on the one site, Python reader',async()=>{
 await newPreview();const f=await teamFile();const inode=statSync(state.config).ino;
 const dry=await setup(['--team-id-file',f,'--dry-run'],{raw:true});assert.equal(dry.ok,true,dry.out);masked(dry.out);
 assert.match(dry.out,/origin https:\/\/zeroos\.home\.arpa, RP zeroos\.home\.arpa, listen 127\.0\.0\.1:8443, certificate caddy-internal, associated apps: 1 \(<TEAM_ID>\.local\.zeroos\.phone\)/);
 assert.match(dry.out,/zeroOS Start forwards port 443 to it on the Mac \(tailscale serve, TCP passthrough\)/);
 const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,true,r.out);masked(r.out);
 assert.doesNotMatch(r.out,/Certificate: /,'no PEM check for caddy-internal');
 const saved=JSON.parse(readFileSync(state.config,'utf8'));
 assert.deepEqual(saved.privateConnection,{version:1,origin:ORIGIN,rpId:RP,bindAddress:BIND,listenPort:LISTEN,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:state.storeId,associatedApps:{webcredentials:[APP]}});
 assert.equal(readFileSync(state.config,'utf8'),JSON.stringify(saved,null,2)+'\n');assert.notEqual(statSync(state.config).ino,inode);assert.equal(statSync(state.config).mode&0o777,0o600);
 await assert.rejects(fs.lstat(path.join(state.base,'.zeroos-private-connection')),/ENOENT/,'no certificate custody created');
 const {loadPersonalPreview}=await import('../server/personalPreview.ts');
 const preview=loadPersonalPreview(currentSelection(),release);
 assert.equal(preview.transport.internalTls,true);assert.equal(preview.transport.certificate,undefined);assert.equal(preview.transport.caDirectory,path.join(state.base,'private-ca'));
 await assertServed(preview,'internal');
 // B-P2 pinned text, with in-test revert proofs: each deviation from our profile changes or refuses the rendered file.
 assert.equal(privateCaddyfile(preview.transport),PINNED_CADDYFILE(state.base),'exact Caddyfile for the portless caddy-internal profile');
 const t=preview.transport,noPort=withoutFields(t,'listenPort'),pemT=withoutFields(t,'internalTls');
 assert.notEqual(privateCaddyfile(noPort),PINNED_CADDYFILE(state.base),'without listenPort the file differs (would bind 443)');
 assert.doesNotMatch(privateCaddyfile(noPort),/https_port/);
 assert.notEqual(privateCaddyfile({...pemT,certificate:{certificate:'/a/leaf.pem',privateKey:'/a/key.pem'}}),PINNED_CADDYFILE(state.base),'PEM variant differs');
 assert.throws(()=>privateCaddyfile({...t,address:'0.0.0.0'}));assert.throws(()=>privateCaddyfile({...t,address:MARKER}),/listen port|loopback/i);
 assert.throws(()=>privateCaddyfile({...t,listenPort:443}));
 pythonReads();
 await refused(['--team-id-file',f],/already has a private connection profile/,{raw:true});
});

test('zeroOS starting during the write: the writer frontier refuses and the configuration is unchanged',async()=>{
 await newPreview();await placePem();const f=await teamFile();const before=readFileSync(state.config,'utf8');
 class Racing extends selectionModule.RequiredRootBinding{checks=0;assertConfigurationFile(file,raw){super.assertConfigurationFile(file,raw);
  if(++this.checks===3){mkdirSyncP(path.join(state.base,'private-control'));writeFileSync(path.join(state.base,'private-control/listener.sock'),'');}}}
 hooks.select=()=>new Racing(currentSelection().selection);
 const r=await setup(['--team-id-file',f]);assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/The profile was not saved \(zeroOS started meanwhile\.\)\. The configuration is unchanged\./);
 assert.equal(readFileSync(state.config,'utf8'),before);
});

test('a failed read-back after saving says not to start zeroOS',async()=>{
 await newPreview();await placePem();const f=await teamFile();
 hooks.select=n=>{if(n>1)throw Error('changed');return currentSelection();};
 const r=await setup(['--team-id-file',f]);assert.equal(r.ok,false);masked(r.out);
 assert.match(r.out,/saved but the read-back failed \(changed\)\. Do not start zeroOS/);
});

// ---------------- Installed production build (schema-3 scope production + personal-access.json) ----------------
const storeOf=()=>parseIdentityStore(readFileSync(state.store,'utf8'));
test('production dry run: accepted, data root from the install profile, remote init planned, nothing changed (in-process)',async()=>{
 await newProduction();const f=await teamFile();const before=await tree();
 const r=await setup(['--team-id-file',f,'--dry-run'],{raw:true});
 assert.equal(r.ok,true,r.out);masked(r.out);
 assert.ok(r.out.includes(RELEASE_LINE));assert.ok(r.out.includes(PROFILE_LINE));
 assert.match(r.out,/Remote section: would be added \(store revision 1→2\)/);
 assert.equal(guards.length,1);assert.equal(guards[0].dryRun,true,'dry run: the guard creates no lock file');assert.equal(guards[0].selectsBefore,1,'selection before the guard');assert.equal(guards[0].released,true);
 assert.deepEqual(await tree(),before);assert.equal(storeOf().remote,undefined,'dry run left the store without the section');
});

test('production real run: one-time remote section, exact portless profile, read back through the INSTALLED loader (not the preview one)',async()=>{
 await newProduction();const f=await teamFile();
 const storeBefore=storeOf(),inode=statSync(state.config).ino;
 const r=await setup(['--team-id-file',f],{raw:true});
 assert.equal(r.ok,true,r.out);masked(r.out);
 assert.match(r.out,/Remote section: added \(store revision 1→2\)/);assert.equal(guards.length,1);assert.equal(guards[0].dryRun,false);assert.equal(guards[0].released,true,'locks released at the end');assert.match(r.out,/read back through the installed production loader\./);
 // Remote section: exactly the fresh shape, store otherwise unchanged except revision + 1 and the write version.
 const store=storeOf();
 assert.equal(store.storeId,storeBefore.storeId);assert.equal(store.revision,storeBefore.revision+1);assert.equal(store.schemaVersion,3);assert.equal(store.epoch,storeBefore.epoch);
 assert.deepEqual({...store.remote,userHandle:'x'},{version:1,revision:1,blocked:false,userHandle:'x',credentials:[],invitations:[]});
 assert.equal(Buffer.from(store.remote.userHandle,'base64url').length,32);
 const act=store.activity,act0=storeBefore.activity;
 const changed=['revision','schemaVersion','activity'];
 assert.deepEqual(withoutFields(store,'remote',...changed),withoutFields(storeBefore,...changed));
 assert.deepEqual(act.slice(0,-1),act0);assert.deepEqual({...act.at(-1),id:'',at:''},{id:'',at:'',actor:'system',kind:'remote-access-changed',target:storeBefore.accounts[0].id,result:'confirmed'});
 assert.equal(statSync(state.store).mode&0o777,0o600);
 // Profile: identical to the preview's (frozen doc "Host configuration"), storeId bound to identity/store.json.
 const saved=JSON.parse(readFileSync(state.config,'utf8'));
 assert.deepEqual(saved,{dataRoot:state.root,layoutVersion:2,privateConnection:{version:1,origin:ORIGIN,rpId:RP,bindAddress:BIND,listenPort:LISTEN,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:store.storeId,associatedApps:{webcredentials:[APP]}}});
 assert.equal(readFileSync(state.config,'utf8'),JSON.stringify(saved,null,2)+'\n');assert.notEqual(statSync(state.config).ino,inode);assert.equal(statSync(state.config).mode&0o777,0o600);
 // Read back as the installed build will: loadPersonalAccess selects it; the preview loader never does.
 const a=loadPersonalAccess(currentSelection(),prodRelease);
 assert.equal(a.kind,'access');assert.deepEqual({...a.authority},{mode:'stored-profile',origin:ORIGIN,rpId:RP,host:RP,port:443});
 assert.equal(a.transport.internalTls,true);assert.equal(a.transport.caDirectory,path.join(state.base,'private-ca'));
 assert.equal(loadPreviewDirect(currentSelection(),release),null,'the preview loader never selects a production package');
 a.assertCurrent();
 await assertServed(a,'internal');
 assert.equal(privateCaddyfile(a.transport),PINNED_CADDYFILE(state.base),'exact Caddyfile, production workspace');
 pythonReads();
 await assert.rejects(fs.lstat(path.join(state.home,'.zeroos')),/ENOENT/,'nothing created at ~/.zeroos');
});

test('production with the section already present (installed first use): store bytes unchanged, profile saved',async()=>{
 await newProduction({remote:true});const f=await teamFile();const bytes=readFileSync(state.store,'utf8');
 const dry=await setup(['--team-id-file',f,'--dry-run'],{raw:true});assert.equal(dry.ok,true,dry.out);
 assert.match(dry.out,/^Remote section: already present$/m);
 const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,true,r.out);masked(r.out);
 assert.match(r.out,/^Remote section: already present$/m);
 assert.equal(readFileSync(state.store,'utf8'),bytes);assert.ok(loadPersonalAccess(currentSelection(),prodRelease));
});

test('production root comes from the install profile: ~/.zeroos (direct or through a link), another workspace, a missing or linked workspace refuse',async()=>{
 const sel=over=>()=>new selectionModule.RequiredRootBinding({...currentSelection().selection,...over(state)});
 await newProduction();const f=await teamFile();
 // The canonical configuration folder (as the Python selector would refuse it too).
 await fs.mkdir(path.join(state.home,'.zeroos'),{mode:0o700});await fs.copyFile(state.config,path.join(state.home,'.zeroos/config.json'));
 hooks.select=sel(s=>({configurationDirectory:path.join(s.home,'.zeroos')}));
 await refused(['--team-id-file',f,'--dry-run'],/resolves the data root or its configuration to ~\/\.zeroos\. The installed build uses only its own workspace \(identity\.workspace\), never ~\/\.zeroos/,{raw:true});
 hooks.select=sel(s=>({root:path.join(s.home,'.zeroos','data')}));
 await refused(['--team-id-file',f,'--dry-run'],/resolves the data root or its configuration to ~\/\.zeroos/,{raw:true});
 hooks.select=sel(s=>({workspaceParent:s.home}));
 await refused(['--team-id-file',f,'--dry-run'],/does not bind its workspace ~\/zeroos-qualification \(identity\.workspace/,{raw:true});
 hooks.select=sel(s=>({workspaceParent:path.join(s.home,'zeroos-other')}));
 await refused(['--team-id-file',f,'--dry-run'],/does not bind its workspace/,{raw:true});
 // The workspace value comes only from the selection result: missing, invalid or a preview namespace refuses (no default).
 for(const workspace of [undefined,'','../x','.zeroos','zeroos-p2-preview-20261031rb3','zeroos-other']){
  hooks.select=sel(()=>({workspace}));await refused(['--team-id-file',f,'--dry-run'],/does not bind its workspace/,{raw:true});
 }
 hooks.select=()=>{throw Error('Bound production workspace is missing; no default is permitted');};
 await refused(['--team-id-file',f,'--dry-run'],/no usable selection \(Bound production workspace is missing; no default is permitted\)/,{raw:true});
 // The workspace is a link: into ~/.zeroos (resolved), or anywhere else.
 await newProduction();const g=await teamFile();
 await fs.rm(path.join(state.home,'.zeroos'),{recursive:true,force:true});await fs.mkdir(path.join(state.home,'.zeroos'),{mode:0o700});
 await fs.rename(state.base,path.join(state.home,'.zeroos','ws'));await fs.symlink(path.join(state.home,'.zeroos','ws'),state.base);
 await refused(['--team-id-file',g,'--dry-run'],/resolves the data root or its configuration to ~\/\.zeroos/,{raw:true});
 await newProduction();const h=await teamFile();
 await fs.rename(state.base,path.join(state.home,'elsewhere'));await fs.symlink(path.join(state.home,'elsewhere'),state.base);
 await refused(['--team-id-file',h,'--dry-run'],/The workspace ~\/zeroos-qualification is missing or is a link\. Run the U28 fresh setup first/,{raw:true});
});

test('production refusals: enrolled store (with and without the section), no store, both kinds, scope mismatch',async()=>{
 for(const [remote,edit] of [[true,s=>{s.remote.invitations=[{id:'x'}];}],[true,s=>{s.remote.credentials=[{id:'x'}];}],[true,s=>{s.enrolledAuthority={origin:ORIGIN,rpId:RP};}],[false,s=>{s.enrolledAuthority={origin:ORIGIN,rpId:RP};}]]){
  await newProduction({remote});const f=await teamFile();
  const store=JSON.parse(readFileSync(state.store,'utf8'));edit(store);await fs.writeFile(state.store,JSON.stringify(store));
  await refused(['--team-id-file',f],/already has an enrolled passkey or an invitation|Identity store of the data root cannot be (checked|prepared)/,{raw:true});
 }
 await newProduction();const f=await teamFile();
 await fs.rename(path.join(state.root,'identity'),path.join(state.root,'identity-aside'));
 await refused(['--team-id-file',f],/The data root has no Identity store yet\. Run the U28 fresh setup first/,{raw:true});
 await newProduction();const g=await teamFile();
 hooks.select=()=>new selectionModule.RequiredRootBinding({...currentSelection().selection,personalPreview:{...marker,markerSha256:sha(markerBytes),release}});
 await refused(['--team-id-file',g],/neither the RB3 preview/,{raw:true});
 hooks.select=()=>new selectionModule.RequiredRootBinding({...currentSelection().selection,scope:'preview'});
 await refused(['--team-id-file',g],/neither the RB3 preview/,{raw:true});
 // A selection the installed loader refuses (marker pin differs) is refused before any change.
 hooks.select=()=>new selectionModule.RequiredRootBinding({...currentSelection().selection,personalAccess:{...PERSONAL_ACCESS,address:'10.0.0.1'}});
 await refused(['--team-id-file',g],/not the portless loopback profile the installed build requires/,{raw:true});
 hooks.select=()=>new selectionModule.RequiredRootBinding({...currentSelection().selection,personalAccess:{...PERSONAL_ACCESS,release:prodRelease+'-x'}});
 await refused(['--team-id-file',g],/installed release does not pass the product check/,{raw:true});
});

test('production: a U28 workspace not yet provisioned (layout 1) refuses before any change; the read-back proves the root is provisioned',async()=>{
 await newProduction({layout:1});const f=await teamFile();
 await refused(['--team-id-file',f,'--dry-run'],/The personal data in ~\/zeroos-qualification\/data is at an older layout \(layout 1\); phone access needs layout 2 before first use\. This step never migrates data \(fresh data every build\): set up a fresh workspace at layout 2, then run this again\. Nothing changed\./,{raw:true});
 const tree1=await tree();await refused(['--team-id-file',f],/older layout \(layout 1\)/,{raw:true});assert.deepEqual(await tree(),tree1,'no migration, nothing written');
 assert.equal(storeOf().remote,undefined);
 // Real run on a provisioned root: the installed loader's own provisioning check passes on the saved configuration.
 await newProduction();const g=await teamFile();const r=await setup(['--team-id-file',g],{raw:true});assert.equal(r.ok,true,r.out);
 const loaded=loadPersonalAccess(currentSelection(),prodRelease);assert.doesNotThrow(()=>loaded.assertProvisioned());
});

test('production: a drifted installed package refuses before any change (stray preview marker, marker, inventory, asset)',async()=>{
 await newProduction();const f=await teamFile();
 const file=n=>path.join(prodRelease,n);
 const cases=[['stray preview marker',async()=>{await fs.writeFile(file('personal-preview.json'),'{}');},async()=>fs.rm(file('personal-preview.json')),/Conflicting Personal package selections/],
  ['marker bytes',async()=>{await fs.writeFile(file('personal-access.json'),accessBytes+' ');},async()=>fs.writeFile(file('personal-access.json'),accessBytes),/selection changed/],
  ['source inventory',async()=>{await fs.writeFile(file('product-source-inventory.json'),JSON.stringify({...INVENTORY,'x.ts':'e'.repeat(64)}));},async()=>fs.writeFile(file('product-source-inventory.json'),JSON.stringify(INVENTORY)),/source inventory changed/],
  ['asset',async()=>{await fs.writeFile(file('personal-dist/personal.js'),'changed;\n');},async()=>fs.writeFile(file('personal-dist/personal.js'),assets['personal.js']),/asset binding changed/]];
 for(const [what,change,restore,error] of cases){
  await change();
  try{const r=await refused(['--team-id-file',f],/The installed release does not pass the product check/,{raw:true});assert.match(r.out,error,what);}
  finally{await restore();}
 }
 assert.equal(storeOf().remote,undefined);
});

test('both kinds: zeroOS running (listener socket, or anything answering on the API port) refuses before any change',async()=>{
 const server=net.createServer(c=>c.destroy());await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 try{
  for(const make of [newPreview,newProduction]){
   await make();const f=await teamFile();
   process.env.ZEROOS_API_PORT=String(server.address().port);
   try{await refused(['--team-id-file',f],/zeroOS seems to be running \(something answers on 127\.0\.0\.1:\d+\)\. Quit zeroOS first/,{raw:true});}
   finally{process.env.ZEROOS_API_PORT=String(FREE_PORT);}
   await fs.mkdir(path.join(state.base,'private-control'),{mode:0o700});await fs.writeFile(path.join(state.base,'private-control/listener.sock'),'');
   await refused(['--team-id-file',f],/zeroOS seems to be running \(.*listener\.sock exists\)/,{raw:true});
  }
 }finally{server.close();}
});

test('production: zeroOS starting during the profile write keeps the config; the empty section stays; a rerun completes',async()=>{
 await newProduction();const f=await teamFile();const before=readFileSync(state.config,'utf8');
 // assertConfigurationFile calls: 1 script check, 2 installed loader pre-check, 3 publish entry, 4 publish frontier.
 class Racing extends selectionModule.RequiredRootBinding{checks=0;assertConfigurationFile(file,raw){super.assertConfigurationFile(file,raw);
  if(++this.checks===3){mkdirSyncP(path.join(state.base,'private-control'));writeFileSync(path.join(state.base,'private-control/listener.sock'),'');}}}
 hooks.select=()=>new Racing(currentSelection().selection);
 const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/The profile was not saved \(zeroOS started meanwhile\.\)\. The configuration is unchanged\. The Identity store keeps its new \(empty\) phone sign-in section; running this again is safe\./);
 assert.equal(readFileSync(state.config,'utf8'),before);assert.ok(storeOf().remote);
 await fs.rm(path.join(state.base,'private-control'),{recursive:true});hooks={};
 const again=await setup(['--team-id-file',f],{raw:true});assert.equal(again.ok,true,again.out);
 assert.match(again.out,/^Remote section: already present$/m);assert.ok(loadPersonalAccess(currentSelection(),prodRelease));
});

test('production: the store changing between the check and the write refuses the section write (compare-and-swap)',async()=>{
 await newProduction();const f=await teamFile();
 // The installed loader pre-check is the last read before the write: touch the store bytes there (same shape, new revision).
 class Touch extends selectionModule.RequiredRootBinding{checks=0;assertConfigurationFile(file,raw){super.assertConfigurationFile(file,raw);
  if(++this.checks===2){const s=JSON.parse(readFileSync(state.store,'utf8'));s.revision+=1;writeFileSync(state.store,JSON.stringify(s,null,2)+'\n');}}}
 hooks.select=()=>new Touch(currentSelection().selection);const config=readFileSync(state.config,'utf8');
 const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/^Remote section: refused: The Identity store changed since it was checked\. Nothing changed\./m);
 assert.equal(storeOf().remote,undefined);assert.equal(readFileSync(state.config,'utf8'),config);
 assert.deepEqual((await fs.readdir(path.join(state.root,'identity'))).filter(n=>n.includes('.tmp-')),[],'no temp left');
});

test('production: a store the contract refuses stops the dry run too (Remote section: refused)',async()=>{
 await newProduction();const f=await teamFile();await fs.chmod(state.store,0o644);const before=readFileSync(state.store,'utf8');
 const r=await setup(['--team-id-file',f,'--dry-run'],{raw:true});assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/^Remote section: refused: .+\. Nothing changed\.$/m);assert.doesNotMatch(r.out,/would be added|Dry run complete/);
 assert.equal(readFileSync(state.store,'utf8'),before);
});

test('production (contract §5): a data root change during the section write stops before the profile',async()=>{
 await newProduction();const f=await teamFile();const config=readFileSync(state.config,'utf8');
 const {syncBuiltinESMExports}=await import('node:module');const original=fsSyncAll.readdirSync;let calls=0;
 const spy=mock.method(fsSyncAll,'readdirSync',function(p,...rest){if(String(p)===state.root&&++calls===2)writeFileSync(path.join(state.root,'stray'),'x');return original.call(fsSyncAll,p,...rest);});syncBuiltinESMExports();
 let r;try{r=await setup(['--team-id-file',f],{raw:true});}finally{spy.mock.restore();syncBuiltinESMExports();}
 assert.equal(r.ok,false,r.out);masked(r.out);assert.equal(calls>=2,true);
 assert.match(r.out,/The phone sign-in section was added but the configuration or the data root changed meanwhile\. Do not start zeroOS; report this\./);
 assert.equal(readFileSync(state.config,'utf8'),config,'profile not saved');
});

test('production: a failed read-back after saving says not to start zeroOS',async()=>{
 await newProduction();const f=await teamFile();
 hooks.select=n=>{if(n>1)return new selectionModule.RequiredRootBinding({...currentSelection().selection,personalAccess:undefined});return currentSelection();};
 const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,false);masked(r.out);
 assert.match(r.out,/saved but the read-back failed \(the release kind changed\)\. Do not start zeroOS/);
});

test('production read-back: the installed loader must select the saved profile, and the store must keep its section',async()=>{
 // (a) The configuration loses the profile before the read-back: the installed loader returns null.
 await newProduction();let f=await teamFile();const raw=readFileSync(state.config,'utf8');
 hooks.select=n=>{if(n>1)writeFileSync(state.config,raw);return currentSelection();};
 let r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/saved but the read-back failed \(the installed loader did not select the saved profile\)\. Do not start zeroOS/);
 // (b) The store loses its section before the read-back.
 await newProduction();f=await teamFile();
 hooks.select=n=>{if(n>1){const s=JSON.parse(readFileSync(state.store,'utf8'));delete s.remote;s.schemaVersion=2;writeFileSync(state.store,JSON.stringify(s,null,2)+'\n');}return currentSelection();};
 r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/saved but the read-back failed \(the Identity store has no phone sign-in section\)\. Do not start zeroOS/);
 // (c) The saved configuration is not a provisioned (layout 2) one at the read-back.
 await newProduction();f=await teamFile();
 hooks.select=n=>{if(n>1){const c=JSON.parse(readFileSync(state.config,'utf8'));c.layoutVersion=1;writeFileSync(state.config,JSON.stringify(c));
  writeFileSync(path.join(state.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-31T00:00:00.000Z'}));rmSync(path.join(state.root,'content-layout.json'));rmSync(path.join(state.root,'personal'),{recursive:true});}return currentSelection();};
 r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,false,r.out);masked(r.out);
 assert.match(r.out,/saved but the read-back failed \(the installed loader does not see a provisioned root\)\. Do not start zeroOS/);
 hooks={};
});

// ---------------- RB3 B1 (v2 profile, contract, FIX-B1) ----------------
test('production child process: selection runs first; config/qualification code refuses until selected (installed-release behaviour)',async()=>{
 await newProduction();
 // As installed: qualificationConfigurationDirectory throws until selectRequiredIdentity ran (server/config.ts calls it at first use).
 const ok=childRun([],{U28NP_INSTALLED:'1'});
 assert.equal(ok.status,0,ok.stdout+ok.stderr);childMasked(ok);assert.equal(ok.stdout,PROD_REAL_STDOUT);
 // Negative control (install order, 69120: server/config.ts now resolves at first USE, not at import). The same stub with
 // selection never recorded: importing config.ts succeeds, and its first use refuses (the stub bites), changing nothing.
 await newProduction();const before=await tree();
 const probe=`const c=await import(${JSON.stringify(pathToFileURL(path.join(repo,'server/config.ts')).href)});let e='';try{await c.readConfig();}catch(x){e=String(x?.message??x);}process.stdout.write(JSON.stringify({imported:true,error:e}));`;
 const no=childRun([],{U28NP_INSTALLED:'1',U28NP_NEVER_SELECTED:'1'},['--input-type=module','--eval',probe]);
 assert.equal(no.status,0,no.stdout+no.stderr);const seen=JSON.parse(no.stdout);
 assert.equal(seen.imported,true);assert.match(seen.error,/Installed Identity release is not selected/);assert.deepEqual(await tree(),before);
});

test('production: another workspace value is targeted (identity.workspace from the selection), and a ~/.zeroos sentinel is never opened',async()=>{
 await newProduction({workspace:'zeroos-u28-other'});const f=await teamFile();
 // Sentinel: a complete-looking ~/.zeroos next to the workspace.
 const sentinel=path.join(state.home,'.zeroos');await fs.mkdir(sentinel,{mode:0o700});await fs.writeFile(path.join(sentinel,'config.json'),JSON.stringify({dataRoot:state.root,layoutVersion:2}),{mode:0o600});
 const sentinelTree=(await tree()).filter(l=>l.startsWith('.zeroos'));
 const {syncBuiltinESMExports}=await import('node:module');const fsAll=await import('node:fs');const opened=[];
 const watch=(object,names)=>names.map(n=>{const original=object[n];return mock.method(object,n,function(p,...rest){if(String(p).startsWith(sentinel))opened.push(n+' '+p);return original.call(object,p,...rest);});});
 const spies=[...watch(fsAll.default,['openSync','readFileSync','readdirSync','statSync','lstatSync']),...watch(fsAll.default.promises,['open','readFile','readdir','stat','lstat'])];syncBuiltinESMExports();
 let r;try{r=await setup(['--team-id-file',f],{raw:true});}finally{for(const s of spies)s.mock.restore();syncBuiltinESMExports();}
 assert.equal(r.ok,true,r.out);masked(r.out);
 assert.match(r.out,/^Release: installed production build with phone access; workspace ~\/zeroos-u28-other, data root ~\/zeroos-u28-other\/data \(from the install profile\)\.$/m);
 assert.match(r.out,/^Saved: ~\/zeroos-u28-other\/\.zeroos\/config\.json \(mode 0600\), read back through the installed production loader\.$/m);
 assert.ok(!r.out.includes('zeroos-qualification'),'no hardcoded workspace');
 assert.deepEqual(opened,[],'~/.zeroos was opened or read');
 assert.deepEqual((await tree()).filter(l=>l.startsWith('.zeroos')),sentinelTree,'~/.zeroos changed');
 const a=loadPersonalAccess(currentSelection(),prodRelease);assert.equal(a.transport.caDirectory,path.join(state.home,'zeroos-u28-other','private-ca'));
 assert.equal(JSON.parse(readFileSync(path.join(sentinel,'config.json'),'utf8')).privateConnection,undefined);
});

test('production: the offline guard (clean OFF, locks held) must agree before any read or write; its refusal changes nothing',async()=>{
 await newProduction();const f=await teamFile();
 hooks.guard=()=>({ok:false,reason:'zeroOS has not recorded a clean OFF (last-session.json is missing or not a regular file); start and quit zeroOS once'});
 await refused(['--team-id-file',f],/^zeroOS is not safely stopped \(zeroOS has not recorded a clean OFF .*\)\. Nothing changed\.$/m,{raw:true});
 hooks.guard=()=>({ok:false,reason:'zeroOS or another maintenance step holds identity-maintenance.lock; quit zeroOS and wait for it to finish'});
 await refused(['--team-id-file',f,'--dry-run'],/zeroOS is not safely stopped \(zeroOS or another maintenance step holds identity-maintenance\.lock/,{raw:true});
 hooks.guard=c=>({ok:true,workspace:'zeroos-other',release:async()=>{c.released=true;}});
 await refused(['--team-id-file',f],/release-side selection names another workspace/,{raw:true});assert.equal(guards.at(-1).released,false,'(process exit releases it)');
 assert.equal(storeOf().remote,undefined);
 // The guard is never consulted for the preview.
 await newPreview();guards=[];const g=await teamFile();const r=await setup(['--team-id-file',g,'--dry-run'],{raw:true});assert.equal(r.ok,true,r.out);assert.deepEqual(guards,[]);
});

test('layout 2 before first use: after setup the product layout reader reads 2; an older layout is refused, never migrated',async()=>{
 const {readContentLayout,assertSelectedContentLayout}=await import('../server/contentLayout.ts');
 await newProduction();const f=await teamFile();const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,true,r.out);
 const c=JSON.parse(readFileSync(state.config,'utf8'));assert.equal(c.layoutVersion,2);
 const layout=readContentLayout(state.root,2);assert.equal(layout.layoutVersion,2);assert.equal(layout.storeId,storeOf().storeId);
 assert.doesNotThrow(()=>assertSelectedContentLayout(state.root,c.layoutVersion));assert.throws(()=>readContentLayout(state.root,1),/mismatch/);
 assert.doesNotThrow(()=>loadPersonalAccess(currentSelection(),prodRelease).assertProvisioned());
 // Control: the same reader sees a layout-1 workspace as 1, and the step refuses it with nothing written.
 await newProduction({layout:1});const g=await teamFile();assert.equal(readContentLayout(state.root).layoutVersion,1);
 await refused(['--team-id-file',g],/older layout \(layout 1\).*never migrates data/,{raw:true});assert.equal(readContentLayout(state.root).layoutVersion,1);
});

test('--remote-section-only: contract order (before provisioning, layout 1 ok): added once, config and data root otherwise unchanged, then already present',async()=>{
 for(const layout of [1,2]){
  await newProduction({layout});const config=readFileSync(state.config,'utf8');
  const listing=()=>readdirSyncSorted(state.root).filter(n=>n!=='identity').map(n=>{const s=statSync(path.join(state.root,n));return [n,s.size,s.mtimeMs];});
  const before=listing(),bytes=readFileSync(state.store,'utf8'),tree0=await tree();
  const dry=await setup(['--remote-section-only','--dry-run'],{raw:true});assert.equal(dry.ok,true,dry.out);
  assert.equal(dry.out,['zeroOS private connection setup (phone sign-in section only): DRY RUN (nothing will be changed)',RELEASE_LINE,'Remote section: would be added (store revision 1→2)','Dry run complete: nothing was changed.'].join('\n'));
  assert.deepEqual(await tree(),tree0);assert.equal(guards.at(-1).dryRun,true);
  const r=await setup(['--remote-section-only'],{raw:true});assert.equal(r.ok,true,r.out);
  assert.equal(r.out,['zeroOS private connection setup (phone sign-in section only)',RELEASE_LINE,'Remote section: added (store revision 1→2)','Next: provision Personal to layout 2 if not done, then run this step with --team-id-file. Nothing else was changed.'].join('\n'));
  assert.equal(readFileSync(state.config,'utf8'),config,'configuration byte-identical');assert.deepEqual(listing(),before,'data root otherwise unchanged');
  assert.notEqual(readFileSync(state.store,'utf8'),bytes);assert.equal(storeOf().schemaVersion,3);
  const after=readFileSync(state.store,'utf8');
  const again=await setup(['--remote-section-only'],{raw:true});assert.equal(again.ok,true,again.out);assert.match(again.out,/^Remote section: already present$/m);assert.equal(readFileSync(state.store,'utf8'),after,'no-op is byte-identical');
 }
 await newProduction();const f=await teamFile();
 await refused(['--remote-section-only','--team-id-file',f],/takes no Team ID, bundle ID or certificate option/,{raw:true});
 await newPreview();await refused(['--remote-section-only'],/for the installed production build only/,{raw:true});
});
const readdirSyncSorted=d=>fsSyncAll.readdirSync(d).sort();

test('offline guard: the Python guard tests pass (selection first, clean OFF, locks held until closed, dry run creates nothing)',()=>{
 const p=spawnSync('python3',['-B',path.join(repo,'scripts/private-connection-offline.test.py')],{cwd:path.join(repo,'scripts'),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(p.status,0,p.stdout+p.stderr);assert.match(p.stderr,/Ran 8 tests[\s\S]*OK/);
});

test('offline guard bridge: holds until release(), passes --dry-run, reports refusals, missing Python and silence as not ok',async()=>{
 const rel=path.join(top,'guard-release');mkdirSyncP(path.join(rel,'scripts'));
 const stub=path.join(rel,'scripts/private_connection_offline.py');const log=path.join(top,'guard-log');
 writeFileSync(stub,`import json,sys\nopen(${JSON.stringify(log)},'a').write(' '.join(sys.argv[1:])+'\\n')\nmode=open(${JSON.stringify(log+'.mode')}).read()\nif mode=='silent':sys.stdin.read();sys.exit(0)\nif mode=='refuse':print(json.dumps({'ok':False,'reason':'no clean OFF'}),flush=True);sys.exit(1)\nprint(json.dumps({'ok':True,'workspace':'ws','locks':3}),flush=True)\nsys.stdin.read()\nopen(${JSON.stringify(log)},'a').write('released\\n')\n`);
 const mode=m=>writeFileSync(log+'.mode',m);
 mode('ok');const held=await guardModule.holdOfflineGuard(rel,{python:'python3',dryRun:true});
 assert.equal(held.ok,true);assert.equal(held.workspace,'ws');assert.equal(readFileSync(log,'utf8'),rel+' --dry-run\n','still holding');
 await held.release();assert.equal(readFileSync(log,'utf8'),rel+' --dry-run\nreleased\n');
 mode('refuse');assert.deepEqual(await guardModule.holdOfflineGuard(rel,{python:'python3'}),{ok:false,reason:'no clean OFF'});
 assert.deepEqual(await guardModule.holdOfflineGuard(rel,{python:path.join(top,'no-python')}),{ok:false,reason:'the release Python could not be started'});
 mode('silent');assert.deepEqual(await guardModule.holdOfflineGuard(rel,{python:'python3',timeoutMs:300}),{ok:false,reason:'the offline check did not answer in time'});
 assert.equal(guardModule.releasePython('/R'),'/R/runtime/python/bin/zeroos-python');
});

test('runbook: Owner order, stdin pattern, --team-id warning, caddy-internal default, exact production lines',guideOnly,async()=>{
 const doc=readFileSync(path.join(repo,'docs/PRIVATE-CONNECTION-SETUP.md'),'utf8');
 const at=s=>{const i=doc.indexOf(s);assert.ok(i>=0,'runbook lacks: '+s);return i;};
 const order=['native setup creates','Keep zeroOS stopped','--dry-run','real run','Start zeroOS again','Then enroll'].map(at);
 at('caddy-internal');at('external-pem');at('https_port 8443');at('tailscale serve');at(PROFILE_LINE);at(SITE_LINE);
 at('tailscale serve --tcp=443 off');at('never Funnel');at('MAC-ONLY-NOT-TESTED');at('?mode=developer');at('cannot sign in');assert.ok(!/curl -sI|curl -I\b/.test(doc),'AASA check is a GET, not HEAD');
 assert.deepEqual([...order].sort((a,b)=>a-b),order,'runbook order differs');
 for(const line of [...PROD_DRY_RUN_STDOUT.split('\n'),...PROD_REAL_STDOUT.split('\n')].filter(Boolean))at(line);
 at('~/zeroos-qualification');at('never read or written');at('identity.workspace');at('there is no default');
 // 443: zeroOS Start forwards it (launcher.py -> phone_link.up); the manual serve commands are marked superseded.
 assert.ok(at('Port 443 on the Mac (zeroOS Start does it')<at('Superseded: the manual commands'));at('tailscale serve --bg --tcp 443 tcp://127.0.0.1:8443');
 assert.ok(!/outside this step/.test(doc),'443 is no longer described as outside the step');
 // Contract §7 lines, layout 2, section-only mode.
 at('Remote section: already present');at('Setup refused: Remote section: refused: <reason>. Nothing changed.');at('this step never migrates');at('--remote-section-only');
 at('Next: provision Personal to layout 2 if not done, then run this step with --team-id-file. Nothing else was changed.');
 at(`read -rs TEAMID; printf '%s' "$TEAMID" |`);at('--team-id-file -');at('process list');at('NOT TESTED');
 assert.ok(!/--team-id(?!-file)/.test(doc),'the runbook shows the Team ID only via --team-id-file');assert.ok(!/Studio/.test(doc));assert.ok(!/\b(?!DUMMYTEAM)[A-Z0-9]{10}\.local\.zeroos/.test(doc),'no real-looking Team ID');
});

// FIX-B1 end to end (lead binding spec 22:05 CET): the root is NOT a fixture here. The real scripts/qualification.py creates
// it (schema-3 production: fresh at layout 2, bound to the Identity store made in the same step) with the same product steps
// qualification-setup.mjs runs between prepare and finish; then --remote-section-only; then the profile run. Temp home only.
const OWNER=`import json,os,sys
sys.path.insert(0,sys.argv[1]);import qualification as q,identity_selection as ids
a={'uid':os.getuid(),'username':'synthetic','home':os.environ['HOME']};q.actual_account=lambda:a;ids.actual_account=lambda:a
from login_binding import create,expected_record
from native_installation import installation_lock
if sys.argv[-1]=='bind':
    with installation_lock(a['home'],a['uid']):
        create(expected_record(a,json.load(open(os.path.join(sys.argv[2],'identity-build.json')))['workspace']))
    print('null')
    sys.exit(0)
print(json.dumps(ids.select(sys.argv[2]) if sys.argv[3]=='select' else getattr(q,sys.argv[3])(sys.argv[2])))`;
function owner(ownerRelease,home,action){
 const r=spawnSync('python3',['-B','-c',OWNER,path.join(repo,'scripts'),ownerRelease,action],{encoding:'utf8',env:{...process.env,HOME:home}});
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
async function newFreshProduction(){
 const home=await fs.realpath(await fs.mkdtemp(path.join(top,'home-'))),workspace='zeroos-qualification';
 const ownerRelease=await fs.mkdtemp(path.join(top,'owner-release-'));
 const raw=JSON.stringify({schema:2,mode:'production-required',scope:'production',binding:'login-record-v1',namespace:null,workspace});
 await fs.writeFile(path.join(ownerRelease,'identity-build.json'),raw);await fs.writeFile(path.join(ownerRelease,'backend-release.json'),JSON.stringify({identityPolicySha256:sha(raw)}));
 owner(ownerRelease,home,'bind');
 const root=owner(ownerRelease,home,'prepare');
 const created=await createDataRoot(root);assert.equal(created.ok,true,JSON.stringify(created));
 for(const name of ['coding','continuity','deployment','knowledge','permissions'])await fs.mkdir(path.join(root,name),{mode:0o700});
 await initializeIdentityStore(path.join(root,'identity'));
 assert.equal(owner(ownerRelease,home,'finish').layoutVersion,2);
 const base=path.join(home,workspace),configurationDirectory=path.join(base,'.zeroos');
 const storeId=JSON.parse(await fs.readFile(path.join(root,'identity/store.json'),'utf8')).storeId;
 state={kind:'production',workspace,home,base,root,configurationDirectory,storeId,ownerRelease,config:path.join(configurationDirectory,'config.json'),store:path.join(root,'identity/store.json')};
 hooks={};selects=0;guards=[];return state;
}

test('FIX-B1 end to end: fresh layout 2 from qualification.py -> --remote-section-only -> profile run; product readers accept every step',async()=>{
 await newFreshProduction();
 const {readContentLayout}=await import('../server/contentLayout.ts');
 const layout=()=>{const l=readContentLayout(state.root,2);return [l.layoutVersion,l.storeId,l.epoch,l.partitions.length];};
 assert.deepEqual(layout(),[2,state.storeId,1,0]);assert.equal(storeOf().remote,undefined);assert.equal(owner(state.ownerRelease,state.home,'select').root,state.root);
 const section=await setup(['--remote-section-only'],{raw:true});assert.equal(section.ok,true,section.out);
 assert.equal(section.out,['zeroOS private connection setup (phone sign-in section only)',RELEASE_LINE,'Remote section: added (store revision 1→2)','Next: provision Personal to layout 2 if not done, then run this step with --team-id-file. Nothing else was changed.'].join('\n'));
 assert.equal(storeOf().schemaVersion,3);assert.deepEqual(layout(),[2,state.storeId,1,0],'the layout stays bound after the section is added');
 const f=await teamFile();const dry=await setup(['--team-id-file',f,'--dry-run'],{raw:true});assert.equal(dry.ok,true,dry.out);masked(dry.out);
 const r=await setup(['--team-id-file',f],{raw:true});assert.equal(r.ok,true,r.out);masked(r.out);
 assert.match(r.out,/^Remote section: already present$/m);assert.match(r.out,/read back through the installed production loader\./);
 const saved=JSON.parse(readFileSync(state.config,'utf8'));
 assert.deepEqual(saved,{dataRoot:state.root,layoutVersion:2,privateConnection:{version:1,origin:ORIGIN,rpId:RP,bindAddress:BIND,listenPort:LISTEN,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:state.storeId,associatedApps:{webcredentials:[APP]}}});
 const a=loadPersonalAccess(currentSelection(),prodRelease);assert.equal(a.kind,'access');a.assertCurrent();
 assert.deepEqual(layout(),[2,state.storeId,1,0]);assert.equal(owner(state.ownerRelease,state.home,'select').root,state.root,'Python Identity selection accepts the saved profile');
 pythonReads();
 await assert.rejects(fs.lstat(path.join(state.home,'.zeroos')),/ENOENT/,'nothing created at ~/.zeroos');
});
