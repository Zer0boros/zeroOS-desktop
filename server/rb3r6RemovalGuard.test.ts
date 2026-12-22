// rb3-r6 B9 removal guard (Auditor Check 16): the retired personal principal, its legacy constant, the removed
// management setup, the removed preview controls and the removed host users-access actions must not come back.
// Source: every tracked non-test file under server/, shared/ and scripts/ (comments included, case-insensitive).
// Runtime: the management marker parser, a fresh registered store and the host users-access handler.
// The retired words are assembled from parts so this guard never needs an allowlist row of its own.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import * as principals from '../shared/contracts/registeredPrincipals.js';
import * as management from '../shared/contracts/personalManagement.js';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const j=(...p:string[])=>p.join('');
const RETIRED_ID=['owner','personal'].join('-');
const LEGACY_CONST=j('LEGACY','_PERSONAL','_ID');
const REMOVED_ACTIONS=['invite','block','unblock','cancel','accept','recover','reset'].map(a=>j('super','-',a)).concat(['recover']);
// One rule per removed item. createConversationOwner(scope) is the conversation-ownership API, not the retired id.
export const RULES:Array<{name:string;re:RegExp;strip?:RegExp}>=[
 {name:'retired personal principal',re:new RegExp(j('owner','.?','personal'),'i'),strip:/createConversationOwner\(/g},
 {name:'legacy principal constant',re:new RegExp(LEGACY_CONST)},
 {name:'removed management setup',re:new RegExp(j('owner','-management|owner','Management'),'i')},
 {name:'removed preview controls',re:new RegExp(j('personalPreview','Controls|contracts/personal','Preview\\b'),'i')},
 {name:'removed second-Super actions',re:new RegExp(j('owner','-super|owner','Super|super-(invite|block|unblock|cancel|accept|recover|reset)\\b'),'i')},
];
const isTest=(f:string)=>/\.test\.[cm]?[jt]sx?$|\.test\.py$/.test(f);
const ALLOWLIST='server/ruling16Guard.allowlist.txt';
export function scan(files:Array<[string,string]>){const hits:string[]=[];for(const [f,text] of files)text.split('\n').forEach((l,i)=>{for(const r of RULES){const s=r.strip?l.replace(r.strip,''):l;if(r.re.test(s))hits.push(`${f}:${i+1} ${r.name}`);}});return hits;}
const {readPublicGuardFiles}=await import(new URL('../scripts/repository-privacy.mjs',import.meta.url).href) as {
 readPublicGuardFiles:(root:string)=>Promise<Array<[string,Buffer]>|null>;
};
const packagedFiles=await readPublicGuardFiles(ROOT);
async function productTexts():Promise<Array<[string,string]>>{
 if(packagedFiles)return packagedFiles
   .filter(([f,b])=>/^(server|shared|scripts)\//.test(f)&&!isTest(f)&&f!==ALLOWLIST&&!b.includes(0))
   .map(([f,b])=>[f,b.toString('utf8')]);
 const files=execFileSync('git',['ls-files','-z','--','server','shared','scripts'],{cwd:ROOT}).toString('utf8').split('\0').filter(f=>f&&!isTest(f)&&f!==ALLOWLIST);
 const out:Array<[string,string]>=[];for(const f of files){let b:Buffer;try{b=await fs.readFile(path.join(ROOT,f));}catch{continue;}if(b.includes(0))continue;out.push([f,b.toString('utf8')]);}return out;
}

test('B9 source: no tracked non-test file in server/, shared/ or scripts/ names a removed item (comments included)',async()=>{
 const texts=await productTexts();assert.ok(texts.length>200,'scanned the real tree');
 assert.deepEqual(scan(texts),[]);
});
test('B9 source: the removed modules stay deleted and the host users-access contract has no removed action',async()=>{
 for(const f of ['server/personalPreviewControls.ts','shared/contracts/personalPreview.ts'])await assert.rejects(fs.access(path.join(ROOT,f)),f);
 const contract=await fs.readFile(path.join(ROOT,'shared/contracts/hostUsersAccess.ts'),'utf8');
 for(const a of REMOVED_ACTIONS)assert.equal(contract.includes(`'${a}'`),false,a);
 await fs.access(path.join(ROOT,'server/personalPreview.ts'));// kept: personal-preview.json loader/validator
});
test('B9 self-test: each rule fires on its removed item and the scanner reports it',()=>{
 const samples=[RETIRED_ID,j('Owner',' Personal'),LEGACY_CONST,j('owner','-management'),j('configureOwner','Management'),j('personalPreview','Controls'),j('contracts/personal','Preview.js'),j('super','-invite'),j('owner','-super')];
 for(const s of samples)assert.equal(scan([['x.ts',`const v='${s}';`]]).length>=1,true,s);
 assert.deepEqual(scan([['x.ts','await createConversationOwner(personal)']]),[],'ownership API is not the retired id');
 assert.deepEqual(scan([['x.ts','loadPersonalPreview(); validatePersonalPreview();']]),[],'kept preview loader is not flagged');
});
test('B9 runtime: the shared contracts neither export nor accept the retired principal',()=>{
 assert.equal(LEGACY_CONST in principals,false,'no legacy constant export');
 assert.equal(principals.isPersonalPrincipal(RETIRED_ID),false);assert.equal(principals.isRegisteredPrincipal(RETIRED_ID),false);
 assert.deepEqual(management.parseManagementMarker({version:1,state:'inactive'}),{version:1,state:'inactive'});
 assert.equal(Object.hasOwn(management.MANAGEMENT_MARKER,'principal'),false,'the marker requires no principal');
 assert.throws(()=>management.parseManagementMarker({version:1,principal:RETIRED_ID,state:'inactive'}),'the parser refuses the retired marker shape');
});
test('B9 runtime: a fresh registered store has no retired row or principal, and host users-access refuses every removed action',async t=>{
 const f=await registeredAdmissionFixture(t);
 const snap=f.identity.snapshot()!;assert.equal(snap.accounts.some(a=>(a.id as string)===RETIRED_ID),false);
 const disk=await fs.readFile(path.join(f.root,'identity','store.json'),'utf8');
 assert.equal(disk.includes(RETIRED_ID),false,'no retired id on disk');assert.equal(disk.includes(j('"princ','ipal"')),false,'the fresh store requires no principal field');
 const stored=JSON.parse(disk) as {management?:unknown};if(stored.management!==undefined)assert.deepEqual(management.parseManagementMarker(stored.management),management.MANAGEMENT_MARKER);
 for(const action of REMOVED_ACTIONS)for(const extra of [{},{targetId:f.accounts[0].id},{invitationId:'x'}])
  await assert.rejects(f.identity.hostManage(f.admin,{action,...extra} as never,f.binding),`${action} ${JSON.stringify(extra)}`);
});

// ---- rb3-r6 B9b (Code Reviewer PREREVIEW item 7): per-blocker source guards, the marker shape and a visible-copy guard. ----
const read=(f:string)=>fs.readFile(path.join(ROOT,f),'utf8');
test('B9b B2 source: identity has no management-setup handlers and the setup contract stays deleted',async()=>{
 for(const f of [j('shared/contracts/owner','ManagementSetup.ts'),j('server/owner','Management.ts'),j('server/owner','ManagementSetup.ts')])await assert.rejects(fs.access(path.join(ROOT,f)),f);
 const re=new RegExp(j('owner','ManagementSetup|configureOwner','Management|owner','-management'),'i');
 for(const f of ['server/identity.ts','server/routes/identity.ts'])assert.equal(re.test(await read(f)),false,f);
});
test('B9b B3 source: preview controls stay deleted and createIdentityRouteHandler takes exactly (runtime, binding, stopped)',async()=>{
 for(const f of [j('server/personalPreview','Controls.ts'),j('shared/contracts/personal','Preview.ts')])await assert.rejects(fs.access(path.join(ROOT,f)),f);
 const src=await read('server/routes/identity.ts'),m=/^export function createIdentityRouteHandler\((.*)\)\s*\{\s*$/m.exec(src);
 assert.ok(m,'handler signature found');
 const params=m![1]!.split(/,\s*(?=[A-Za-z_]\w*\??:)/).map(p=>p.trim().split(/[?:]/)[0]);
 assert.deepEqual(params,['runtime','binding','stopped'],'arity 3: no preview-controls parameter');
 const {createIdentityRouteHandler}=await import('./routes/identity.js');assert.equal(createIdentityRouteHandler.length,3);
});
test('B9b B4 source: the host users-access action union has no second-Super or recover member',async()=>{
 const src=(await read('shared/contracts/hostUsersAccess.ts')).split('\n').filter(l=>!l.trim().startsWith('//')).join('\n'),union=/export type HostUsersAccessAction=([\s\S]*?\});/.exec(src);
 assert.ok(union,'union found');
 const members=[...union![1]!.matchAll(/action:((?:'[^']+'\|?)+)/g)].flatMap(m=>m[1]!.split('|').map(s=>s.replaceAll("'",'')));
 assert.ok(members.includes('invite')&&members.includes('block')&&members.includes('disconnect-all'),'the whole union was parsed');
 assert.deepEqual(members.filter(a=>/^super-|^recover$|owner/i.test(a)),[]);
});
test('B9b marker shape: exactly {version:1,state:inactive}; every other shape, including the pre-r6 principal shape, is refused',()=>{
 assert.deepEqual(Object.keys(management.MANAGEMENT_MARKER).sort(),['state','version']);
 assert.deepEqual({...management.MANAGEMENT_MARKER},{version:1,state:'inactive'});
 for(const bad of [{version:1,principal:RETIRED_ID,state:'inactive'},{version:1,principal:'x',state:'inactive'},{version:2,state:'inactive'},{version:1,state:'active'},{version:1},{state:'inactive'},{version:1,state:'inactive',extra:1},null,[],'inactive'])
  assert.throws(()=>management.parseManagementMarker(bad),JSON.stringify(bad));
});

/** Visible copy: single-line string and template literals in tracked non-test server/ and shared/ TypeScript. Comments are skipped.
 * A literal is copy when it is prose (contains whitespace); prose must not use owner as a role word (case-insensitive). A one-token
 * literal is an identifier or wire code (owner_request, OWNER_REOPEN_REQUIRED, owner-disabled) and is flagged only in Title case
 * ('Owner', the retired account template). The internal principal 'local-owner' is removed before matching, byte for byte.
 * Every exemption lives here, with its reason; none goes into the ruling 16 allowlist. */
export const COPY_EXEMPTIONS:Array<{file:string;text:string;why:string}>=[
 {file:'server/agentSessions.ts',text:'changed outside its owner',why:'ownership: the Runtime store generation owner, not a person'},
 {file:'server/assets.ts',text:'unsupported owner data',why:'ownership: asset-history owner field, internal refusal'},
 {file:'server/codingAgent.ts',text:'has no live owner',why:'ownership: the live save process, not a person'},
 {file:'server/codingWorkspaceForms.ts',text:j('Own','er confirmed verified current files'),why:'STORED value: WorkspaceRecoveryDecision.reason (parsed exactly); kept, listed for the next build'},
 {file:'server/codingWorkspaceForms.ts',text:j('Own','er kept workspace isolated'),why:'STORED value: WorkspaceRecoveryDecision.reason (parsed exactly); kept, listed for the next build'},
 {file:'server/codingWorkspaceRecovery.ts',text:j('Own','er confirmed verified current files'),why:'writer of the same STORED reason value'},
 {file:'server/codingWorkspaceRecovery.ts',text:j('Own','er kept workspace isolated'),why:'writer of the same STORED reason value'},
 {file:'server/offlineRootTransition.ts',text:'the effect owner',why:'ownership: the confirmed effect that owns the transition'},
 {file:'server/routes/codingProductRecovery.ts',text:'existing recovery owner',why:'ownership: the recovery process that owns the CHECK incident'},
 {file:'server/routes/identity.ts',text:'configuration owner unavailable',why:'ownership: the stopped-host configuration lock owner'},
 {file:'server/semanticExecution.ts',text:'differ from owner approval',why:'ownership: the approval record that owns the semantic assets'},
 {file:'server/supervisor.ts',text:'already has a lifecycle owner',why:'ownership: the private-access lifecycle holder'},
];
/** r6 v4 B5 (Auditor pre-check): literals are read from the whole file text, not line by line, so a continuation line of a
 * multi-line template literal (codingCallerPrompt.ts:14 was one) is scanned like any other copy. Comments (// and block) are
 * skipped outside literals; ${...} expressions are walked as code, so literals nested in them are scanned too. A regex literal
 * is skipped when '/' follows an operator or an opening bracket (the usual JS rule), so a quote inside a regex is not copy.
 * Each literal carries the 1-based line where it starts; hits report the line where the match itself falls. */
export type Literal={text:string;line:number;start?:number;end?:number};
export function literals(src:string):Literal[]{
 const out:Literal[]=[],breaks:number[]=[];for(let k=0;k<src.length;k++)if(src[k]==='\n')breaks.push(k);
 const lineOf=(at:number)=>{let lo=0,hi=breaks.length;while(lo<hi){const mid=(lo+hi)>>1;if(breaks[mid]!<at)lo=mid+1;else hi=mid;}return lo+1;};
 let i=0,prev='';
 const quoted=(q:string)=>{const start=i;i++;while(i<src.length&&src[i]!==q&&src[i]!=='\n'){if(src[i]==='\\')i++;i++;}i++;out.push({text:src.slice(start,i),line:lineOf(start),start,end:i});};
 const template=()=>{const start=i;i++;
  while(i<src.length&&src[i]!=='`'){if(src[i]==='\\'){i+=2;continue;}if(src[i]==='$'&&src[i+1]==='{'){i+=2;code(true);continue;}i++;}
  i++;out.push({text:src.slice(start,i),line:lineOf(start),start,end:i});
 };
 const regexAllowed=()=>prev===''||/[(,=:[!&|?{};+\-*%<>~^]/.test(prev)||/\b(?:return|typeof|case|in|of|void|delete|throw|new|yield|await)$/.test(src.slice(Math.max(0,i-8),i).trimEnd());
 function code(inExpr=false){let depth=0;
  while(i<src.length){const c=src[i]!,d=src[i+1];
   if(c==='/'&&d==='/'){while(i<src.length&&src[i]!=='\n')i++;continue;}
   if(c==='/'&&d==='*'){const e=src.indexOf('*/',i+2);i=e<0?src.length:e+2;continue;}
   if(c==="'"||c==='"'){quoted(c);prev='a';continue;}
   if(c==='`'){template();prev='a';continue;}
   if(c==='/'&&regexAllowed()){let k=i+1,cls=false;while(k<src.length&&src[k]!=='\n'){const x=src[k];if(x==='\\'){k+=2;continue;}if(x==='[')cls=true;else if(x===']')cls=false;else if(x==='/'&&!cls)break;k++;}i=k+1;prev='a';continue;}
   if(c==='{')depth++;
   if(c==='}'){if(inExpr&&depth===0){i++;return;}depth--;}
   if(!/\s/.test(c))prev=/[\w$)\].]/.test(c)?'a':c;
   i++;
  }
 }
 code();return out;
}
const lineAt=(l:Literal,index:number)=>l.line+(l.text.slice(0,Math.max(0,index)).match(/\n/g)?.length??0);
export function copyHits(files:Array<[string,string]>,exemptions=COPY_EXEMPTIONS){
 const hits:string[]=[],used=new Set<number>();
 for(const [f,text] of files)for(const lit of literals(text)){
  const s=lit.text.replaceAll('local-owner','').replace(/\$\{[^}]*\}/g,'');
  const m=/\s/.test(s.slice(1,-1))?/\bowner(?:'s|s)?\b/i.exec(s):/\bOwner\b/.exec(s);
  if(!m)continue;const k=exemptions.findIndex(e=>e.file===f&&s.includes(e.text));
  if(k>=0){used.add(k);continue;}
  const at=lineAt({text:s,line:lit.line},m.index),from=Math.max(0,m.index-40);
  hits.push(`${f}:${at} ${s.slice(from,from+80).replaceAll('\n',' ')}`);
 }
 return {hits,unused:exemptions.filter((_,k)=>!used.has(k)).map(e=>`${e.file}: ${e.text}`)};
}
async function copyTexts(){return (await productTexts()).filter(([f])=>/^(server|shared)\/.*\.tsx?$/.test(f)&&!/\.worker\.ts$|\.fixture\.ts$|Fixture\.ts$/.test(f));}
test('B9b visible copy: no server/shared string literal uses owner as a role word (only reasoned in-test exemptions)',async()=>{
 const texts=await copyTexts();assert.ok(texts.length>150,'scanned the real tree');
 const {hits,unused}=copyHits(texts);
 assert.deepEqual(hits,[],'owner as a role word in visible or model-facing copy');
 assert.deepEqual(unused,[],'every exemption still matches (no stale exemption)');
});
test('B9b visible copy self-test: role words fire, identifiers and the internal principal do not',()=>{
 const run=(src:string)=>copyHits([['server/x.ts',src]],[]).hits.length;
 assert.equal(run("const m='Answer the exact Owner request';"),1);
 assert.equal(run('const m=`the owner said ${x}`;'),1);
 assert.equal(run("const m=\"OWNER's view\";"),1);
 assert.equal(run("const t={template:'Owner'};"),1,'retired template value');
 assert.equal(run("const p='local-owner';"),0,'internal principal id stays byte for byte');
 assert.equal(run("const c='OWNER_REOPEN_REQUIRED',r='owner_request',d='owner-disabled';"),0,'identifiers and wire codes');
 assert.equal(run("const m='Release the hold on ${owner.displayName}';".replace("'",'`').replace(/'$/,'`')),0,'interpolated variable names are not copy');
 assert.equal(run("// the Owner request\n * Owner note"),0,'comments are not copy');
 assert.equal(run("const m='import ownership lost';"),0,'ownership is not the role word');
});
test('r6 v4 B5 copy guard: a role word on a continuation line of a multi-line template literal is found, at its own line',()=>{
 const hits=(src:string)=>copyHits([['server/x.ts',src]],[]).hits;
 const ow=j('Own','er');
 // The pre-v4 codingCallerPrompt.ts shape: the role word sits on line 3 of a template that opens on line 1.
 assert.deepEqual(hits(`export const f=\`Line one has no role word.\nLine two neither.\nACCESS proposes observed target identity; ${ow}/PE decides. Then more.\`;`).map(h=>h.split(' ')[0]),['server/x.ts:3']);
 assert.equal(hits(`const m=\`first\n  the ${ow.toLowerCase()} said \${x}\nlast\`;`).length,1,'lower case role word in a continuation line');
 assert.equal(hits(`const m=\`a \${cond?'x':\`nested\n${ow} text\`} b\`;`).length>=1,true,'a nested template inside an expression is scanned');
 assert.deepEqual(hits('const m=`first\\nthe Mac admin / Permission Engine decides.\\nlast`;'),[],'the v4 wording is clean');
 assert.deepEqual(hits(`/* a \` in a block comment\n ${ow} note */ const r=/[\`'"]/g; // \` ${ow}\nconst t='ok';`),[],'comments and a regex with quote characters do not open copy');
 assert.deepEqual(hits(`const a=b/2,c=d/3; const m=\`${ow} after a division\`;`).length,1,'division is not a regex; the template after it is still scanned');
});
test('r6 v4 B5 pin: the coding caller framing sent to the model has no owner role word and names the Mac admin / Permission Engine',async()=>{
 const src=await read('server/codingCallerPrompt.ts');
 assert.deepEqual(copyHits([['server/codingCallerPrompt.ts',src]],[]).hits,[],'source scan of the whole template body');
 const {callerProtocolFraming}=await import('./codingCallerPrompt.js');
 assert.equal(/\bowner\b/i.test(callerProtocolFraming),false,'runtime value of the framing');
 assert.ok(callerProtocolFraming.includes('ACCESS proposes observed target identity; the Mac admin / Permission Engine decides.'));
});
test('v4 C1/C4 self-tests ported from ae07c27 (mutants M9, M10), adapted to the whole-file tokenizer',()=>{
 const src=['export const framing = `First line of the protocol.',j('The Own','er decides; the session is local-','owner policy.`;'),''].join('\n');
 assert.deepEqual(copyHits([['server/x.ts',src]],[]).hits.map(h=>h.split(' ')[0]),['server/x.ts:2'],'role word in a multi-line template');
 assert.deepEqual(internalIdHits([['server/x.ts',src]]).map(h=>h.split(' ')[0]),['server/x.ts:2'],'internal id in a multi-line template');
 const lead=['const a=1;','// comment with a `tick','const t = `ok','  the owner said ${x}',j(' * Own','er bullet inside the template is copy, not a comment'),'done`;'].join('\n');
 assert.deepEqual(copyHits([['server/y.ts',lead]],[]).hits.map(h=>h.split(' ')[0]),['server/y.ts:4'],'first role word line; a backtick in a // comment opens nothing');
 assert.equal(copyHits([['server/z.ts','const t = `one\ntwo ${owner.displayName}\nthree`;']],[]).hits.length,0,'interpolated names stay exempt across lines');
 const run=(x:string)=>internalIdHits([['server/x.ts',x]]).length;
 assert.equal(run('const m="Signed in as " + s.principal;'),1,'literal + principal field');
 assert.equal(run("const m='Signed in as '+PRINCIPAL;"),1,'literal + principal constant');
 assert.equal(run("const m=status.principal + ' is signed in';"),1,'principal field + literal');
 assert.equal(run("const m='Signed in as '+DISPLAY[s.principal];"),0,'a label lookup keyed by the principal is display-safe');
 assert.equal(run("const m='Signed in as '+label;"),0,'a non-principal variable is not flagged');
 assert.equal(copyHits([['server/x.ts',j("const m='The '+'Own","er decides';")]],[]).hits.length,1,'each concatenated literal is still checked for the role word');
});
/** r6 v4 B8 (Owner Ruling 21: no placeholder for the retired personal pieces, in live docs and dated records alike). No tracked
 * text file may carry an angle-bracket placeholder for them ('<retired ...>'); the live security record says they are REMOVED.
 * The literal itself is already refused repo-wide by server/ruling16Guard.test.ts (docs have no allowlist rows). */
const PLACEHOLDER=new RegExp(j('<','retired','[^>\\n]{0,40}','>'),'i');
export function placeholderHits(files:Array<[string,string]>){const hits:string[]=[];for(const [f,text] of files)text.split('\n').forEach((l,i)=>{if(PLACEHOLDER.test(l))hits.push(`${f}:${i+1}`);});return hits;}
test('r6 v4 B8 docs: no tracked text file keeps a placeholder for a retired personal piece, and INVARIANTS says REMOVED',async()=>{
 const files=packagedFiles ? [] : execFileSync('git',['ls-files','-z'],{cwd:ROOT}).toString('utf8').split('\0').filter(f=>f&&f!=='server/rb3r6RemovalGuard.test.ts');
 const texts:Array<[string,string]>=[];
 for(const [f,b] of packagedFiles??[])if(f!=='server/rb3r6RemovalGuard.test.ts'&&!b.includes(0))texts.push([f,b.toString('utf8')]);
 for(const f of files){let b:Buffer;try{b=await fs.readFile(path.join(ROOT,f));}catch{continue;}if(b.includes(0))continue;texts.push([f,b.toString('utf8')]);}
 assert.ok(texts.some(([f])=>f.startsWith('docs/'))&&texts.length>1000,'scanned the real tree, docs included');
 assert.deepEqual(placeholderHits(texts),[]);
 assert.match(await read('docs/security/INVARIANTS.md'),/retired personal IDs, paths, content and credentials are REMOVED in RB3/);
});
test('r6 v4 B8 self-test: each placeholder shape fires; ordinary angle-bracket notation does not',()=>{
 for(const s of [j('<retired',' personal id>'),j('<Retired',' id>'),j('R/personal/<retired',' slot>')])assert.equal(placeholderHits([['docs/x.md',`a ${s} b`]]).length,1,s);
 assert.deepEqual(placeholderHits([['docs/x.md','person_<32 lowercase hex> and <host> and retired-id']]),[]);
});
/** v3 (pre-check N1): the internal principal id 'local-owner' is a wire/compare value only. A server-produced display string
 * (a prose literal: it contains whitespace) must never contain it or interpolate a principal field. The bare id literal and
 * one-token synthetic ids stay byte for byte. The runtime half (GET /permissions/status carries principalLabel 'Mac admin')
 * is pinned in server/rb3r6PrincipalLabel.test.ts; the supervisor boot stage text is pinned in rb3r6CopyPins. */
const INTERNAL_ID='local-owner';
/** v4 C4 (mutant M10, ported from the unreviewed partial ae07c27): a prose literal joined by '+' to a principal field or
 * constant ("Signed in as " + s.principal) is a display string that carries the principal. A label lookup keyed by the
 * principal (DISPLAY[s.principal]) ends in ']' and stays display-safe. Known limit (as in ae07c27): a principal copied into an
 * alias variable first is not traced; the runtime label pins cover the shipped routes. */
const JOINED_BEFORE=/([\w?.!\[\]]+)\s*\+\s*$/,JOINED_AFTER=/^\s*\+\s*([\w?.!\[\]]+)/,PRINCIPAL_EXPR=/\b(?:principal|PRINCIPAL)$/;
export function internalIdHits(files:Array<[string,string]>){
 const hits:string[]=[];
 for(const [f,text] of files)for(const lit of literals(text)){const body=lit.text.slice(1,-1);if(!/\s/.test(body.replace(/\$\{[^}]*\}/g,'x')))continue;
  const k=body.indexOf(INTERNAL_ID),m=/\$\{\s*[\w?.]*\b(?:principal|PRINCIPAL)\s*\}/.exec(body);
  const before=JOINED_BEFORE.exec(text.slice(Math.max(0,(lit.start??0)-200),lit.start??0))?.[1],after=JOINED_AFTER.exec(text.slice(lit.end??0,(lit.end??0)+200))?.[1];
  const joined=[before,after].some(x=>x!==undefined&&PRINCIPAL_EXPR.test(x));
  const at=k>=0?k:m?m.index:joined?0:-1;
  if(at>=0)hits.push(`${f}:${lineAt({text:body,line:lit.line},at)} ${body.slice(Math.max(0,at-40),Math.max(0,at-40)+80).replaceAll('\n',' ')}`);}
 return hits;
}
test('v3 N1 source: no server/shared/scripts display string carries the internal principal id or a principal field',async()=>{
 const texts=(await productTexts()).filter(([f])=>/\.(tsx?|mjs|js)$/.test(f));assert.ok(texts.length>200,'scanned the real tree');
 assert.deepEqual(internalIdHits(texts),[],'internal principal id in a display string');
});
test('v3 N1 self-test: display strings with the id fire; the bare id, synthetic ids and comments do not',()=>{
 const run=(src:string)=>internalIdHits([['server/x.ts',src]]).length;
 assert.equal(run("const m='Principal: local-owner';"),1);
 assert.equal(run("const m='4 local-owner Permission Engine active';"),1,'the pre-r6 boot stage shape');
 assert.equal(run('const m=`${status.principal} policy is loaded`;'),1,'interpolated principal field');
 assert.equal(run('const m=`Principal: ${PRINCIPAL}`;'),1,'interpolated principal constant');
 assert.equal(run("const p='local-owner',q=\"local-owner\";"),0,'the internal id stays byte for byte');
 assert.equal(run("const p={principal:'synthetic-local-owner'};"),0,'one-token synthetic id');
 assert.equal(run("// local-owner policy note\n * local-owner prose"),0,'comments are not display strings');
 assert.equal(run("const m='Mac admin policy is loaded';"),0);
 assert.equal(run('const m=`End every ${DISPLAY[session.principal]} session`;'),0,'a label lookup keyed by the principal is display-safe');
});
test('r6 v4 N1 self-test: the internal id on a continuation line of a multi-line template is found, at its own line',()=>{
 const run=(src:string)=>internalIdHits([['server/x.ts',src]]).map(h=>h.split(' ')[0]);
 assert.deepEqual(run('const m=`Boot stages\n4 local-owner Permission Engine active`;'),['server/x.ts:2']);
 assert.deepEqual(run('const m=`Stage list\nPolicy: ${s.principal} loaded`;'),['server/x.ts:2'],'interpolated principal field on line 2');
 assert.deepEqual(run('const m=`Stage list\nMac admin policy is loaded`;'),[]);
});
