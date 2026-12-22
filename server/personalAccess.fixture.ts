// TEST ONLY: RB3 phone phase 1 installed production shape (schema-3 scope production, personal-access.json, workspaceParent = home/zeroos-qualification, the bound U28 workspace).
// Synthetic home/root/release in a temp directory; never ~/.zeroos. Synthetic associated-app id only (DUMMYTEAM0...).
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';import type test from 'node:test';
import {RequiredRootBinding} from './identitySelection.js';
/** The device-round profile value (PROFILE-SCHEMA3-FROZEN v2 identity.workspace: the U28 fresh-setup root). */
export const WORKSPACE='zeroos-qualification';
import {inventoryDigest,type PersonalAccessProfile} from './personalPreview.js';
import {initializeIdentityStore} from './identity.js';
import {publishPrivateConnection} from './config.js';
import {internalProfile} from './rb3np.fixture.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
export const PORTLESS={origin:'https://zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443};
export const INVENTORY={'server/index.ts':'a'.repeat(64),'docs/caf\u00e9-\u2603.md':'b'.repeat(64)};
export async function accessFixture(t:test.TestContext,personalReplies?:true){
 const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'access-wiring-')),workspace=path.join(home,WORKSPACE),root=path.join(workspace,'data'),configurationDirectory=path.join(workspace,'.zeroos'),release=path.join(home,'release');
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 await fs.mkdir(root,{recursive:true});await fs.mkdir(configurationDirectory);await fs.mkdir(path.join(release,'personal-dist'),{recursive:true});
 await (await import('./dataRoot.js')).create(root);
 const raw=JSON.stringify({dataRoot:root,layoutVersion:1});await fs.writeFile(path.join(configurationDirectory,'config.json'),raw);
 const assets={} as PersonalAccessProfile['assets'];
 for(const name of ['index.html','personal.js','personal.css'] as const){const bytes=name==='index.html'?'<!doctype html><html><head><title>synthetic</title></head><body></body></html>':'synthetic '+name;await fs.writeFile(path.join(release,'personal-dist',name),bytes);assets[name]=hash(bytes);}
 await fs.writeFile(path.join(release,'product-source-inventory.json'),JSON.stringify(INVENTORY,null,2));
 const marker={schema:1 as const,address:'127.0.0.1' as const,...(personalReplies?{personalReplies}:{}),productCommit:'a'.repeat(40),productTree:'b'.repeat(40),productInventorySha256:inventoryDigest(INVENTORY),assets};
 const bytes=JSON.stringify(marker);await fs.writeFile(path.join(release,'personal-access.json'),bytes);
 const binding=await bind({home,root,configurationDirectory,access:{...marker,markerSha256:hash(bytes),release}});
 return {home,workspace,root,release,configurationDirectory,binding};
}
async function bind(v:{home:string;root:string;configurationDirectory:string;access?:PersonalAccessProfile}){
 const file=path.join(v.configurationDirectory,'config.json'),raw=await fs.readFile(file,'utf8'),r=await fs.stat(v.root),c=await fs.stat(file);
 return new RequiredRootBinding({mode:'production-required',scope:'production',workspace:WORKSPACE,root:v.root,home:v.home,workspaceParent:path.join(v.home,WORKSPACE),configurationDirectory:v.configurationDirectory,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:hash(raw),...(v.access?{personalAccess:v.access}:{})});
}
/** Fresh installed store (remote section), layout 2 as personal_provision leaves it, then the offline publish of a stored profile. */
export async function publishedAccess(t:test.TestContext,extra:Record<string,unknown>=PORTLESS,personalReplies?:true){
 const f=await accessFixture(t,personalReplies),store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 await fs.mkdir(path.join(f.root,'personal'),{mode:0o700});
 await fs.writeFile(path.join(f.root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const meta=path.join(f.root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
 await fs.writeFile(path.join(f.configurationDirectory,'config.json'),JSON.stringify({dataRoot:f.root,layoutVersion:2}),{mode:0o600});
 const layout2=await bind({...f,access:f.binding.selection.personalAccess});
 const raw=await fs.readFile(path.join(f.configurationDirectory,'config.json'),'utf8');
 publishPrivateConnection(layout2,raw,internalProfile(store.storeId,'127.0.0.1',extra),()=>{});
 return {...f,store,binding:await bind({...f,access:f.binding.selection.personalAccess}),unpublished:layout2};
}
export {bind as rebindAccess};
