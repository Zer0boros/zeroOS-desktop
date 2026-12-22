// RB3 phone (reproduced by SSE, the lead's call AppArchitect 22:23 CET): a refused publishPrivateConnection (a throw after the temp
// file is opened: frontier() or 'Configuration changed.') must leave no config.json.tmp-* behind and config.json byte-unchanged.
// Synthetic temp roots only (personalAccess.fixture); never ~/.zeroos.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {accessFixture,rebindAccess} from './personalAccess.fixture.js';
import {initializeIdentityStore} from './identity.js';
import {publishPrivateConnection} from './config.js';
import {internalProfile} from './rb3np.fixture.js';
async function unpublished(t:test.TestContext){
 const f=await accessFixture(t),store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 await fs.mkdir(path.join(f.root,'personal'),{mode:0o700});
 await fs.writeFile(path.join(f.root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const meta=path.join(f.root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
 const file=path.join(f.configurationDirectory,'config.json');await fs.writeFile(file,JSON.stringify({dataRoot:f.root,layoutVersion:2}),{mode:0o600});
 const binding=await rebindAccess({...f,access:f.binding.selection.personalAccess});
 return {f,store,binding,file,raw:await fs.readFile(file,'utf8')};
}
const temps=async(dir:string)=>(await fs.readdir(dir)).filter(n=>n.startsWith('config.json.tmp-'));
test('a refused publish (frontier throws after the temp is written) leaves no config.json.tmp-* and config.json byte-unchanged',async t=>{
 const {f,store,binding,file,raw}=await unpublished(t),before=await fs.readFile(file);
 for(const message of ['Configuration changed.','synthetic frontier refusal']){
  assert.throws(()=>publishPrivateConnection(binding,raw,internalProfile(store.storeId,'127.0.0.1'),()=>{throw Error(message);}),new RegExp(message.replace('.','\\.')));
  assert.deepEqual(await temps(f.configurationDirectory),[],`${message}: no temp file remains`);
  assert.deepEqual(await fs.readFile(file),before,`${message}: config.json is byte-unchanged`);
 }
});
test('control: a successful publish renames the temp (none remains) and writes the profile',async t=>{
 const {f,store,binding,file,raw}=await unpublished(t);
 const next=publishPrivateConnection(binding,raw,internalProfile(store.storeId,'127.0.0.1'),()=>{});
 assert.deepEqual(await temps(f.configurationDirectory),[]);assert.equal(await fs.readFile(file,'utf8'),next);assert.match(next,/"privateConnection"/);
});
