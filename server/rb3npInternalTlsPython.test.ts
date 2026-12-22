// RB3-NP C1 Python twin (scripts/private_connection.py, separate commit; SSE's OK pending): the selected-configuration and
// stored-profile readers accept exactly the caddy-internal shape the TS stored reader accepts. Real shape from publishedPreview.
import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePrivateConnection} from '../shared/contracts/privateConnection.js';
import {internalProfile,publishedPreview,py} from './rb3np.fixture.js';

const ts=(v:unknown)=>{try{parsePrivateConnection(v,true);return 'ok';}catch{return 'refused';}};
test('RB3-NP C1 Python twin: the real published config is accepted by the Python selection reader',async t=>{
 const {published}=await publishedPreview(t);assert.deepEqual(py('configuration',[JSON.parse(published)]),['ok']);
});
test('RB3-NP C1 Python twin: certificate variants agree with the TS stored reader',()=>{
 const p=internalProfile('6b0a3f6e-2b1c-4d5e-8f90-1a2b3c4d5e6f');
 const variants=[{provider:'caddy-internal'},{provider:'caddy-internal',certificate:'leaf.pem'},{provider:'caddy-internal',privateKey:'key.pem'},{provider:'Caddy-Internal'},{provider:'acme'},{},null,'caddy-internal',
  {provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},{provider:'external-pem'}];
 const values=variants.map(certificate=>({...p,certificate}));
 const expected=['ok','refused','refused','refused','refused','refused','refused','refused','ok','refused'];
 assert.deepEqual(values.map(ts),expected,'TS');assert.deepEqual(py('profile',values),expected,'Python');
});
