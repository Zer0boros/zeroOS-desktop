/** Actual composition with synthetic Identity and a recording transport; no child/listener/key access. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import type {PrivateTransportSettings} from './privateTransport.js';
let settings:PrivateTransportSettings|undefined;
mock.module('./privateTransport.js',{namedExports:{createPrivateTransport:(s:unknown,v:PrivateTransportSettings)=>{settings=v;return {selected:true,running:()=>false,start:async()=>{},stop:async()=>{}};}}});
const {composePrivateAccess}=await import('./privateAccess.js');
const {privateListenerFixture}=await import('./privateListener.fixture.js');
test('the existing enrolled Identity owner requires retained internal CA; fresh unenrolled setup remains available',async t=>{
 const f=await privateListenerFixture(t),selection={assets:{'/':'synthetic','/personal.js':'','/personal.css':''},transport:{address:'127.0.0.1',socket:'/private/tmp/synthetic/control/api.sock',caDirectory:'/private/tmp/synthetic/ca',binary:'/private/tmp/synthetic/caddy'}};
 composePrivateAccess(f.identity,f.binding,selection);assert.equal(settings?.requireExistingCa,undefined);
 await f.enroll();const before=f.identity.snapshot();composePrivateAccess(f.identity,f.binding,selection);assert.equal(settings?.requireExistingCa,true);assert.deepEqual(f.identity.snapshot(),before);
});
