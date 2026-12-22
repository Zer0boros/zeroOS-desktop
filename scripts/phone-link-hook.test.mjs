import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';

// Refuse before Python imports if disposable routine-safe isolation is absent.
assert.match(os.homedir(), /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
const root = path.dirname(os.homedir());
for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) {
  assert.ok(process.env[name]?.startsWith(root + '/'));
}
assert.equal(fs.realpathSync(process.env.TMPDIR), path.join(root, 'tmp'));
test('selected phone route custody and versioned Python reader: all host calls stubbed',()=>{
 const result=spawnSync('/usr/bin/python3',['-B','scripts/phone-link-hook.test.py'],{cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8',timeout:60000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(result.status,0,String(result.error??'')+result.stdout+result.stderr);assert.match(result.stdout,/TOTAL \d+ PASS/);
});

test('TypeScript and Python readers agree on closed v1/v2 selectors and malformed bindings',async()=>{
 const {parsePrivateConnection}=await import('../shared/contracts/privateConnection.ts');
 const v1={version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:'00000000-0000-4000-8000-000000000000'};
 const binding={version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'},v2={...v1,version:2,routeBinding:binding};
 const cases=[v1,v2,{...v1,serviceMode:'personal-granted-tools-v1'},{...v2,serviceMode:'personal-granted-tools-v1'},{...v2,serviceMode:'personal-granted-tools-v2'},{...v1,serviceMode:true},{...v2,version:1},{...v1,version:2},...[
  null,{}, {...binding,version:true},{...binding,version:2},{...binding,nodeId:''},{...binding,nodeId:'a.b'},
  {...binding,tailnetDnsName:'Alpha.ts.net'},{...binding,tailnetDnsName:'alpha.example'},{...binding,extra:true},
  ...['100.63.1.1','100.128.1.1','100.64.1.0','100.64.1.255','100.64.256.1','0100.64.1.1','127.0.0.1'].map(ipv4=>({...binding,ipv4}))
 ].map(routeBinding=>({...v2,routeBinding})),{...v2,listenPort:443},{...v2,bindAddress:'100.64.10.1'}];
 const accepted=cases.map(v=>{try{parsePrivateConnection(v,true);return true;}catch{return false;}});
 assert.deepEqual(accepted,[true,true,true,true,...cases.slice(4).map(()=>false)]);
 const result=spawnSync('/usr/bin/python3',['-B','-c',"import json,sys;sys.path.insert(0,'scripts');from private_connection import profile\nout=[]\nfor v in json.load(sys.stdin):\n try: profile(v);out.append(True)\n except (ValueError,TypeError,KeyError):out.append(False)\nprint(json.dumps(out))"],{cwd:path.resolve(import.meta.dirname,'..'),input:JSON.stringify(cases),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),accepted);
});
