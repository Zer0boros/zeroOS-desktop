// RB3 r5 Owner rulings 16/19/20/21 guard: fails if the removed legacy Personal account, its seed, the
// /identity/owner-management or /identity/personal-preview routes, or the super-* / recover handlers come back.
// Source checks read code with comments stripped; runtime checks use the real Identity, route handler and layout reader.
// The whole-repo check scans every tracked file (client/, server/, shared/, src/, personal/, scripts/, docs/, native)
// case-insensitively; each remaining hit needs a reasoned entry in ruling16Guard.allowlist.txt (path, line, sha256-12, reason).
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createIdentityRuntime,durableIdentityIO,initializeIdentityStore,type IdentityIO} from './identity.js';
import {startIdentityServer,syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {SESSION_COOKIE_NAME} from './requestGuard.js';
import {IDENTITY_COOKIE_NAME} from '../shared/contracts/identity.js';
import * as principals from '../shared/contracts/registeredPrincipals.js';
const {isPersonalPrincipal,isRegisteredPrincipal}=principals;
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readContentLayout} from './contentLayout.js';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const LEGACY=['owner','personal'].join('-');
const ROUTES=['/identity/owner-'+'management','/identity/personal-'+'preview'];
const code=(s:string)=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:'"`])\/\/.*$/gm,'$1');
async function sources(dir:string):Promise<string[]>{
 const out:string[]=[];for(const e of await fs.readdir(path.join(ROOT,dir),{withFileTypes:true})){const rel=path.join(dir,e.name);
  if(e.isDirectory()){if(e.name!=='node_modules')out.push(...await sources(rel));}
  else if(/\.ts$/.test(e.name)&&!/\.(test|fixture)\.ts$/.test(e.name))out.push(rel);}
 return out;
}

test('ruling 16 guard (source): the legacy id appears nowhere in server/shared product code, and no legacy-id constant is exported (rb3-r6 B1; ruling 19: no migration)', async()=>{
 assert.equal(Object.hasOwn(principals,['LEGACY','PERSONAL','ID'].join('_')),false,'the legacy-id constant is back');
 assert.equal(isPersonalPrincipal(LEGACY),false,'the legacy id is not a Personal principal');assert.equal(isRegisteredPrincipal(LEGACY),false,'the legacy id is not a registered principal');
 const hits:string[]=[];
 for(const f of [...await sources('server'),...await sources('shared')]){const s=code(await fs.readFile(path.join(ROOT,f),'utf8'));
  s.split('\n').forEach((l,i)=>{if(l.toLowerCase().includes(LEGACY))hits.push(`${f}:${i+1}`);});}
 assert.deepEqual(hits,[],'the legacy id is back in product code');
});

test('ruling 16 guard (source): no owner-management / personal-preview route and no super-* or recover handler', async()=>{
 const routes=code(await fs.readFile(path.join(ROOT,'server/routes/identity.ts'),'utf8')),table=code(await fs.readFile(path.join(ROOT,'shared/contracts/identityRoutes.ts'),'utf8'));
 for(const s of [routes,table])for(const r of [...ROUTES,'OWNER_MANAGEMENT_SETUP_ENDPOINT','PERSONAL_PREVIEW_ENDPOINT'])assert.equal(s.includes(r),false,r);
 const identity=code(await fs.readFile(path.join(ROOT,'server/identity.ts'),'utf8'));
 assert.doesNotMatch(identity,/action\s*===\s*'(super-(invite|cancel|block|unblock)|recover)'/,'a super-* / recover handler is back');
 assert.doesNotMatch(identity,/case\s+'(super-(invite|cancel|block|unblock)|recover)'/,'a super-* / recover case is back');
});

test('ruling 16 guard (runtime): a new store seeds only the Mac admin, and both removed routes are 404/401', async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'zeroos-ruling16-guard-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await initializeIdentityStore(dir);
 const life={admin:{idleMs:60_000,absoluteMs:600_000},personal:{idleMs:60_000,absoluteMs:600_000}},launcher='launcher-secret-for-ruling16-guard-test-0001';
 const runtime=createIdentityRuntime({hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:syntheticNativeConfirmation,directory:dir,listenerAudience:'host-local',lifetimes:life,reviewTtlMs:60_000});
 await runtime.open();t.after(()=>runtime.close({timeoutMs:100}));
 const accounts=runtime.snapshot()!.accounts;
 assert.equal(accounts.length,1,'only the Mac admin is seeded');assert.equal(accounts[0].template,'Mac admin');assert.equal(accounts.some(a=>a.id===LEGACY),false);
 const server=await startIdentityServer({runtime,launcherSecret:launcher});t.after(()=>server.close());
 const admin=await runtime.issueHostSession({description:'ruling 16 guard (test)'});
 for(const route of ROUTES)for(const method of ['GET','POST']){
  const cookie=`${SESSION_COOKIE_NAME}=${launcher}; ${IDENTITY_COOKIE_NAME}=${admin.token}`;
  const r=await fetch(`${server.base}${route}`,{method,headers:{cookie,...(method==='POST'?{'content-type':'application/json'}:{})},body:method==='POST'?JSON.stringify({action:'start'}):undefined});
  assert.ok([401,404].includes(r.status),`${method} ${route} -> ${r.status}`);await r.arrayBuffer();
 }
});

test('ruling 16 guard (runtime): super-* and recover host actions are refused; a fresh data root has no legacy row and a store carrying one is refused (ruling 19: no migration)', async t=>{
 let armed=false;
 const io:IdentityIO={read:async d=>{const bytes=await durableIdentityIO.read(d);if(!armed||bytes===null)return bytes;armed=false;const s=JSON.parse(bytes) as {accounts:Record<string,unknown>[]};
  s.accounts.splice(1,0,{id:LEGACY,template:'Mac admin',displayName:'Legacy personal',lifecycle:'active',reason:null,hold:null,revision:1});
  const next=JSON.stringify(s);await durableIdentityIO.write(d,next);return next;},write:durableIdentityIO.write};
 const f=await registeredAdmissionFixture(t,undefined,{io});
 for(const body of [{action:'super-invite'},{action:'super-block'},{action:'super-unblock'},{action:'recover'},{action:'super-cancel',invitationId:'x'},{action:'super-invite',targetId:f.accounts[0].id}])
  await assert.rejects(f.identity.hostManage(f.admin,body,f.binding),JSON.stringify(body));
 assert.equal(f.identity.snapshot()!.accounts.some(a=>(a.id as string)===LEGACY),false,'a fresh data root has no legacy row');
 const disk=JSON.parse(await fs.readFile(path.join(f.root,'identity','store.json'),'utf8')) as {accounts:{id:string}[]};
 assert.equal(disk.accounts.some(a=>a.id===LEGACY),false,'no legacy row on disk');
 armed=true;await (f as unknown as {restart:()=>Promise<void>}).restart().catch(()=>{});
 assert.equal(f.identity.state,'unreadable','a store carrying the legacy row fails closed; nothing migrates it');
 const after=JSON.parse(await fs.readFile(path.join(f.root,'identity','store.json'),'utf8')) as {accounts:{id:string}[]};
 assert.equal(after.accounts[1]?.id,LEGACY,'the refused store is not rewritten');
});

// ---- Whole-repo guard (P5, Code Reviewer: client/ included, case-insensitive) ----
// Same pattern as client/rb3CopyNoOwnerRole.test.ts (delta-p2-r2 0003): any case, '-', '_', a space or nothing between the words.
const PATTERN=new RegExp(['owner','personal'].join('[-_ ]?'),'i');
const ALLOWLIST='server/ruling16Guard.allowlist.txt';
// rb3-r6 v4 relabel: 'guard test' fails if the removed thing comes back; a negative-input test sends it and asserts the refusal.
export const LABELS=['guard test','negative-input test (asserts refusal)'] as const;
type Hit={path:string;line:number;text:string};type Entry={path:string;line:number;sha:string;reason:string};
const sha12=(text:string)=>createHash('sha256').update(text.trim()).digest('hex').slice(0,12);
export function scanTexts(files:Array<[string,string]>):Hit[]{const hits:Hit[]=[];for(const [file,text] of files)text.split('\n').forEach((l,i)=>{if(PATTERN.test(l))hits.push({path:file,line:i+1,text:l});});return hits;}
export function parseAllowlist(text:string):Entry[]{return text.split('\n').filter(l=>l.trim()&&!l.startsWith('#')).map(l=>{const [p,line,sha,reason,...rest]=l.split('\t');
 assert.ok(p&&/^\d+$/.test(line)&&/^[0-9a-f]{12}$/.test(sha)&&reason&&reason.trim().length>=12&&rest.length===0,'malformed allowlist row: '+l);assert.equal(PATTERN.test(reason),false,'a reason must not repeat the literal');assert.ok(/\.test\.[cm]?[jt]sx?$/.test(p),'only guard tests may be allowlisted (rb3-r6 B9): '+p);assert.ok(LABELS.some(x=>reason.startsWith(x+': ')),'a reason starts with its label (rb3-r6 v4): guard test or negative-input test (asserts refusal): '+l);return {path:p,line:Number(line),sha,reason};});}
// House rule: the host account word is never written, so a path holding it is listed with '*' in its place.
const HOST_WORD=new RegExp(['stud','io'].join(''),'ig');const pathKey=(p:string)=>p.replace(HOST_WORD,'*');
export function compare(hits:Hit[],entries:Entry[]){const want=new Map<string,number>();for(const e of entries){const k=pathKey(e.path)+'\t'+e.sha;want.set(k,(want.get(k)??0)+1);}
 const unexplained:string[]=[];for(const h of hits){const k=pathKey(h.path)+'\t'+sha12(h.text),n=want.get(k)??0;if(n>0)want.set(k,n-1);else unexplained.push(`${h.path}:${h.line}`);}
 const stale=entries.filter(e=>{const k=pathKey(e.path)+'\t'+e.sha,n=want.get(k)??0;if(n>0){want.set(k,n-1);return true;}return false;}).map(e=>`${e.path}:${e.line}`);return {unexplained,stale};}
// Immutable pre-existing run receipts contain fixed negative-test references and results.
// Every byte, exact path, regular-file identity, expected line/text and presence is required.
// This classifies only those archived observations; it grants no broader docs or log exemption.
const historicalReference='      "client/rb3P2No'+['Owner','Personal'].join('')+'.test.ts",';
const HISTORICAL_RECEIPTS = [
 {path:"docs/reports/engineering/2026-11-14-69171-candidate/SAFE-TESTS-AND-TYPECHECK-RECEIPT.json",sha256:"e61ade6d46934d2f30539d114c3a21c9f5c09676f7938291413e7750b0cbdbcd",references:[{line:579,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-09-phone-invitation-qr/integration-safe-before-r17-fix-NOT-PASS.txt",sha256:"d2e59d1d7882fca79f7b853fe21e83b453cc3fae1149abaa66bf19db4efdcef3",references:[{line:746,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (128.039125ms)"},{line:793,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.1655ms)"}]},
 {path:"docs/reports/engineering/2026-11-09-phone-invitation-qr/integration-safe-coding-timeout-NOT-PASS.txt",sha256:"cc56d33d66ab09e0143428af60ff10106696197a9c3e2527772ecaeefdf9b03e",references:[{line:746,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (114.088958ms)"},{line:793,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.278292ms)"}]},

 {path:"docs/reports/engineering/2026-11-07-windows-preview-correction/safe-run.json",sha256:"96c9e518586774e264ff1edcffe8bd0e774785788478a5adbe2e700fd6418862",references:[{line:531,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-07-windows-preview-correction/safe.stdout.txt",sha256:"2f0bb4097d272271643c7c227ec5ae75c902de863c013f6653e4e1f4eb5d9d42",references:[{line:702,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (131.637125ms)"},{line:749,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.477167ms)"}]},
 {path:"docs/reports/engineering/2026-11-06-cross-app-send-refresh/evidence/initial-safe/run.json",sha256:"9cd21ee7289fda84369a744e94a4ff3d455f1bc1deab654bc96eef64e7b2a134",references:[{line:531,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-06-cross-app-send-refresh/evidence/initial-safe/safe-tests.stdout.log",sha256:"cc033f45749531b182e44c4373a8b669eb40e481ccbfcf20e62b45f0b1dc773b",references:[{line:690,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (91.781834ms)"},{line:737,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.149041ms)"}]},
 {path:"docs/reports/engineering/2026-11-05-imagine-navigation-correction/runs/combined-safe-final/run.json",sha256:"39011094853dfa8973aa97d856aead341a24f0119709bc69c9c799fc292e698d",references:[{line:491,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-05-imagine-navigation-correction/runs/combined-safe-initial/run.json",sha256:"12f855f9cc540143bc416ee9a6b170e6e2d8d07efad1483c95e5f2835b387690",references:[{line:491,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-05-p3-contract-freeze/evidence/p3-custody-combined-safe/run.json",sha256:"b1080d67043bdcf1521cd577012b1c608011fb6eef5755491b0594524ea478d7",references:[{line:515,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-05-p3-contract-freeze/evidence/p3-custody-combined-safe/safe-tests.stdout.log",sha256:"02a4b68dfa54195cef2024d10dcad5953217e279cd7c7d93d8be0524063eac2a",references:[{line:629,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (640.078459ms)"},{line:676,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.191292ms)"}]},
 {path:"docs/reports/engineering/2026-11-05-p3-contract-freeze/evidence/p3-custody-test-delta/4b088897169e/run.json",sha256:"73f5422a07b06a15531fa946bd2075611680b0372fe2cd59f9f6af0308a417ab",references:[{line:515,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-05-p3-contract-freeze/evidence/p3-custody-test-delta/4b088897169e/safe-tests.stdout.log",sha256:"507b6c6299da8e3f2fbf28a7050295cab8b65aa9e29ea44876a5a19c15aadb29",references:[{line:627,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (593.74875ms)"},{line:676,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.287708ms)"}]}
,
 {"path":"docs/reports/engineering/2026-11-07-mobile-enrollment/evidence/full-safe/run.json","sha256":"ccfc368b99ce08f2a2d542f732368f1c0cc07ab6298d5fab037e14010822117e","references":[{line:537,text:historicalReference}]},
 {"path":"docs/reports/engineering/2026-11-07-mobile-enrollment/evidence/full-safe/safe-tests.stdout.txt","sha256":"82118640ca07dc476d52f971291b92939c797fb2e13c4a3aeefdbbb072ff11f0","references":[{"line":703,"text":"\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (74.272375ms)"},{"line":750,"text":"\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.138209ms)"}]}
,
 {path:"docs/reports/engineering/2026-11-07-mobile-invitation/first-safe-run.json",sha256:"056ebae6b5b55c99b540180db85d91d1a1dcd32290aea26fc923b34f3fccea9d",references:[{line:543,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-07-mobile-invitation/first-safe-safe-tests.stdout.log",sha256:"07cbc12a1e15034d5d69f1049dad005675a9bdf2a0682e723745ba13d96ecc60",references:[{line:721,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (122.536541ms)"},{line:768,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.158292ms)"}]},
 {path:"docs/reports/engineering/2026-11-07-mobile-invitation/mobile-invitation-client-catalog-20261107.log",sha256:"772125b7b463094c7f0716dfff1e36cb59c1284e24a2157466b5c3e3135ea858",references:[{line:23,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (33.774458ms)"}]},
 {path:"docs/reports/engineering/2026-11-07-mobile-invitation/mobile-invitation-safe-20261107.log",sha256:"206debf34ad6e08fd578e70af4864950c08f65ac86ff26adac9a92036d084c5e",references:[{line:725,text:"✔ Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (122.536541ms)"},{line:772,text:"✔ rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.158292ms)"}]},
 {path:"docs/reports/engineering/2026-11-07-mobile-invitation/safe-final-run.json",sha256:"bd6a03224f04431ac8b5c6138e05ce2710cec1b782f1087ddbaa9df100e4df9a",references:[{line:543,text:historicalReference}]},
{"path": "docs/reports/engineering/2026-11-08-stale-session-presentation/safe-final-output.txt", "sha256": "e66acf6043623ad89253cd9a2c84881e11117d5ff62310ee5aa02fb86dc67008", "references": [{"line": 732, "text": "\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (38.094042ms)"}, {"line": 779, "text": "\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.256041ms)"}]},
{"path": "docs/reports/engineering/2026-11-08-stale-session-presentation/safe-final/run.json", "sha256": "a5dd2c720534c2d7dfa18d7aaa9af85056991fd09accbb1da1de22c66bf27bce", "references": [{line:543,text:historicalReference}]},
{"path": "docs/reports/engineering/2026-11-08-stale-session-presentation/safe-initial-NOT-PASS.txt", "sha256": "1f3b5a53ac0c7c784f1ca60ab1f983000cf2ff129645e352b56c579aae2f167d", "references": [{"line": 732, "text": "\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (76.457666ms)"}, {"line": 779, "text": "\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.068583ms)"}]},
 {path:"docs/reports/engineering/2026-11-08-windows-layout-correction/nov9-final-safe-output.txt",sha256:"537e46b27bf9059eab994cd2b16651731132949687dc7f9b5a55469e8bad1923",references:[{line:739,text:"\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (68.499375ms)"},{line:786,text:"\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.133ms)"}]},
 {path:"docs/reports/engineering/2026-11-08-windows-layout-correction/nov9-final-safe/run.json",sha256:"760030079ba3821f193173f335633bbc3fda87d17ebab71a16e53c3a37d89787",references:[{line:543,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-08-windows-layout-correction/nov9-final-safe/safe-tests.stdout.log",sha256:"d98144e4ccbc9368570635818c9fa13049ffbba9d3fcfa40482a13987d86ab84",references:[{line:735,text:"\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (68.499375ms)"},{line:782,text:"\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.133ms)"}]},
 {path:"docs/reports/engineering/2026-11-08-windows-layout-correction/nov9-safe-run.json",sha256:"6c0245c9c28212cfe66e824f94d4c8ae00656da538d5aafc59f9f049f511eaff",references:[{line:543,text:historicalReference}]},
 {path:"docs/reports/engineering/2026-11-08-windows-layout-correction/nov9-safe.txt",sha256:"ec7d8f2ff1956acc1506af3ec6408d1fc6749939934d849269b795dc01a3772f",references:[{line:739,text:"\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (36.746209ms)"},{line:786,text:"\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.133417ms)"}]},
 {path:"docs/reports/engineering/2026-11-08-windows-layout-correction/safe-sandbox-NOT-PASS.txt",sha256:"8bcd5fd7bd7e3a5ffbad8c1f5aa2c7c3a19e2c35a1bbbd77091622ad7af4cb80",references:[{line:738,text:"\u2714 Ruling 20: no "+LEGACY+" principal in client src/ or personal/ files (61.038167ms)"},{line:785,text:"\u2714 rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from "+LEGACY+" or management) (0.127792ms)"}]}
] as const;
type HistoricalReceipt={path:string;bytes:Buffer|null;regular:boolean};
const referenceKey=(hit:Hit)=>JSON.stringify([hit.path,hit.line,hit.text]);
function historicalReceiptReferences(records:HistoricalReceipt[]):Set<string>{
 const references=new Set<string>();
 assert.equal(records.length,HISTORICAL_RECEIPTS.length,'all fixed historical receipts are required');
 for(const expected of HISTORICAL_RECEIPTS){
  const matches=records.filter(record=>record.path===expected.path);
  assert.equal(matches.length,1,'one exact historical receipt path is required: '+expected.path);
  const record=matches[0];
  assert.ok(record.regular&&record.bytes,'historical receipt must be a readable regular file: '+expected.path);
  assert.equal(createHash('sha256').update(record.bytes).digest('hex'),expected.sha256,'historical receipt bytes changed: '+expected.path);
  const hits=scanTexts([[record.path,record.bytes.toString('utf8')]]);
  assert.deepEqual(hits,expected.references.map(reference=>({path:expected.path,...reference})),'only the fixed test references are evidence');
  for(const hit of hits)references.add(referenceKey(hit));
 }
 return references;
}
// Validate the intentional ZIP layout independently of the private checkout.
// No archived match is exempted in a public package. Checkouts still require every original receipt.
const {readPublicGuardFiles}=await import(new URL('../scripts/repository-privacy.mjs',import.meta.url).href) as {
 readPublicGuardFiles:(root:string)=>Promise<Array<[string,Buffer]>|null>;
};
const packagedFiles=await readPublicGuardFiles(ROOT);
const privateEvidenceOnly=packagedFiles?{skip:'Original private receipts are excluded from the source ZIP. Historical integrity is unqualified here.'}:{};
async function repoTexts():Promise<{texts:Array<[string,string]>;receipts:HistoricalReceipt[]}>{const out:Array<[string,string]>=[],receipts:HistoricalReceipt[]=[];
 const packaged=packagedFiles && new Map(packagedFiles);
 const names=packaged?packaged.keys():execFileSync('git',['ls-files','-z'],{cwd:ROOT,maxBuffer:64*1024*1024}).toString().split('\0').filter(Boolean);
 for(const f of names){
  const b=packaged?(packaged.get(f)??null):await fs.readFile(path.join(ROOT,f)).catch(()=>null);
  if(HISTORICAL_RECEIPTS.some(record=>record.path===f)){
   const stat=await fs.lstat(path.join(ROOT,f)).catch(()=>null);
   receipts.push({path:f,bytes:b,regular:stat?.isFile()===true});
  }
  if(!b||b.includes(0))continue;
  // The allowlist's own path column names allowlisted files (e.g. a guard file whose name holds the words); its rows are
  // validated by parseAllowlist (reasons may not match), so only its comment lines and reason columns are scanned here.
  const text=b.toString('utf8');out.push([f,f===ALLOWLIST?text.split('\n').map(l=>l.startsWith('#')?l:l.split('\t').slice(3).join('\t')).join('\n'):text]);}
 return {texts:out,receipts};}

test('ruling 16 guard (whole repo): every case-insensitive hit in every tracked file has a reasoned allowlist entry, and no entry is stale', async()=>{
 const entries=parseAllowlist(await fs.readFile(path.join(ROOT,ALLOWLIST),'utf8')),{texts,receipts}=await repoTexts();
 if(packagedFiles) assert.equal(receipts.length,0,'private receipts are forbidden in a source package');
 const evidence=packagedFiles?new Set<string>():historicalReceiptReferences(receipts),hits=scanTexts(texts).filter(hit=>!evidence.has(referenceKey(hit)));
 const {unexplained,stale}=compare(hits,entries);
 assert.deepEqual(unexplained,[],'unexplained legacy-id hits (add a reasoned allowlist entry or remove the text)');
 assert.deepEqual(stale,[],'stale allowlist entries (the line changed or is gone)');
});

test('ruling 16 guard (historical evidence): exact immutable receipts only; missing, duplicate, unreadable or mutated originals refuse',privateEvidenceOnly,async()=>{
 const records:HistoricalReceipt[]=await Promise.all(HISTORICAL_RECEIPTS.map(async record=>({path:record.path,bytes:await fs.readFile(path.join(ROOT,record.path)),regular:true})));
 const evidence=historicalReceiptReferences(records);
 assert.equal(evidence.size,44);
 for(const index of records.keys()){
  const text=records[index].bytes!.toString('utf8'),reference=HISTORICAL_RECEIPTS[index].references[0].text;
  const changed=(bytes:Buffer|null,regular=true)=>records.map((record,i)=>i===index?{...record,bytes,regular}:record);
  for(const bytes of [
   Buffer.from(text+'\n'), // even an unrelated byte change refuses
   Buffer.from(text.replace(reference,'')), // removing the match must not turn the guard green
   Buffer.from(text.replace(reference,reference+' changed')),
   Buffer.from(text.replace(reference,reference+'\n'+reference)),
   Buffer.from(text+'\n'+LEGACY),
   Buffer.concat([records[index].bytes!,Buffer.from([0])]), // cannot disappear through the binary-file skip
  ])assert.throws(()=>historicalReceiptReferences(changed(bytes)),/bytes changed/);
  assert.throws(()=>historicalReceiptReferences(changed(null)),/readable regular file/);
  assert.throws(()=>historicalReceiptReferences(changed(records[index].bytes,false)),/readable regular file/);
  assert.throws(()=>historicalReceiptReferences(records.filter((_,i)=>i!==index)),/all fixed historical receipts/);
 }
 assert.throws(()=>historicalReceiptReferences([...records,records[0]]),/all fixed historical receipts/);
 assert.throws(()=>historicalReceiptReferences([records[0],records[0],...records.slice(2)]),/one exact historical receipt path/);
 assert.throws(()=>historicalReceiptReferences([{...records[0],path:'docs/copied-receipt.json'},...records.slice(1)]),/one exact historical receipt path/);
});

test('ruling 16 guard (historical evidence): foreign copies and new literals stay subject to the unchanged whole-repo scan',privateEvidenceOnly,async()=>{
 const records:HistoricalReceipt[]=await Promise.all(HISTORICAL_RECEIPTS.map(async record=>({path:record.path,bytes:await fs.readFile(path.join(ROOT,record.path)),regular:true})));
 const evidence=historicalReceiptReferences(records),base:Array<[string,string]>=records.map(record=>[record.path,record.bytes!.toString('utf8')]);
 const unexplained=(files:Array<[string,string]>)=>compare(scanTexts(files).filter(hit=>!evidence.has(referenceKey(hit))),[]).unexplained;
 assert.deepEqual(unexplained(base),[]);
 for(const [index,record]of records.entries()){
  const expected=HISTORICAL_RECEIPTS[index];
  for(const foreign of ['docs/copied-receipt.json','server/new.ts','client/new.test.ts']){
   assert.deepEqual(unexplained([...base,[foreign,base[index][1]]]),expected.references.map(reference=>foreign+':'+reference.line),'a different path never acquires evidence status');
   assert.deepEqual(unexplained([...base,[foreign,LEGACY]]),[foreign+':1'],'new literal remains forbidden');
  }
  const reference=expected.references[0];
  assert.deepEqual(unexplained([[record.path,reference.text]]),[record.path+':1'],'the same text at another line is not the classified reference');
  const otherLine=base[index][1].split('\n');otherLine[reference.line-1]='const value="'+LEGACY+'";';
  assert.deepEqual(unexplained([[record.path,otherLine.join('\n')]]),[record.path+':'+reference.line],'classification also pins exact text');
 }
});

test('ruling 16 guard (whole repo, negative): an injected hit, a display-name variant and a dropped entry are all caught', ()=>{
 const base:Array<[string,string]>=[['client/a.ts','const ok=1;\nconst id="'+LEGACY+'";']],entries:Entry[]=[{path:'client/a.ts',line:2,sha:sha12('const id="'+LEGACY+'";'),reason:'synthetic reason for the negative test'}];
 assert.deepEqual(compare(scanTexts(base),entries),{unexplained:[],stale:[]});
 const variant=['Owner','Personal'].join(' ')+' — remote';
 assert.deepEqual(compare(scanTexts([...base,['personal/b.ts',`label('${variant}')`]]),entries).unexplained,['personal/b.ts:1'],'case-insensitive display-name variant');
 assert.deepEqual(compare(scanTexts([[base[0][0],base[0][1].replace('const ok=1;',"const two='"+LEGACY.toUpperCase()+"';")]]),entries).unexplained,['client/a.ts:1'],'a second copy is not covered by one entry');
 assert.deepEqual(compare(scanTexts([['client/a.ts','const ok=1;']]),entries).stale,['client/a.ts:2'],'a removed line leaves a stale entry');
 for(const v of [['OWNER','PERSONAL'].join('_'),'owner'+'Personal',['Owner','Personal'].join('-')])assert.deepEqual(compare(scanTexts([...base,['src/c.ts',`const x='${v}';`]]),entries).unexplained,['src/c.ts:1'],'separator variant '+v.length);
 assert.throws(()=>parseAllowlist('client/a.test.ts\t2\t'+sha12('x')+'\tmentions '+LEGACY+' in the reason'),/literal/);
 assert.throws(()=>parseAllowlist('docs/a.md\t2\t'+sha12('x')+'\ta reasoned non-test row'),/only guard tests/);
 assert.throws(()=>parseAllowlist('server/a.ts\t2\t'+sha12('x')+'\ta reasoned non-test row'),/only guard tests/);
 assert.throws(()=>parseAllowlist('client/a.test.ts\t2\t'+sha12('x')+'\tmentions '+'owner'+'Personal'+' in the reason'),/literal/);
 assert.throws(()=>parseAllowlist('client/a.test.ts\t2\t'+sha12('x')+'\tnegative input: an unlabelled reason row'),/starts with its label/);
 assert.equal(parseAllowlist('client/a.test.ts\t2\t'+sha12('x')+'\tnegative-input test (asserts refusal): test "t" asserts x is refused').length,1);
 assert.equal(parseAllowlist('client/a.test.ts\t2\t'+sha12('x')+'\tguard test: test "t" asserts hits deepEqual []').length,1);
});

// ---- Ruling 21: no content-layout foundation slot ----
const LAYOUT_FILES=['shared/contracts/contentLayout.json','server/contentLayout.ts','scripts/content_layout.py','server/contentPartition.ts','server/registeredProvisioning.ts','scripts/personal_provision.py'];
const keysDeep=(v:unknown):string[]=>v&&typeof v==='object'?Object.entries(v as Record<string,unknown>).flatMap(([k,x])=>[k,...keysDeep(x)]):[];
export function slotHits(files:Map<string,string>):string[]{const hits:string[]=[];
 const contract=JSON.parse(files.get(LAYOUT_FILES[0])!);for(const k of keysDeep(contract))if(['principal','relativePath','partitionId','foundation'].includes(k))hits.push(`${LAYOUT_FILES[0]}: key ${k}`);
 for(const f of LAYOUT_FILES){const raw=files.get(f)!,src=f.endsWith('.py')?raw.replace(/#.*$/gm,''):f.endsWith('.json')?raw:code(raw);
  src.split('\n').forEach((l,i)=>{if(PATTERN.test(l)||/personal\/owner|['"]owner['"]\s*:\s*/i.test(l))hits.push(`${f}:${i+1}`);});}
 return hits;}
const layoutFiles=async(root:string)=>new Map(await Promise.all(LAYOUT_FILES.map(async f=>[f,await fs.readFile(path.join(root,f),'utf8')] as [string,string])));

test('ruling 21 guard (source): the layout contract, readers and provisioning carry no foundation slot; a temporary copy with the slot put back is caught', async t=>{
 assert.deepEqual(slotHits(await layoutFiles(ROOT)),[],'the content foundation slot is back');
 const dir=await mkdtemp(path.join(tmpdir(),'zeroos-ruling21-guard-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const f of LAYOUT_FILES){await fs.mkdir(path.join(dir,path.dirname(f)),{recursive:true});await fs.copyFile(path.join(ROOT,f),path.join(dir,f));}
 const contract=JSON.parse(await fs.readFile(path.join(dir,LAYOUT_FILES[0]),'utf8'));contract.foundationPartition={principal:LEGACY,relativePath:'personal/'+LEGACY};
 await fs.writeFile(path.join(dir,LAYOUT_FILES[0]),JSON.stringify(contract,null,2));
 const reader=await fs.readFile(path.join(dir,'server/contentLayout.ts'),'utf8');await fs.writeFile(path.join(dir,'server/contentLayout.ts'),reader+"\nconst slot=path.join(root,'personal','"+LEGACY+"');\n");
 const hits=slotHits(await layoutFiles(dir));
 assert.ok(hits.some(h=>h.startsWith(LAYOUT_FILES[0]+': key principal')),'contract slot key caught');assert.ok(hits.some(h=>h.startsWith('server/contentLayout.ts:')),'reader slot path caught');
});

test('ruling 21 guard (runtime): a fresh install reads with an empty Personal parent and zero partitions; a descriptor or folder carrying the slot is refused', async t=>{
 const top=await mkdtemp(path.join(tmpdir(),'zeroos-ruling21-fresh-'));t.after(()=>rm(top,{recursive:true,force:true}));const root=path.join(top,'root');await fs.mkdir(root);
 await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:new Date().toISOString()}));await fs.writeFile(path.join(root,'.zeroos-root'),'');
 const store=await initializeIdentityStore(path.join(root,'identity'));await fs.mkdir(path.join(root,'personal'));
 const descriptor=(partitions:unknown[])=>fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions}));
 await descriptor([]);const fresh=readContentLayout(root,2);assert.equal(fresh.partitions?.length,0,'fresh install: no partitions');assert.equal(fresh.descriptorVersion,1);
 assert.deepEqual(await fs.readdir(path.join(root,'personal')),[],'fresh install: the Personal parent is empty');
 const partitionId='00000000-0000-4000-8000-000000000001',slot=path.join(root,'personal',LEGACY);await fs.mkdir(path.join(slot,'conversations'),{recursive:true});await fs.mkdir(path.join(slot,'projects'));
 await fs.writeFile(path.join(slot,'partition.json'),JSON.stringify({version:1,kind:'zeroos-content-partition',principal:LEGACY,storeId:store.storeId,partitionId}));
 assert.throws(()=>readContentLayout(root,2),'a stray slot folder under an empty descriptor is refused');
 await descriptor([{principal:LEGACY,relativePath:'personal/'+LEGACY,partitionId,profile:'personal-text-projects-v1'}]);
 assert.throws(()=>readContentLayout(root,2),'a descriptor naming the slot is refused');
});
