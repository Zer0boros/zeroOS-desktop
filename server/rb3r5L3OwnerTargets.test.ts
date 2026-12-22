// RB3 r5 L3 (AUDITOR-RULINGS-SWEEP): the owner-personal target ids and its recovery-hold text are gone from server/,
// shared/, scripts/ and native/. The kept structural account id (identity store row, migration constant) is not a
// target id and is not matched here; see REPORT open point. This file is the only place that spells the patterns.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {sessionCoveredEffect,COVERED_REMOTE_PATTERN} from '../shared/contracts/freshAuth.js';
import {isSuperGrantEffect,requiresFreshAuthentication} from './hostEntry.js';

const OP=['owner','personal'].join('-');
const SELF='server/rb3r5L3OwnerTargets.test.ts';
const files=execFileSync('git',['ls-files','-z','server','shared','scripts','native'],{encoding:'utf8'}).split('\0').filter(f=>f&&f!==SELF);
// P5: no ALLOWED exception; the whole-repo guard (ruling16Guard) owns every remaining reasoned hit.
const patterns=[new RegExp(OP+': [A-Za-z]'),new RegExp('Owner Personal recovery hold','i'),new RegExp('(provision|recover)-'+OP)];

test('L3: no owner-personal target id or recovery-hold text remains in server/shared/scripts/native',()=>{
  const hits:string[]=[];
  for(const file of files){let text:string;try{text=readFileSync(file,'utf8');}catch{continue;}
    text.split('\n').forEach((line,i)=>{if(patterns.some(p=>p.test(line)))hits.push(`${file}:${i+1}`);});}
  assert.deepEqual(hits,[]);
});
test('L3: native sources no longer name the owner-personal account at all',()=>{
  const hits=files.filter(f=>f.startsWith('native/')).filter(f=>{try{return readFileSync(f,'utf8').includes(OP);}catch{return false;}});
  assert.deepEqual(hits,[]);
});
test('L3: the removed owner-personal targets are no longer covered, and none is a Super grant',()=>{
  assert.equal(COVERED_REMOTE_PATTERN.includes(OP),false);
  for(const action of ['create invitation','revoke invitation','revoke credential','block remote access','unblock remote access','recover lost credentials','approve credential']){
    const effect={kind:'identity.remote',target:`${OP}: ${action}`};
    assert.equal(sessionCoveredEffect(effect),false,action);assert.equal(isSuperGrantEffect(effect),false,action);
    assert.equal(requiresFreshAuthentication(effect),true,action+': default-deny');
  }
});
