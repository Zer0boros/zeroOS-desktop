// TEST ONLY: shared RB3-NP helpers (real Step 1 preview shape + offline publish). No production importer.
// RB3-NP C1 (lead's call, AppArchitect; Owner scope t710u/t721s2444): a stored profile may select certificate
// {provider:'caddy-internal'}: Caddy `tls internal` from the namespace's own private CA on BOTH sites, no PEM custody.
// Real shape: the preview root as RB3-MAC-STEPS Step 1 leaves it (remotePreview store, config {dataRoot,layoutVersion:2}),
// then the profile written by publishPrivateConnection exactly as SSE's offline private-connection-setup.mjs does.
// Synthetic ids only (DUMMYTEAM0.local.zeroos.phone). No Caddy process, no network beyond loopback.
import type test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import type {PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {initializeIdentityStore} from './identity.js';
import {loadPersonalPreview} from './personalPreview.js';
import {previewFixture} from './personalPreview.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
import {privateCaddyfile} from './privateTransport.js';
import {publishPrivateConnection} from './config.js';
import {DUMMY,RP} from './w61Aasa.fixture.js';

export const TEAM_PREFIX=DUMMY.slice(0,10);
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
type Preview=Awaited<ReturnType<typeof previewFixture>>;
/** Rebind exactly as the next Start does (identity_selection.py:74 recomputes the config sha and identity). */
async function rebind(f:Preview,raw?:string){
 const file=path.join(f.binding.selection.configurationDirectory,'config.json');if(raw!==undefined)await fs.writeFile(file,raw,{mode:0o600});
 const bytes=await fs.readFile(file,'utf8'),c=await fs.stat(file),r=await fs.stat(f.root);
 return {raw:bytes,binding:new RequiredRootBinding({...f.binding.selection,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:hash(bytes)})};
}
export const internalProfile=(storeId:string,bindAddress='127.0.0.1',extra:Record<string,unknown>={})=>({version:1,origin:`https://${RP}:8443`,rpId:RP,bindAddress,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId,associatedApps:{webcredentials:[DUMMY]},...extra}) as PrivateConnectionProfile;
/** Step 1 preview root (layout 2, remotePreview store) + the offline publish. Captures every console/stderr/stdout write. */
export async function publishedPreview(t:test.TestContext,extra:Record<string,unknown>={}){
 const f=await previewFixture(t),store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 const writes:string[]=[];const tap=(s:{write:(...a:any[])=>boolean})=>{const o=s.write.bind(s);s.write=((c:unknown,...a:any[])=>{writes.push(String(c));return o(c as never,...a);}) as never;return ()=>{s.write=o as never;};};
 const untap=[tap(process.stdout),tap(process.stderr)];
 const legacy=privateCaddyfile(loadPersonalPreview(f.binding,f.release)!.transport); // same root before the profile (today)
 try{
  // What personal_provision.py:49-54 leaves on the Step 1 root: content-layout.json, root meta and config at layout 2.
  await fs.mkdir(path.join(f.root,'personal'),{mode:0o700});
  await fs.writeFile(path.join(f.root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
  const meta=path.join(f.root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
  const layout2=await rebind(f,JSON.stringify({dataRoot:f.root,layoutVersion:2}));
  const published=publishPrivateConnection(layout2.binding,layout2.raw,internalProfile(store.storeId,f.binding.selection.personalPreview!.address,extra),()=>{});
  const next=await rebind(f);assert.equal(next.raw,published);
  const loaded=loadPersonalPreview(next.binding,f.release)!;const caddyfile=privateCaddyfile(loaded.transport);
  return {f,store,published,binding:next.binding,loaded,caddyfile,writes,legacy};
 }finally{untap.forEach(u=>u());}
}
export const py=(fn:string,values:unknown[])=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nout=[]\nfor v in json.loads(sys.stdin.read()):\n try:\n  p.${fn}(v);out.append('ok')\n except (ValueError,TypeError,KeyError):out.append('refused')\nprint(json.dumps(out))`],{input:JSON.stringify(values)}).toString()) as string[];
export const block=(caddyfile:string,host:string)=>{const start=caddyfile.indexOf(`\nhttps://${host} {\n`);assert.ok(start>=0,host);const end=caddyfile.indexOf('\n}\n',start+1);return caddyfile.slice(start+1,end+3);};

