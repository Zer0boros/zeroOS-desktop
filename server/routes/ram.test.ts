import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {classifyIdentityRoute} from '../../shared/contracts/identityRoutes.js';
import {TRUSTED_UI_ORIGIN, CONTENT_UI_ORIGIN} from '../requestGuard.js';

const saved: unknown[] = [];
let read = 0;
mock.module('../runtimePreferences.js', {namedExports:{
  getRuntimePreferences: async () => ({view:++read}),
  updateRuntimePreferences: async (patch:unknown, check:()=>void) => {check();saved.push(patch);return {saved:true};},
  RuntimePreferenceError: class extends Error {},
}});
mock.module('../ramPolice.js', {namedExports:{sample: async () => ({status:true})}});
const {handle} = await import('./ram.js');

async function request(method: string, origin?: string, ticket?: () => void, onRead?: () => void) {
  const sent: {status:number; body:unknown}[] = [];
  await handle({
    req:{method,headers:{origin}} as IncomingMessage,
    res:{} as ServerResponse,
    url:new URL('http://localhost/runtime/preferences'),
    checkUploadAdmission:ticket,
    sessionSecret:'fixture',
    sendJson: (_res, status, body) => {sent.push({status,body});},
    readJson: async () => {onRead?.();return {ram:{enabled:false}};},
    streamUpload: async () => {throw new Error('Unexpected upload');},
  });
  return sent;
}

test('preferences are an Owner admin route and the trusted local Origin is required before reading or saving', async () => {
  const ticket = () => {};
  for (const method of ['GET', 'POST']) {
    assert.equal(classifyIdentityRoute(method, '/runtime/preferences'), 'admin');
    for (const origin of [undefined, CONTENT_UI_ORIGIN, 'https://outside.example']) {
      assert.equal((await request(method, origin, ticket))[0]?.status, 403);
    }
    assert.equal((await request(method, TRUSTED_UI_ORIGIN))[0]?.status, 403);
  }
  assert.equal(read, 0);
  assert.equal(saved.length, 0);
  assert.equal((await request('GET', TRUSTED_UI_ORIGIN, ticket))[0]?.status, 200);
  assert.equal(read, 1);
  let valid = true;
  assert.equal((await request('POST', TRUSTED_UI_ORIGIN, () => {
    if (!valid) throw new Error('Expired');
  }, () => {valid = false;}))[0]?.status, 409);
  assert.equal(saved.length, 0);
  assert.equal((await request('POST', TRUSTED_UI_ORIGIN, ticket))[0]?.status, 200);
  assert.deepEqual(saved, [{ram:{enabled:false}}]);
});
