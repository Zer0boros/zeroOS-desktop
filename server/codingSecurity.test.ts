import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {candidateBetweenSeedFiles} from './codingCandidate.js';
import {inspectScopedSecuritySnapshot as inspect} from './codingSecurity.js';
const cases=JSON.parse(readFileSync(new URL('./fixtures/security-v2/cases.json',import.meta.url),'utf8')).cases;
for(const c of cases)test(`Security2 fixture ${c.id}`,async()=>{
 for(const side of ['before','after'])if(c[side])assert.equal(createHash('sha256').update(c[side].text).digest('hex'),c[side].sha256);
 const files=(s:string)=>c[s]?[{path:c.path,mode:c[s].mode,text:c[s].text}]:[];
 const candidate=candidateBetweenSeedFiles(files('before'),files('after'));
 if(!Array.isArray(c.expected)){await assert.rejects(inspect(candidate,new AbortController().signal));return;}
 const r=await inspect(candidate,new AbortController().signal);
 assert.deepEqual(r.findings.map(f=>({ruleId:f.ruleId,side:f.side,...('line'in f?{line:f.line}:{jsonPointer:(f as any).jsonPointer})})),c.expected);
});

const image=(text:string,path='sample.txt')=>candidateBetweenSeedFiles([],[{path,mode:'100644',text}]);
test('six token forms preserve exact thresholds; unrelated entropy and env are controls',async()=>{
 for(const [prefix,n] of [['ghp_',36],['github_pat_',20],['hf_',20],['sk-ant-',20],['sk-proj-',20]] as const){
  assert.equal((await inspect(image(prefix+'A'.repeat(n-1)),new AbortController().signal)).findings.length,0);
  assert.equal((await inspect(image(prefix+'A'.repeat(n)),new AbortController().signal)).findings.length,1);
 }
 assert.equal((await inspect(image('sk-'+'A'.repeat(70)+'\nprocess.env.API_KEY'),new AbortController().signal)).findings.length,0);
});
test('captured sides/deletion, duplicate occurrences and deterministic ordering never infer introduced/fixed',async()=>{
 const before='hf_'+'a'.repeat(20)+'\nold',after='hf_'+'a'.repeat(20)+'\nnew';
 const input=candidateBetweenSeedFiles([{path:'a.txt',mode:'100644',text:before}],[{path:'a.txt',mode:'100644',text:after}]),copy=structuredClone(input);
 const results=await Promise.all(Array.from({length:3},()=>inspect(input,new AbortController().signal)));
 assert.deepEqual(input,copy);assert.deepEqual(results[0],results[1]);assert.deepEqual(results[1],results[2]);assert.deepEqual(results[0].findings.map(f=>f.side),['before','after']);
 const deleted=candidateBetweenSeedFiles([{path:'a.txt',mode:'100644',text:before}],[]);assert.deepEqual((await inspect(deleted,new AbortController().signal)).findings.map(f=>f.side),['before']);
});
test('strict optional fields distinguish wrong types, duplicates, deep and wide input from missing',async()=>{
 for(const text of ['[]','null','{"permissions":[]}','{"permissions":{"allow":[null]}}','{"permissions":{"allow":{}}}','{"enableAllProjectMcpServers":[]}','{"enableAllProjectMcpServers":null}','{"permissions":{"allow":[],"allow":[]}}','{"other":'+ '['.repeat(34)+'0'+']'.repeat(34)+'}','{"other":'+JSON.stringify(Array(257).fill(0))+'}'])await assert.rejects(inspect(image(text,'.claude/settings.json'),new AbortController().signal),/Security check refused/);
 const benign=await inspect(image('{"permissions":{"allow":["Bash(git *)","Write(src/*)","Edit(src/*)"],"deny":["Bash(*)"]},"example":{"enableAllProjectMcpServers":true}}','.claude/settings.json'),new AbortController().signal);assert.equal(benign.findings.length,0);
});
test('complete bounds, cancellation and redaction of paths/keys/errors',async()=>{
 const sentinel='hf_'+'Z'.repeat(30),c=image(sentinel,`${sentinel}.txt`),r=await inspect(c,new AbortController().signal);
 assert.ok(!JSON.stringify(r).includes(sentinel));assert.equal(r.findings[0].entryIndex,0);
 const config=await inspect(image(JSON.stringify({[sentinel]:'unused',enableAllProjectMcpServers:true}),'.mcp.json'),new AbortController().signal);assert.ok(!JSON.stringify(config).includes(sentinel));
 for(const bad of [image('x'.repeat(65536)),image(`{"${sentinel}":` ,'.mcp.json')])try{await inspect(bad,new AbortController().signal);assert.fail('must refuse');}catch(e){assert.ok(!String(e).includes(sentinel));}
 const controller=new AbortController(),pending=inspect(c,controller.signal);controller.abort(new Error(sentinel));await assert.rejects(pending,e=>!String(e).includes(sentinel));
 const before=JSON.stringify(c);await inspect(c,new AbortController().signal);assert.equal(JSON.stringify(c),before);
});
test('multiple same-family matches on one exact line are one observation before the limit',async()=>{
 const value='hf_'+'Q'.repeat(25);const r=await inspect(image(Array(20).fill(value).join(' ')),new AbortController().signal);assert.equal(r.findings.length,1);assert.equal(r.findings[0].line,1);
});
