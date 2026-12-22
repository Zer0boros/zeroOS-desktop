import test from 'node:test';
import assert from 'node:assert/strict';
import {revalidateForNativeHost} from '../src/zer0/nativeHost';
import {validateLocalRequest,validateSessionCredential} from '../server/requestGuard';
test('native reopen invokes existing read-only connect once, without a task command',async()=>{
 let reads=0;const navigation={connect:async()=>{reads++;}};await revalidateForNativeHost(navigation);assert.equal(reads,1);
});
test('accepted WK origin and HttpOnly cookie carrier fit existing unmodified session guard',()=>{
 assert.deepEqual(validateLocalRequest({host:'127.0.0.1:8787',origin:'http://127.0.0.1:8080','sec-fetch-site':'same-site'},'127.0.0.1:8787'),{ok:true});
 assert.deepEqual(validateSessionCredential({cookie:'zeroos_session=synthetic-session'},'synthetic-session'),{ok:true});
 for(const origin of ['null','file://','http://localhost:8080','https://example.org'])assert.equal(validateLocalRequest({host:'127.0.0.1:8787',origin},'127.0.0.1:8787').ok,false);
 assert.equal(validateSessionCredential({},'synthetic-session').ok,false);
});
