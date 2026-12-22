/** Connection04 (X M-2): table-driven TS/Python parity that kills the step-03 survivors at their exact boundaries. Pure parsing; no files except a temp custody probe. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {parsePrivateConnection,parseSelectedConfiguration,profileAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {privateCaddyfile} from './privateTransport.js';
import {privateConnectionCertificatePaths} from './config.js';

const storeId='11111111-1111-4111-8111-111111111111';
const base={version:1,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId};
/** One Python process per table: returns 'ok'/'refused' per case, in order. */
const py=(fn:'profile'|'configuration',cases:unknown[])=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nout=[]\nfor v in json.loads(sys.stdin.read()):\n try:\n  p.${fn}(v);out.append('ok')\n except (ValueError,TypeError,KeyError,AttributeError):\n  out.append('refused')\nprint(json.dumps(out))`],{input:JSON.stringify(cases),encoding:'utf8'})) as string[];
const ts=(f:(v:unknown)=>unknown,cases:unknown[])=>cases.map(v=>{try{f(v);return 'ok';}catch{return 'refused';}});
const parity=(cases:[string,unknown,'ok'|'refused'][],tsf:(v:unknown)=>unknown,pyf:'profile'|'configuration')=>{
 const t=ts(tsf,cases.map(c=>c[1])),p=py(pyf,cases.map(c=>c[1]));
 cases.forEach(([name,,want],i)=>{assert.equal(t[i],want,'TS '+name);assert.equal(p[i],want,'PY '+name);});
};

test('bind boundaries (M01-M07): exact private ranges, inclusive edges, everything adjacent refused in TS and Python',()=>{
 const refused=['9.255.255.254','11.0.0.1','172.15.255.254','172.32.0.1','192.167.255.254','192.169.0.1','100.63.255.254','100.128.0.1','127.0.0.2','127.1.0.1','169.254.1.1','0.0.0.0','0.0.0.1','8.8.8.8','255.255.255.254','10.0.0.0','10.0.0.255','172.16.5.0','192.168.1.255','100.64.0.0','10.0.0','10.0.0.1.1','010.0.0.1','10.0.0.256','::1','fe80::1','[::1]','10.0.0.1 ','*',''];
 const accepted=['127.0.0.1','10.0.0.1','10.255.255.254','172.16.0.1','172.31.255.254','192.168.0.1','192.168.255.254','100.64.0.1','100.127.255.254'];
 parity([...refused.map(b=>[b,{...base,bindAddress:b},'refused'] as [string,unknown,'refused']),...accepted.map(b=>[b,{...base,bindAddress:b},'ok'] as [string,unknown,'ok'])],v=>parsePrivateConnection(v,true),'profile');
 // h02: the transport (Caddy/listener settings) accepts exactly what the stored profile accepts, nothing more and nothing less.
 const settings={socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'},cert={certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'};
 const authority=profileAuthority(parsePrivateConnection(base,true) as PrivateConnectionProfile);
 for(const b of [...refused,...accepted]){
  const profileOk=ts(v=>parsePrivateConnection(v,true),[{...base,bindAddress:b}])[0];
  assert.equal(ts(()=>privateCaddyfile({...settings,address:b,authority,certificate:cert}),[0])[0],profileOk,'transport/profile bind parity '+JSON.stringify(b));
 }
 for(const b of ['100.64.0.1','100.100.1.2','100.127.255.254'])assert.throws(()=>privateCaddyfile({...settings,address:b}),/bind address/,'legacy preview keeps its pre-04 set: '+b);
});

test('version and closed keys at every level (M08-M10, M23, M24, M27): TS and Python refuse identically',()=>{
 const cases:[string,unknown,'ok'|'refused'][]=[
  ['valid',base,'ok'],
  ['version 2',{...base,version:2},'refused'],['version "1"',{...base,version:'1'},'refused'],['version 0',{...base,version:0},'refused'],['version 1.0 as true',{...base,version:true},'refused'],
  ['extra profile key',{...base,extra:1},'refused'],['missing storeId',(({storeId:_,...r})=>r)(base),'refused'],
  ['extra certificate key',{...base,certificate:{...base.certificate,extra:1}},'refused'],['provider',{...base,certificate:{...base.certificate,provider:'acme'}},'refused'],
  ['serviceMode',{...base,serviceMode:'full'},'refused'],
  ['cert==key',{...base,certificate:{...base.certificate,privateKey:'leaf.pem'}},'refused'],['cert==key case',{...base,certificate:{...base.certificate,privateKey:'LEAF.pem'}},'refused'],
  ['storeId v1-form',{...base,storeId:'11111111-1111-1111-8111-111111111111'},'refused'],
 ];
 parity(cases,v=>parsePrivateConnection(v,true),'profile');
 const config=(v:object)=>({dataRoot:'/r',layoutVersion:2,...v});
 parity([
  ['legacy',config({}),'ok'],['profile',config({privateConnection:base}),'ok'],['extra top-level',config({extra:true}),'refused'],['extra with profile',config({privateConnection:base,extra:true}),'refused'],
  ['bad layout',{dataRoot:'/r',layoutVersion:3},'refused'],['layout "2"',{dataRoot:'/r',layoutVersion:'2'},'refused'],['unbound profile',config({privateConnection:(({storeId:_,...r})=>r)(base)}),'refused'],['profile version 2',config({privateConnection:{...base,version:2}}),'refused'],
 ],parseSelectedConfiguration,'configuration');
});

test('certificate custody overlap with root or configuration (M22) refuses; disjoint custody resolves',async t=>{
 const w=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c04-custody-'));t.after(()=>fs.rm(w,{recursive:true,force:true}));
 const custody=path.join(w,'.zeroos-private-connection'),paths=(root:string,configurationDirectory=path.join(w,'.zeroos'))=>privateConnectionCertificatePaths({selection:{workspaceParent:w,root,configurationDirectory}} as never,base as never);
 assert.deepEqual(paths(path.join(w,'data')),{directory:path.join(custody,storeId),certificate:path.join(custody,storeId,'leaf.pem'),privateKey:path.join(custody,storeId,'key.pem')});
 for(const root of [custody,path.join(custody,storeId),path.join(custody,storeId,'data')])assert.throws(()=>paths(root),/overlaps/,root);
 assert.throws(()=>paths(path.join(w,'data'),path.join(custody,storeId)),/overlaps/);assert.throws(()=>paths(path.join(w,'data'),custody),/overlaps/);
});
