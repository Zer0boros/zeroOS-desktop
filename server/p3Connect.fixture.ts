// TEST ONLY: 205 S8-b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §11). The D1 fresh installed shape (schema-3
// production, personal-access.json, store born with the remote section, layout 2, no stored profile) plus fixed synthetic P3
// artifact pins. A short workspace name keeps the custody base under its 72-byte bound. Synthetic bytes are never executed.
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';import type test from 'node:test';
import {RequiredRootBinding} from './identitySelection.js';
import {inventoryDigest,type PersonalAccessProfile} from './personalPreview.js';
import {initializeIdentityStore} from './identity.js';
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
export const P3_NAMES=['p3-peer-query','zeroos-p3','zeroos-p3-setup','zeroos-p3-enroll'] as const;
export async function connectFixture(t:test.TestContext){
 const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c-')),workspace=path.join(home,'w'),root=path.join(workspace,'data'),configurationDirectory=path.join(workspace,'.zeroos'),release=path.join(home,'r');
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 await fs.mkdir(root,{recursive:true});await fs.chmod(workspace,0o700);await fs.mkdir(configurationDirectory,{mode:0o700});await fs.mkdir(path.join(release,'personal-dist'),{recursive:true});
 await (await import('./dataRoot.js')).create(root);
 const store=await initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});
 await fs.mkdir(path.join(root,'personal'),{mode:0o700});
 await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const meta=path.join(root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
 const configFile=path.join(configurationDirectory,'config.json');await fs.writeFile(configFile,JSON.stringify({dataRoot:root,layoutVersion:2}),{mode:0o600});
 const assets={} as PersonalAccessProfile['assets'];
 for(const name of ['index.html','personal.js','personal.css'] as const){const bytes=name==='index.html'?'<!doctype html><html><head><title>synthetic</title></head><body></body></html>':'synthetic '+name;await fs.writeFile(path.join(release,'personal-dist',name),bytes);assets[name]=hash(bytes);}
 await fs.mkdir(path.join(release,'.zeroos-runtime'));await fs.mkdir(path.join(release,'server'));
 const pins:Record<string,string>={};
 for(const name of P3_NAMES){const bytes='synthetic nonexecutable fixture '+name;await fs.writeFile(path.join(release,'.zeroos-runtime',name),bytes,{mode:0o700});pins[name]=hash(bytes);}
 const metadata=JSON.stringify(pins),inventory={'server/p3ArtifactPins.json':hash(metadata)};
 await fs.writeFile(path.join(release,'server/p3ArtifactPins.json'),metadata);await fs.writeFile(path.join(release,'product-source-inventory.json'),JSON.stringify(inventory));
 const marker={schema:1 as const,address:'127.0.0.1' as const,productCommit:'a'.repeat(40),productTree:'b'.repeat(40),productInventorySha256:inventoryDigest(inventory),assets},markerBytes=JSON.stringify(marker);
 await fs.writeFile(path.join(release,'personal-access.json'),markerBytes);
 const access:PersonalAccessProfile={...marker,markerSha256:hash(markerBytes),release};
 const rebind=async()=>{const raw=await fs.readFile(configFile,'utf8'),r=await fs.stat(root),c=await fs.stat(configFile);
  return new RequiredRootBinding({mode:'production-required',scope:'production',workspace:'w',root,home,workspaceParent:workspace,configurationDirectory,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:hash(raw),personalAccess:access});};
 return {home,workspace,root,release,configurationDirectory,configFile,store,pins,binding:await rebind(),rebind};
}
