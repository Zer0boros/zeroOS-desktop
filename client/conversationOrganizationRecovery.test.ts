import assert from 'node:assert/strict';
import test from 'node:test';
import {isSparseRecovery,materializeRecovery,sparseRecovery} from '../src/lib/zeroos/recoveryDelta';
import type {Conversation} from '../src/lib/zeroos/types';

const baseline:Conversation[]=[{id:'chat',title:'Saved',experience:'zer0',sectionId:'work',sortOrder:0,readState:{throughMessageId:'m',forcedUnread:false},createdAt:1,updatedAt:1,messages:[{id:'m',role:'user',content:'Hello',createdAt:1}]}];
test('v5 sparse-v3 retains protected organization fields while recovering an unsent reply',()=>{
 const next=structuredClone(baseline);next[0].messages.push({id:'answer',role:'assistant',content:'Hi',createdAt:2});
 const delta=sparseRecovery('user',baseline,next,4,1,'chat',5);
 assert.equal(delta.format,'sparse-v3');assert.equal(isSparseRecovery(delta,'user'),true);
 assert.deepEqual(materializeRecovery(delta,'user',4,baseline),next);
 const changed=structuredClone(baseline);changed[0].sectionId=null;
 assert.throws(()=>sparseRecovery('user',baseline,changed,4,1,'chat',5),/organization|server-issued/i);
});
test('legacy sparse-v2 remains readable and forward forms fail closed',()=>{
 const v2=sparseRecovery('user',baseline,baseline,4,1,'chat');assert.equal(v2.format,'sparse-v2');assert.equal(isSparseRecovery(v2,'user'),true);
 assert.equal(isSparseRecovery({...v2,format:'sparse-v4'},'user'),false);
});
