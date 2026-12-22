// RB3 delta-clean A11 (Ruling 7: the remote operations are only "Restart zeroOS" and "Safety Shutdown"). The hidden phone
// power controls and the phone capability row use exactly those names. The stop wording ("Shutting down zeroOS…",
// "Shutdown completion unconfirmed.", "Stopped", the desktop OFF body) is not touched. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {POWER_LABELS,POWER_NOT_DONE} from '../personal/ui/phoneShell.ts';
import {deriveCapabilities,parseContext} from '../personal/ui/capabilityView.ts';
test('A11: the phone power controls are "Restart zeroOS" and "Safety Shutdown", in that order',()=>{
 assert.deepEqual({...POWER_LABELS},{restart:'Restart zeroOS',shutdown:'Safety Shutdown'});
 assert.deepEqual(Object.keys(POWER_LABELS),['restart','shutdown']);
 assert.match(POWER_NOT_DONE,/Restart zeroOS and Safety Shutdown/);
});
test('A11: the phone capability row names the two operations by their Ruling 7 names',()=>{
 const p=parseContext({principal:'person_0123456789abcdef0123456789abcdef',label:'Personal',sessionId:'s_abcdefghijkl',repliesAvailable:true,canPower:true,powerAvailable:true});
 assert.ok(p.ok);const power=deriveCapabilities(p.context).find(e=>e.id==='power');
 assert.ok(power,'shown with powerAvailable');
 assert.equal(power.label,'Restart zeroOS and Safety Shutdown');assert.match(power.detail,/Restart zeroOS|Safety Shutdown/);
 assert.doesNotMatch(`${power.label} ${power.detail}`,/Shut down|shut down/);
});
test('A11: no other remote power name is left in the phone source',async()=>{
 for(const f of ['../personal/ui/phoneShell.ts','../personal/ui/capabilityView.ts']){
  const src=await fs.readFile(new URL(f,import.meta.url),'utf8');
  assert.doesNotMatch(src,/'Shut down zeroOS'|'Restart and Shut down'|Restart or shut down zeroOS|Restart and Shut down from this phone/,f);
 }
});
