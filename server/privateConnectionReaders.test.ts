import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {privateListenerFixture} from './privateListener.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
const base='7a784ac22cb4d6df30ab7cff9baf50ef44d744da';
const selected={version:1,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'100.64.2.3',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
test('actual predecessor TS/Python selected readers accept old bytes and refuse forward config; matched readers agree',async t=>{
 const f=await privateListenerFixture(t),top=f.binding.selection.workspaceParent,old=path.join(top,'old-reader');await fs.mkdir(old);
 // Recover exact predecessor source, not a reimplementation of its parser.
 const archive=execFileSync('git',['archive',base],{maxBuffer:100*1024*1024});execFileSync('/usr/bin/tar',['-xf','-','-C',old],{input:archive});await fs.symlink(path.resolve('node_modules'),path.join(old,'node_modules'));
 const config=path.join(top,'.zeroos');await fs.mkdir(config);const file=path.join(config,'config.json'),legacy={dataRoot:f.root,layoutVersion:2},forward={...legacy,privateConnection:{...selected,storeId:f.identity.snapshot()!.storeId}};
 const current=new RequiredRootBinding({...f.binding.selection,configurationDirectory:config});
 const ts=(source:string,accept:boolean)=>execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',`import assert from 'node:assert/strict';import fs from 'node:fs';import {RequiredRootBinding} from './server/identitySelection.ts';const b=new RequiredRootBinding(${JSON.stringify(current.selection)});assert.${accept?'doesNotThrow':'throws'}(()=>b.assertConfigurationFile(${JSON.stringify(file)},fs.readFileSync(${JSON.stringify(file)},'utf8')));`],{cwd:source,encoding:'utf8'});
 const py=(source:string,accept:boolean)=>execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nfrom pathlib import Path\nsys.path.insert(0,${JSON.stringify(path.join(source,'scripts'))})\nimport restore_promotion as p\ntry:\n r=p.read_config(Path(${JSON.stringify(top)}))\nexcept (ValueError,RuntimeError,SystemExit):\n assert ${accept?'False':'True'}, 'unexpected reader refusal'\nelse:\n assert ${accept?'True':'False'}, 'old reader silently accepted forward bytes'\n`],{encoding:'utf8'});
 await fs.writeFile(file,JSON.stringify(legacy));ts(old,true);py(old,true);ts(process.cwd(),true);py(process.cwd(),true);
 await fs.writeFile(file,JSON.stringify(forward));ts(old,false);py(old,false);ts(process.cwd(),true);py(process.cwd(),true);
 // Actual selected-release Python entry, with explicit synthetic account fixture.
 const release=path.join(top,'release');await fs.mkdir(release);const policy={schema:1,mode:'production-required',scope:'production',account:'synthetic',uid:process.getuid!(),home:top,namespace:null},bytes=JSON.stringify(policy);await fs.writeFile(path.join(release,'identity-build.json'),bytes);await fs.writeFile(path.join(release,'backend-release.json'),JSON.stringify({identityPolicySha256:createHash('sha256').update(bytes).digest('hex')}));
 const selection=execFileSync('/usr/bin/python3',['-B','-c',`import sys,json;sys.path.insert(0,'scripts');from identity_selection import select;print(json.dumps(select(${JSON.stringify(release)},account=${JSON.stringify({uid:process.getuid!(),username:'synthetic',home:top})})))`],{encoding:'utf8'});assert.equal(JSON.parse(selection).root,f.root);
 for(const invalid of [{...forward.privateConnection,origin:'https://alpha.test:443'},{...forward.privateConnection,bindAddress:'8.8.8.8'},{...forward.privateConnection,storeId:'00000000-0000-4000-8000-000000000000'}]){const raw=JSON.stringify({...legacy,privateConnection:invalid});await fs.writeFile(file,raw);assert.throws(()=>current.assertConfigurationFile(file,raw));py(process.cwd(),invalid.storeId!==forward.privateConnection.storeId);if(invalid.storeId!==forward.privateConnection.storeId)assert.throws(()=>execFileSync('/usr/bin/python3',['-B','-c',`import sys,json;from pathlib import Path;sys.path.insert(0,'scripts');from private_connection import binding;binding(json.loads(Path(${JSON.stringify(file)}).read_text()),Path(${JSON.stringify(f.root)}))`],{stdio:'pipe'}));}
 // Existing cross-layout journal cannot silently drop or replace the profile.
 const result=execFileSync('/usr/bin/python3',['-B','-c',`import sys,json,base64,hashlib;sys.path.insert(0,'scripts');import restore_promotion as p\na=${JSON.stringify(forward)}\nb={'dataRoot':a['dataRoot'],'layoutVersion':1}\ndef row(v):\n raw=json.dumps(v).encode();return {'bytes':base64.b64encode(raw).decode(),'sha256':hashlib.sha256(raw).hexdigest(),'layoutVersion':v['layoutVersion']}\nx,y=row(a),row(b)\nr={'config':{'sha256':x['sha256']},'layoutConfig':{'version':1,'previous':x,'next':y,'mode':384}}\ntry:p.layout_config_bytes(r,'next')\nexcept (ValueError,RuntimeError,SystemExit):print('profile-drop-refused')\nelse:raise AssertionError('profile erased')`],{encoding:'utf8'});assert.match(result,/profile-drop-refused/);
});
