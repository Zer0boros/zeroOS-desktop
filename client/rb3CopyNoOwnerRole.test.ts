// RB3 delta-copy (A, 09:18): the roles are User, Super and Mac admin; there is no 'Owner' role in visible text.
// Scans the ZER0 sources (src/zer0, non-test .ts/.tsx) and the Mac web default settings for 'Owner' as a word in
// string literals or JSX text. Comments and identifiers (e.g. requiresOwnerReview, ownerReviewController) are not copy.
// RB3 delta-p2 (L2, Ruling 20 guard): the scan also covers src/components/zeroos and personal/ui, and the retired
// owner-personal principal must not appear anywhere (code, copy or comments) in client src/ or personal/ files.
// RB3 T9 (Auditor check 16 B5 + section 4): case-insensitive, all of src/ and personal/, narrow allowlist with reasons.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
function walk(dir:string,out:string[]=[]):string[]{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p,out);else if(/\.tsx?$/.test(e.name)&&!/\.test\.tsx?$/.test(e.name))out.push(p);}return out;}
const stripComments=(s:string)=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g,'').replace(/(^|[^:'"`\\])\/\/.*$/gm,'$1');
/** Visible copy: quoted literals, template literals and JSX text runs (between a tag or expression and the next one). */
type Copy={text:string;jsx:boolean};
function copyRuns(src:string):Copy[]{
 const s=stripComments(src).replace(/(\w)<[^<>()=;'"`]*>(?=\()/g,'$1'),out:Copy[]=[]; // generic type arguments (useState<A|null>(…)) are code, not tags
 for(const m of s.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g))out.push({text:m[1]??m[2]??m[3]??'',jsx:false});
 for(const m of s.matchAll(/(?:(?<!=)>|\})([^<>{}]*[A-Za-z][^<>{}]*)(?=[<{])/g))out.push({text:m[1],jsx:true}); // '=>' is an arrow, never the end of a tag
 return out;
}
function copyOf(src:string):string[]{return copyRuns(src).map(c=>c.text);}
// RB3 T9 (Auditor check 16 B5): the scan covers ALL of src/ (src/lib included) and personal/, any case ('Owner', 'owner', 'OWNER').
const FILES=()=>[...walk(path.join(ROOT,'src')),...walk(path.join(ROOT,'personal'))];
/** Template expressions are code, not copy; zer0-owner-* are CSS class / element ids, never shown. */
const clean=(t:string)=>{let x=t;for(let i=0;i<5;i++)x=x.replace(/\$\{[^{}]*\}/g,'');return x.replace(/\bzer0-owner(?:-[a-z]+)*\b/g,'');};
/** A JSX text run that spans lines and looks like code (the run scan crossed statements) is not copy. Quoted literals and single-line JSX text are always checked (Code Reviewer L3). */
const CODE=/\bconst\b|\buse[A-Z]\w*\(|\)\s*;/;
const OWNER=/\bowners?\b/i;
/** No product-file exemptions (Coordinator R20: the guard may allowlist guard tests only; this guard scans no test files). */
function ownerHits(rel:string,src:string):string[]{
 return copyRuns(src).map(c=>({...c,text:clean(c.text)})).filter(c=>!(c.jsx&&c.text.includes('\n')&&CODE.test(c.text)))
  .map(c=>c.text).filter(t=>OWNER.test(t)).map(t=>`${rel}: ${t.trim().slice(0,90)}`);
}
const NAMED=['src/zer0/navigation/NavigationWorkspace.tsx','src/zer0/build/BuildWorkspace.tsx','src/zer0/stage/ConversationStream.tsx','src/zer0/state/ownerReviewController.ts','src/zer0/state/conversationController.ts','src/zer0/recovery/RecoveryNotice.tsx','src/lib/zeroos/store/shared.ts','src/components/zeroos/LockoutScreen.tsx','src/components/zeroos/users-access/UsersAccessPanel.tsx','personal/ui/phoneShell.ts','personal/ui/accessViews.ts'];
test('ZER0 and the Mac web defaults show no Owner role in visible text',()=>{
 const hits=FILES().flatMap(f=>ownerHits(path.relative(ROOT,f),fs.readFileSync(f,'utf8')));
 assert.deepEqual(hits,[]);
});
test('RB3 T9: the scan covers all of src/ (src/lib too) and personal/',()=>{
 const rel=FILES().map(f=>path.relative(ROOT,f));
 for(const f of ['src/lib/zeroos/sessionStatusApi.ts','src/lib/zeroos/usersAccess.ts','src/lib/zeroos/codingApi.ts','src/components/zeroos/system/Overview.tsx','src/components/zeroos/system/Security.tsx','src/components/zeroos/HistoricalAssetNotice.tsx','personal/main.ts'])assert.ok(rel.includes(f),f);
});
test('RB3 T9: Owner role text is caught in any case and plural; class ids and code are not',()=>{
 for(const t of ['local owner session','Local Owner · Admin controls','OWNER review','stay with the owner'])assert.equal(ownerHits('src/lib/x.ts',`export const a = "${t}";`).length,1,t);
 assert.equal(ownerHits('src/x.tsx','<p>Enabled by Owner</p>').length,1);
 assert.equal(ownerHits('src/x.tsx','const s = `deleted by ${who} owner`;').length,1);
 for(const f of ['src/lib/zeroos/codingApi.ts','src/lib/zeroos/store/shared.ts'])assert.equal(ownerHits(f,'export const a = { reviewer: "local-owner", osId: "owner.local" };').length,2,`no exemption in ${f}`);
 for(const f of ['src/components/zeroos/ConversationSaveNotice.tsx','src/components/zeroos/SourceDisclosure.tsx'])assert.equal(ownerHits(f,'<p>retained in the same-owner {access} workspace view. <button>Open</button></p>').length,1,`no same-owner exemption in ${f}`);
 assert.equal(ownerHits('src/x.tsx','<p>Ask the Owners first</p>').length,1,'plural');
 assert.equal(ownerHits('src/x.ts','export const a = "OWNERS only";').length,1,'plural, upper case');
 assert.equal(ownerHits('src/x.tsx','<p>Ask the owner (then retry);</p>').length,1,'single-line JSX text that looks like code is still copy');
 assert.equal(ownerHits('src/x.tsx','<p>(Owner only)</p>').length,1,'JSX text that starts with ( right after a tag (Code Reviewer C3)');
 assert.equal(ownerHits('src/x.tsx','<span className="x">(Owner only) · your view</span>').length,1,'C3 mutant X5 shape');
 assert.equal(ownerHits('src/x.ts','export const a = "const owner = useOwner();";').length,1,'a quoted literal is always copy');
 assert.deepEqual(ownerHits('src/x.tsx','<div>{a}\n const owner = useOwner(); x();\n{b}</div>'),[],'a multi-line code span between braces is not copy');
 assert.deepEqual(ownerHits('src/x.tsx','<dialog className="zer0-owner-review" aria-labelledby="zer0-owner-review-title"><p>Review</p></dialog>'),[]);
 assert.deepEqual(ownerHits('src/x.tsx','const t = `${owner.permissions.value} active`;'),[]);
 assert.deepEqual(ownerHits('src/x.ts','const a = "ownership";'),[]);
 assert.equal(ownerHits('src/x.ts','const b = "co-owners";').length,1,'plural is caught (L3), also after a hyphen');
 assert.deepEqual(ownerHits('src/x.tsx','const run=useCallback(async()=>{owner.current?.abort();setBusy(true)},[]);return <p>{busy}</p>;'),[],'an arrow body is code, not JSX text');
 assert.deepEqual(ownerHits('src/x.tsx','const [v,setV]=useState<A|null>(null),owner=useRef(0);return <p>{v}</p>;'),[],'a generic call is code, not JSX text');
 assert.deepEqual(ownerHits('src/components/zeroos/system/Network.tsx',fs.readFileSync(path.join(ROOT,'src/components/zeroos/system/Network.tsx'),'utf8')),[],'Network.tsx:27 (arrow body and generic call) stays a non-hit');
});
test('RB3 T9 r3: no product-file exemptions; the old client-only values are gone',()=>{
 const self=fs.readFileSync(new URL(import.meta.url),'utf8');
 assert.doesNotMatch(self,new RegExp(['\\bALL','OW\\b|SAME_OWNER','_FILES'].join('')));
 assert.match(fs.readFileSync(path.join(ROOT,'src/lib/zeroos/store/shared.ts'),'utf8'),/osId: "mac-admin\.local"/);
 assert.match(fs.readFileSync(path.join(ROOT,'src/lib/zeroos/codingApi.ts'),'utf8'),/reviewer: string;/);
 const notice=fs.readFileSync(path.join(ROOT,'src/components/zeroos/ConversationSaveNotice.tsx'),'utf8');
 assert.equal(notice.match(/retained in your \{access\} workspace view/g)?.length,3);
 assert.match(fs.readFileSync(path.join(ROOT,'src/components/zeroos/SourceDisclosure.tsx'),'utf8'),/· your \{source\.access\} workspace view/);
 for(const f of ['src/components/zeroos/ConversationSaveNotice.tsx','src/components/zeroos/SourceDisclosure.tsx','src/lib/zeroos/codingApi.ts'])assert.doesNotMatch(fs.readFileSync(path.join(ROOT,f),'utf8'),/same-(owner|person)|local-owner/,f);
});
test('RB3 T9 r4: the internal principal id shown as JSX text or a display string fails',()=>{
 assert.equal(ownerHits('src/x.tsx','<p>Principal: local-owner</p>').length,1,'JSX text');
 assert.equal(ownerHits('src/x.tsx','<Row label="Principal" value="local-owner" />').length,1,'attribute string');
 assert.equal(ownerHits('src/x.tsx','<Row label="Principal" value={status?.principal ?? "local-owner"} />').length,1,'fallback string');
 assert.equal(ownerHits('personal/ui/x.ts','export const m = `${n} · local-owner Permission Engine active`;').length,1,'template display string');
 assert.equal(ownerHits('src/lib/x.ts',"export const id = 'local-owner';").length,1,'single-quoted');
 assert.deepEqual(ownerHits('src/lib/x.ts','const MAC_ADMIN_ID = /^local-owner$/;'),[],'a regular expression that matches the id is not copy');
 const raw=FILES().filter(f=>/local-owner/.test(fs.readFileSync(f,'utf8'))).map(f=>path.relative(ROOT,f));
 assert.deepEqual(raw,[],'no internal principal id anywhere in src/ or personal/ (Code Reviewer C1), not even in code');
});
test('the scan covers the named files and finds copy in them',()=>{
 const rel=FILES().map(f=>path.relative(ROOT,f));
 for(const f of NAMED){assert.ok(rel.includes(f),f);assert.ok(copyOf(fs.readFileSync(path.join(ROOT,f),'utf8')).length>0,f);}
});
test('the request card says Your request with a neutral avatar letter, still hidden from assistive tech',()=>{
 const s=fs.readFileSync(path.join(ROOT,'src/zer0/stage/ConversationStream.tsx'),'utf8');
 assert.match(s,/aria-label="Your request"><span className="zer0-message-avatar" aria-hidden="true">Y<\/span>/);
 assert.doesNotMatch(s,/aria-hidden="true">O<\/span>/);
});
/** Every file (test or not) under client src/ and personal/: the retired principal is gone from both trees. */
function walkAll(dir:string,out:string[]=[]):string[]{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walkAll(p,out);else if(/\.(tsx?|jsx?|mjs|css|html|json)$/.test(e.name))out.push(p);}return out;}
/** Any case; a hyphen, underscore, space or nothing between the words (owner-personal, OWNER_PERSONAL, Owner Personal, ownerPersonal). */
const RETIRED=new RegExp(['owner','personal'].join('[-_ ]?'),'i');
test('Ruling 20: no owner-personal principal in client src/ or personal/ files',()=>{
 const files=[...walkAll(path.join(ROOT,'src')),...walkAll(path.join(ROOT,'personal'))];
 assert.ok(files.length>100,String(files.length));
 const hits=files.flatMap(f=>fs.readFileSync(f,'utf8').split('\n').map((l,i)=>[l,i] as const).filter(([l])=>RETIRED.test(l)).map(([,i])=>`${path.relative(ROOT,f)}:${i+1}`));
 assert.deepEqual(hits,[]);
});
