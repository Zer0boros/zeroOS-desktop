// Reports out of build (69183, Owner Ruling R20 reader guard). docs/reports stays in git but is no longer shipped
// (scripts/desktop_release.py not_shipped). Nothing outside docs/reports may come to depend on it at install or run
// time: every tracked file outside docs/reports is scanned (comments included, case-insensitive), and every reference
// must be a row below with its reason. A new reference fails until it is justified here; a row that loses its
// references fails too, so the table stays exact. This file is left out of its own scan (SELF); its patterns are
// assembled from parts and its self-test proves each shape fires.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const SELF='server/reportsOutOfBuildGuard.test.ts';
const D='docs',RP='reports';
// docs/reports, docs\reports, and a split form such as join('docs','reports').
export const RULES=[new RegExp(`${D}[\\\\/]+${RP}`,'i'),new RegExp(`['"\`]${D}['"\`]\\s*,\\s*['"\`]${RP}['"\`]`,'i')];
type Row={lines:number;kind:'test-from-checkout'|'comment'|'rule'|'docs'|'manifest';reason:string};
export const ALLOWED:Record<string,Row>={
 'AGENTS.md':{lines:2,kind:'docs',reason:'contributor guidance: where reports are filed, and that docs/reports/README.md describes the reviewer ZIP'},
 'docs/PRODUCT-BLUEPRINT.md':{lines:1,kind:'docs',reason:'discovery link to docs/reports/README.md for readers of the source'},
 'docs/third-party/p3-go/ORIGIN.md':{lines:3,kind:'docs',reason:'names the docs/reports evidence record the shipped notices were copied from'},
 'scripts/desktop_release.py':{lines:1,kind:'rule',reason:'NOT_SHIPPED_PREFIXES: the exclusion rule itself'},
 'scripts/repository-privacy.mjs':{lines:1,kind:'rule',reason:'source ZIP guard rejects the private reports tree before loading packaged files'},
 'scripts/repository-privacy.test.mjs':{lines:1,kind:'test-from-checkout',reason:'synthetic paths exercise the source ZIP rejection in both letter cases'},
 'scripts/reports-out-of-build.test.py':{lines:8,kind:'test-from-checkout',reason:'R20 packaging guard fixture (synthetic repo); asserts the reports never ship'},
 'scripts/p3-go-notices.test.py':{lines:3,kind:'test-from-checkout',reason:'compares shipped notices with the Git evidence copy and verifies exclusion of a synthetic reports entry from the installed inventory'},
 'scripts/p3-mobile-contract.test.mjs':{lines:2,kind:'test-from-checkout',reason:'imports the frozen mobile contract reference codec and vectors from the checkout'},
 'server/p3MobileProtocol.test.ts':{lines:1,kind:'test-from-checkout',reason:'reads the frozen mobile contract vectors from the checkout'},
 'server/knowledge.test.ts':{lines:2,kind:'test-from-checkout',reason:'asserts a docs/reports file in a synthetic project is NOT a Project Knowledge source'},
 'server/ruling16Guard.test.ts':{lines:29,kind:'test-from-checkout',reason:'pinned historical-record rows (path + sha256) that live in docs/reports'},
 'scripts/r01-2-boundaries.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
 'scripts/r09-1-boundaries.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
 'scripts/r09-2-boundaries.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
 'scripts/r09-3-boundaries.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
 'scripts/r09-4-boundaries.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
 'scripts/r09-4-concurrent-probes.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
 'scripts/r09-4-periodic.ts':{lines:1,kind:'comment',reason:'line-2 pointer to the disposition record; no read'},
};
export function scan(files:Array<[string,string]>){
 const hits=new Map<string,number[]>();
 for(const [f,text] of files)text.split('\n').forEach((l,i)=>{if(RULES.some(r=>r.test(l)))hits.set(f,[...(hits.get(f)??[]),i+1]);});
 return hits;
}
// rb3-69183 (13), BA 94fce31 note 4: the tracked-file list comes from git. Without git or a work tree (an archive
// checkout, or GIT_DIR at a bare repo) these two guards skip with the reason instead of failing.
function noGitWorkTree():string|undefined{
 try{if(execFileSync('git',['rev-parse','--is-inside-work-tree'],{cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()==='true')return undefined;}catch{/* not a Git checkout: fall through */}
 return 'git or a git work tree is not available here (archive checkout): the tracked-file list needs git ls-files';
}
async function trackedTexts():Promise<Array<[string,string]>>{
 const files=execFileSync('git',['ls-files','-z'],{cwd:ROOT,maxBuffer:64*1024*1024}).toString('utf8').split('\0')
  .filter(f=>f&&f!==SELF&&!f.toLowerCase().startsWith(`${D}/${RP}/`));
 const out:Array<[string,string]>=[];for(const f of files){let b:Buffer;try{b=await fs.readFile(path.join(ROOT,f));}catch{continue;}if(b.includes(0))continue;out.push([f,b.toString('utf8')]);}
 return out;
}

test('R20 reader guard: every reference to docs/reports outside it is a justified row (exact line counts)',async t=>{
 const skip=noGitWorkTree();if(skip){t.skip(skip);return;}
 const texts=await trackedTexts();assert.ok(texts.length>1000&&texts.some(([f])=>f.startsWith('server/')),'scanned the real tree');
 const hits=scan(texts);
 const unexpected=[...hits].filter(([f])=>!(f in ALLOWED)).map(([f,l])=>`${f}:${l.join(',')}`);
 assert.deepEqual(unexpected,[],'new reference to docs/reports: justify it in ALLOWED or remove it');
 const drift=Object.entries(ALLOWED).filter(([f,row])=>(hits.get(f)?.length??0)!==row.lines).map(([f,row])=>`${f}: expected ${row.lines}, found ${hits.get(f)?.length??0}`);
 assert.deepEqual(drift,[]);
});
test('R20 reader guard: no runtime source (server/, shared/, src/, personal/, client/, native/) names docs/reports',async t=>{
 const skip=noGitWorkTree();if(skip){t.skip(skip);return;}
 const runtime=/^(server|shared|src|personal|client|native)\//;
 const isTest=(f:string)=>/\.test\.[cm]?[jt]sx?$|_test\.py$|\.test\.py$/.test(f);
 const hits=[...scan(await trackedTexts())].filter(([f])=>runtime.test(f)&&!isTest(f)).map(([f,l])=>`${f}:${l.join(',')}`);
 assert.deepEqual(hits,[]);
 for(const [f,row] of Object.entries(ALLOWED))if(runtime.test(f))assert.equal(row.kind,'test-from-checkout',f);
});
test('R20 reader guard self-test: each reference shape fires; neighbours do not',()=>{
 const one=(s:string)=>scan([['x.ts',s]]).size;
 for(const s of [`${D}/${RP}/a.md`,`${D.toUpperCase()}/${RP}`,`${D}\\${RP}\\x`,`path.join(root,'${D}','${RP}')`,`["${D}", "${RP}"]`])assert.equal(one(s),1,s);
 for(const s of [`${D}/${RP}ish.md`.replace(RP,'report'),`${D}/security/INVARIANTS.md`,`'${D}','incidents'`,`${RP}/x`])assert.equal(one(s),0,s);
});
