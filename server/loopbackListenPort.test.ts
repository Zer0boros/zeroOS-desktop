/** Loopback listen port (Owner Mac: non-root bind of 127.0.0.1:443 is EACCES). Optional stored-profile listenPort, 127.0.0.1 only,
 * portless origin only; Caddy listens on 127.0.0.1:<listenPort> via the global https_port; the authority (origin/RP/Host/SNI) stays
 * portless because a local forwarder (Tailscale Serve TCP passthrough) carries tailnet :443 to it. Synthetic only: no network, no live Caddy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parsePrivateConnection,profileAuthority,withPersonalAuthority,ceremonyMatchesPage,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {privateCaddyfile,privateProbeTarget} from './privateTransport.js';
import {privateRequestGuard} from './privateRequestGuard.js';
import {initializeIdentityStore} from './identity.js';
import {loadPersonalPreview} from './personalPreview.js';
import {previewFixture} from './personalPreview.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';

const storeId='11111111-1111-4111-8111-111111111111';
const base={version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId};
const input=(({storeId:_,...r})=>r)(base);
const py=(values:unknown[])=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nout=[]\nfor v in json.loads(sys.stdin.read()):\n try:\n  p.profile(v);out.append('ok')\n except ValueError:\n  out.append('refused')\n except Exception as e:\n  out.append('crash:'+type(e).__name__)\nprint(json.dumps(out))`],{input:JSON.stringify(values),encoding:'utf8'})) as string[];
const ts=(v:unknown,stored=true)=>{try{parsePrivateConnection(v,stored);return 'ok';}catch{return 'refused';}};
const cases:[string,unknown,'ok'|'refused'][]=[
 ['absent',base,'ok'],
 ['1024 (min)',{...base,listenPort:1024},'ok'],['8443',{...base,listenPort:8443},'ok'],['65535 (max)',{...base,listenPort:65535},'ok'],
 ['1023',{...base,listenPort:1023},'refused'],['443',{...base,listenPort:443},'refused'],['0',{...base,listenPort:0},'refused'],['-1',{...base,listenPort:-1},'refused'],
 ['65536',{...base,listenPort:65536},'refused'],['8443.5',{...base,listenPort:8443.5},'refused'],['string',{...base,listenPort:'8443'},'refused'],
 ['true',{...base,listenPort:true},'refused'],['null',{...base,listenPort:null},'refused'],['array',{...base,listenPort:[8443]},'refused'],['object',{...base,listenPort:{port:8443}},'refused'],
 ['tailnet bind',{...base,bindAddress:'100.64.0.10',listenPort:8443},'refused'],['10/8 bind',{...base,bindAddress:'10.0.0.1',listenPort:8443},'refused'],
 ['192.168 bind',{...base,bindAddress:'192.168.7.9',listenPort:8443},'refused'],['172.16 bind',{...base,bindAddress:'172.16.0.1',listenPort:8443},'refused'],
 ['127.0.0.2 bind',{...base,bindAddress:'127.0.0.2',listenPort:8443},'refused'],['::1 bind',{...base,bindAddress:'::1',listenPort:8443},'refused'],
 ['ported origin',{...base,origin:'https://zeroos.home.arpa:8443',listenPort:9443},'refused'],['ported origin same port',{...base,origin:'https://zeroos.home.arpa:8443',listenPort:8443},'refused'],
 ['ported origin, no port',{...base,origin:'https://zeroos.home.arpa:8443'},'ok'],
 ['with associatedApps',{...base,listenPort:8443,associatedApps:{webcredentials:['DUMMYTEAM0.local.zeroos.phone']}},'ok'],
 ['misspelled key',{...base,listen_port:8443},'refused'],['port key',{...base,port:8443},'refused'],
];
test('listenPort validation: bounds, loopback-only, portless-only; TS stored reader and Python twin agree exactly',()=>{
 const tsOut=cases.map(([,v])=>ts(v)),pyOut=py(cases.map(([,v])=>v));
 cases.forEach(([name,,want],i)=>{assert.equal(tsOut[i],want,'TS '+name);assert.equal(pyOut[i],want,'PY '+name);});
 // Host-UI proposal reader (stored=false) applies the same predicate.
 for(const [name,v,want] of cases.filter(([n])=>!n.includes('associatedApps'))){const {storeId:_,...rest}=v as Record<string,unknown>;assert.equal(ts(rest,false),want,'input '+name);}
});
test('listenPort refusals are fail-closed with clear errors; absent leaves the parsed profile byte-identical',()=>{
 assert.throws(()=>parsePrivateConnection({...base,listenPort:80},true),/integer from 1024 to 65535/);
 assert.throws(()=>parsePrivateConnection({...base,listenPort:'8443'},true),/integer from 1024 to 65535/);
 assert.throws(()=>parsePrivateConnection({...base,bindAddress:'100.64.0.10',listenPort:8443},true),/loopback bind address 127\.0\.0\.1/);
 assert.throws(()=>parsePrivateConnection({...base,origin:'https://zeroos.home.arpa:8443',listenPort:9443},true),/portless \(443\) origin/);
 assert.equal(JSON.stringify(parsePrivateConnection(base,true)),JSON.stringify(base),'absent: unchanged');
 assert.equal('listenPort' in parsePrivateConnection(input,false),false);
 assert.equal((parsePrivateConnection({...base,listenPort:8443},true) as PrivateConnectionProfile).listenPort,8443);
});

const settings={address:'127.0.0.1',socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls',certificate:{certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'}};
const authority=profileAuthority(base as PrivateConnectionProfile);
test('rendered Caddyfile with listenPort: exact snapshot; only https_port added; site/Host/SNI stay zeroos.home.arpa',()=>{
 const without=privateCaddyfile({...settings,authority}),withPort=privateCaddyfile({...settings,authority,listenPort:8443});
 assert.equal(withPort,readFileSync(new URL('./fixtures/private-caddyfile-loopback-port.txt',import.meta.url),'utf8'),'exact loopback-port Caddyfile');
 assert.equal(withPort,without.replace(' persist_config off\n',' persist_config off\n https_port 8443\n'),'the only difference is the global https_port line');
 assert.equal(withPort.match(/https_port/g)?.length,1);assert.match(withPort,/^https:\/\/zeroos\.home\.arpa \{$/m);assert.match(withPort,/^ bind 127\.0\.0\.1$/m);
 assert.equal(withPort.match(/^https:\/\//gm)?.length,1,'one site');assert.doesNotMatch(withPort,/:443\b|zeroos\.home\.arpa:|https:\/\/127|:8443 \{/,'no ported site address');
 assert.match(withPort,/strict_sni_host on/);assert.doesNotMatch(without,/https_port/,'absent: no https_port');
 // Association on a portless profile is already the one site; listenPort does not add a second.
 const assoc=privateCaddyfile({...settings,authority,listenPort:8443,association:true});assert.equal(assoc,withPort,'association: same single site, no marker');
 // Existing fixtures are unchanged (legacy and ported profile).
 assert.equal(privateCaddyfile({address:'127.0.0.1',socket:settings.socket,caDirectory:settings.caDirectory}),readFileSync(new URL('./fixtures/private-caddyfile.txt',import.meta.url),'utf8'));
});
test('transport refuses listenPort outside a loopback stored portless profile',()=>{
 for(const listenPort of [0,443,1023,65536,8443.5,NaN,-8443])assert.throws(()=>privateCaddyfile({...settings,authority,listenPort}),/1024 to 65535/,String(listenPort));
 assert.throws(()=>privateCaddyfile({...settings,authority,listenPort:'8443' as unknown as number}),/1024 to 65535/);
 for(const address of ['100.64.0.10','10.0.0.1','192.168.7.9'])assert.throws(()=>privateCaddyfile({...settings,address,authority,listenPort:8443}),/loopback bind address/,address);
 assert.throws(()=>privateCaddyfile({address:'127.0.0.1',socket:settings.socket,caDirectory:settings.caDirectory,listenPort:8443}),/stored profile/,'legacy preview');
 const ported=profileAuthority({...base,origin:'https://zeroos.home.arpa:8443'} as PrivateConnectionProfile);
 assert.throws(()=>privateCaddyfile({...settings,authority:ported,listenPort:9443}),/portless/);
 assert.throws(()=>privateCaddyfile({...settings,authority:ported,listenPort:9443,association:true}),/portless/,'ported origin with association (two sites) refused');
});
test('origin/RP/Host unaffected: authority, page meta, ceremony gate and request guard stay portless https://zeroos.home.arpa',()=>{
 const a=profileAuthority({...base,listenPort:8443} as PrivateConnectionProfile);
 assert.deepEqual({...a},{mode:'stored-profile',origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',host:'zeroos.home.arpa',port:443});
 assert.deepEqual({...a},{...authority},'identical to the profile without listenPort');
 assert.match(withPersonalAuthority('<html><head></head></html>',a.origin),/content="https:\/\/zeroos\.home\.arpa"/);
 assert.equal(ceremonyMatchesPage('https://zeroos.home.arpa',{origin:a.origin,rpId:a.rpId}),true);
 assert.equal(ceremonyMatchesPage('https://zeroos.home.arpa:8443',{origin:a.origin,rpId:a.rpId}),false,'a ported page origin never matches');
 const req=(host:string,origin?:string)=>({method:'POST',url:'/login/begin',rawHeaders:['Host',host,...(origin?['Origin',origin]:[]),'Content-Type','application/json','X-ZeroOS-Personal','1','Content-Length','2']});
 assert.doesNotThrow(()=>privateRequestGuard(req('zeroos.home.arpa','https://zeroos.home.arpa'),false,a));
 assert.throws(()=>privateRequestGuard(req('zeroos.home.arpa:8443','https://zeroos.home.arpa'),false,a),'listen port in Host refused');
 assert.throws(()=>privateRequestGuard(req('zeroos.home.arpa','https://zeroos.home.arpa:8443'),false,a),'listen port in Origin refused');
 assert.throws(()=>privateRequestGuard(req('127.0.0.1:8443','https://zeroos.home.arpa'),false,a));
});
test('composition: stored listenPort reaches the transport only; preview target/authority stay portless',async t=>{
 const f=await previewFixture(t),store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 const stored={...base,listenPort:8443,storeId:store.storeId},file=path.join(f.binding.selection.configurationDirectory,'config.json');
 const raw=JSON.stringify({dataRoot:f.root,layoutVersion:1,privateConnection:stored});await fs.writeFile(file,raw);
 const c=await fs.stat(file),r=await fs.stat(f.root),binding=new RequiredRootBinding({...f.binding.selection,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:createHash('sha256').update(raw).digest('hex')});
 const preview=loadPersonalPreview(binding,f.release)!;
 assert.equal(preview.transport.listenPort,8443);assert.equal(preview.transport.address,'127.0.0.1');
 assert.equal(preview.target.origin,'https://zeroos.home.arpa');assert.equal(preview.authority.port,443);assert.equal(preview.authority.host,'zeroos.home.arpa');
 assert.match(preview.assets['/'],/content="https:\/\/zeroos\.home\.arpa"/);
 const text=privateCaddyfile(preview.transport);assert.match(text,/^ https_port 8443$/m);assert.match(text,/^https:\/\/zeroos\.home\.arpa \{$/m);
 // Absent: transport carries no listenPort key at all.
 const raw2=JSON.stringify({dataRoot:f.root,layoutVersion:1,privateConnection:{...base,storeId:store.storeId}});await fs.writeFile(file,raw2);
 const c2=await fs.stat(file),plain=loadPersonalPreview(new RequiredRootBinding({...binding.selection,configIdentity:[c2.dev,c2.ino],configSha256:createHash('sha256').update(raw2).digest('hex')}),f.release)!;
 assert.equal('listenPort' in plain.transport,false);assert.doesNotMatch(privateCaddyfile(plain.transport),/https_port/);
});
test('readiness probe dials bind:listenPort (not 443) with portless SNI/Host; absent keeps bind:authority.port',()=>{
 assert.deepEqual(privateProbeTarget({address:'127.0.0.1',listenPort:8443},authority),{hostname:'127.0.0.1',port:8443,servername:'zeroos.home.arpa',headers:{Host:'zeroos.home.arpa'}});
 assert.deepEqual(privateProbeTarget({address:'127.0.0.1'},authority),{hostname:'127.0.0.1',port:443,servername:'zeroos.home.arpa',headers:{Host:'zeroos.home.arpa'}});
 const ported=profileAuthority({...base,origin:'https://zeroos.home.arpa:8443'} as PrivateConnectionProfile);
 assert.deepEqual(privateProbeTarget({address:'127.0.0.1'},ported),{hostname:'127.0.0.1',port:8443,servername:'zeroos.home.arpa',headers:{Host:'zeroos.home.arpa:8443'}},'ported profile unchanged');
 // start() must use this target: exactly one readiness https.get, built from privateProbeTarget(settings,authority).
 const source=readFileSync(new URL('./privateTransport.ts',import.meta.url),'utf8');
 assert.equal(source.match(/https\.get\(/g)?.length,1);assert.match(source,/https\.get\(\{\.\.\.privateProbeTarget\(settings,authority\),path:'\/',/);
});
