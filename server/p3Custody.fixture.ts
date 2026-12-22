/** Disposable selected package/custody. Fake executable bytes are never executed by routine tests. */
import type test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {publishedPreview} from './rb3np.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
import {inventoryDigest} from './personalPreview.js';
import {p3TlsFixture} from './p3Tls.fixture.js';
import {p3CustodyPaths} from './p3Custody.js';
export const custodyHash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
export async function custodyFixture(t:test.TestContext,selected:'absent'|'prepared'|'configured'='absent',actual?:{helper:string;child:string;setup:string;enroll?:string},tools=false,fakeEnrollment=false){
 const original=await publishedPreview(t,tools?{serviceMode:'personal-granted-tools-v1'}:{}),f=original.f,base=path.join(f.home,'p'),root=path.join(base,'data'),configurationDirectory=path.join(base,'.zeroos');
 await fs.rename(f.base,base);await fs.chmod(base,0o700);
 const configFile=path.join(configurationDirectory,'config.json'),config=JSON.parse(await fs.readFile(configFile,'utf8'));config.dataRoot=root;const configBytes=JSON.stringify(config);await fs.writeFile(configFile,configBytes,{mode:0o600});
 const pins:Record<string,string>={};await fs.mkdir(path.join(f.release,'.zeroos-runtime'));await fs.mkdir(path.join(f.release,'server'));
 for(const [name,source] of [['p3-peer-query',actual?.helper],['zeroos-p3',actual?.child],['zeroos-p3-setup',actual?.setup],...((actual?.enroll||fakeEnrollment)?[['zeroos-p3-enroll',actual?.enroll]]:[])]){const bytes=source?await fs.readFile(source):Buffer.from('synthetic nonexecutable fixture '+name);await fs.writeFile(path.join(f.release,'.zeroos-runtime',name!),bytes,{mode:0o700});pins[name!]=custodyHash(bytes);}
 const metadata=JSON.stringify(pins),inventory={'server/p3ArtifactPins.json':custodyHash(metadata)};await fs.writeFile(path.join(f.release,'server/p3ArtifactPins.json'),metadata);await fs.writeFile(path.join(f.release,'product-source-inventory.json'),JSON.stringify(inventory));
 const {release:_release,markerSha256:_sha,...prior}=f.binding.selection.personalPreview!,marker={...prior,productInventorySha256:inventoryDigest(inventory)},markerBytes=JSON.stringify(marker);await fs.writeFile(path.join(f.release,'personal-preview.json'),markerBytes);
 const r=await fs.stat(root),c=await fs.stat(configFile),binding=new RequiredRootBinding({...f.binding.selection,root,workspaceParent:base,configurationDirectory,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:custodyHash(configBytes),personalPreview:{...marker,release:f.release,markerSha256:custodyHash(markerBytes)}});
 const storeId=original.store.storeId,paths=p3CustodyPaths(binding,storeId),intent={schema:1,storeId,serverId:'srvabcdefghijklmnop',generation:randomUUID()},node={tailnetId:'tailnet-fixture',selfStableId:'server-fixture',selfKey:'nodekey:'+'a'.repeat(64),hostname:'p3-fixture',controlUrl:'https://controlplane.tailscale.com'};
 if(selected!=='absent'){
  const pem=await p3TlsFixture(t);await fs.mkdir(paths.root,{mode:0o700});await fs.mkdir(paths.slot,{mode:0o700});await fs.mkdir(paths.node,{mode:0o700});await fs.mkdir(paths.control,{mode:0o700});
  const material={'ca.pem':pem.ca,'ca-key.pem':pem.caKey,'leaf.pem':pem.certificate,'leaf-key.pem':pem.privateKey};
  for(const [name,bytes] of Object.entries(material))await fs.writeFile(path.join(paths.slot,name),bytes,{mode:0o600});
  await fs.writeFile(path.join(paths.slot,'intent.json'),JSON.stringify(intent),{mode:0o600});
  await fs.writeFile(path.join(paths.slot,'bundle.json'),JSON.stringify({...intent,state:selected,origin:'https://zeroos.home.arpa',material:Object.fromEntries(Object.entries(material).map(([n,b])=>[n,custodyHash(b)])),...(selected==='configured'?{node}:{})}),{mode:0o600});
 }
 return {home:f.home,base,root,release:f.release,binding,paths,storeId,intent,node,configBytes};
}
