import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 's22-routes-')));
const configuredPath = path.join(dir, 'configured');
let configWrites = 0; let markerWrites = 0; let choice: unknown = { cancelled: true };
const transitions: unknown[] = [];
mock.module(new URL('./config.ts', import.meta.url).href, { exports: {
  configFilePath: () => path.join(dir, 'config.json'), readConfig: async () => ({ dataRoot: configuredPath, layoutVersion: 1 }),
  writeConfig: async () => { configWrites++; throw new Error('unexpected config write'); },
} } as never);
mock.module(new URL('./stateIntegrity.ts', import.meta.url).href, { exports: { inspectPreviousSession: async () => { throw new Error('Unexpected session inspection'); }, markSessionRunning: async () => { markerWrites++; } } } as never);
mock.module(new URL('./storageFolderChooser.ts', import.meta.url).href, { exports: { browseStorageFolder: async () => { if (choice instanceof Error) throw choice; return choice; } } } as never);
mock.module(new URL('./supervisor.ts', import.meta.url).href, { exports: { canAcceptAIRequests: () => false, changeDataRoot: async (change: unknown) => { transitions.push(change); return { ok: false, error: { code: 'MOVE_CONFLICT', message: 'OFF required' } }; } } } as never);
const { handle } = await import('./routes/dataRoot.js');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { requiresSession } = await import('./requestGuard.js');
async function request(route: string, method: string, body: unknown = {}) {
  let response: { status: number; body: any } | undefined;
  await dispatchRoutes({ req: { method }, res: {}, url: new URL('http://127.0.0.1:8787' + route), readJson: async () => body,
    sendJson: (_res: unknown, status: number, body: unknown) => { response = { status, body }; },
  } as never, [handle]);
  assert.ok(response); return response;
}
test('Browse and configured-root reads require a session, never dirty or initialize storage', async () => {
  for (const [route, method] of [['/data-root/browse','POST'],['/data-root/configured','GET']]) assert.equal(requiresSession(route,method),true);
  const cancel = await request('/data-root/browse','POST', { script:'ignored',path:'/ignored' });
  assert.deepEqual(cancel.body,{ok:true,data:{cancelled:true}});
  const observation=await request('/data-root/configured','GET');
  assert.equal(observation.body.data.path,configuredPath); assert.equal(observation.body.data.info.status,'missing');
  assert.equal(configWrites,0); assert.equal(markerWrites,0); assert.deepEqual(transitions,[]); assert.deepEqual(await fs.readdir(dir),[]);
});
test('Browse success returns a candidate only; native failure yields manual fallback', async () => {
  choice={cancelled:false,path:'/synthetic/selected'};
  assert.deepEqual((await request('/data-root/browse','POST')).body,{ok:true,data:choice});
  choice=new Error('synthetic timeout');
  const failure=await request('/data-root/browse','POST'); assert.equal(failure.status,503); assert.equal(failure.body.error.message,'Folder chooser unavailable. Enter a path manually.');
  assert.equal(configWrites,0); assert.equal(markerWrites,0); assert.deepEqual(transitions,[]);
});
test('create/adopt forward expected identity to Supervisor; move still requires explicit confirmation', async () => {
  for (const action of ['create','adopt']) {
    const result=await request(`/data-root/${action}`,'POST',{path:'/synthetic/destination',expectedConfiguredIdentity:'observed'});
    assert.equal(result.status,409);
    assert.equal((transitions.at(-1) as {expectedConfiguredIdentity:string}).expectedConfiguredIdentity,'observed');
  }
  const count=transitions.length;
  assert.equal((await request('/data-root/move','POST',{from:'/one',to:'/two'})).status,400);
  assert.equal(transitions.length,count); assert.equal(configWrites,0);
});
