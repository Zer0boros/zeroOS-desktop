import assert from 'node:assert/strict';
import test from 'node:test';
import {CONVERSATION_PROPOSAL_TTL,ConversationProposalRetention} from './conversationProposalRetention.js';

const entry=(overrides:Partial<{running:boolean;awaiting:boolean;externalAllowed:boolean;settled:boolean}>={})=>({
  expires:CONVERSATION_PROPOSAL_TTL, running:false, awaiting:false, settled:true, ...overrides,
});

test('more than 4,096 completed turns keep admitting new turns and retain active work and consent',()=>{
  const proposals=new ConversationProposalRetention<ReturnType<typeof entry>>(id=>id==='streaming');
  let claims=0;
  const claim=()=>{claims++;};
  proposals.add('active',entry({running:true,settled:false}),claim,0);
  proposals.add('streaming',entry(),claim,0);
  proposals.add('consent',entry({awaiting:true}),claim,0);
  proposals.add('folder',entry({externalAllowed:true}),claim,0);
  for(let index=0;index<4_300;index++) {
    proposals.add(String(index),entry(),claim,1);
    if(index===4091)assert.ok(proposals.get('0')); // Recently used rows survive earlier stale duplicates.
  }
  assert.equal(claims,4_304);
  assert.ok(proposals.get('active'));
  assert.ok(proposals.get('streaming'));
  assert.ok(proposals.get('consent'));
  assert.ok(proposals.get('folder'));
  assert.ok(proposals.get('0'));
  assert.equal(proposals.get('1'),undefined);
  assert.ok(proposals.get('4299'));
});

test('full live capacity refuses before consuming the turn and expiry permits the retry',()=>{
  const proposals=new ConversationProposalRetention<ReturnType<typeof entry>>();
  for(let index=0;index<4096;index++)proposals.add(String(index),entry({awaiting:true}),()=>{},0);
  let claims=0;
  const claim=()=>{claims++;};
  assert.throws(()=>proposals.add('fresh',entry(),claim,1),/capacity/);
  assert.equal(claims,0);
  const soon=CONVERSATION_PROPOSAL_TTL+1;
  proposals.add('fresh',{...entry(),expires:soon+CONVERSATION_PROPOSAL_TTL},claim,soon);
  assert.equal(claims,1);
  assert.equal(proposals.get('0'),undefined);
  assert.ok(proposals.get('fresh'));
});
