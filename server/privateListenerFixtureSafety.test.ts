import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

let configurationReads = 0;
const configuration = await import('./config.js');
mock.module(new URL('./config.ts', import.meta.url).href, {
  namedExports: {
    ...configuration,
    readConfig: async () => {
      configurationReads++;
      throw new Error('Fixture attempted to select the global configuration.');
    },
  },
});
mock.module(new URL('./supervisor.ts', import.meta.url).href, {
  namedExports: {canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}},
});
const {privateListenerFixture} = await import('./privateListener.fixture.js');
const {registeredAdmissionFixture} = await import('./registeredAdmission.fixture.js');
const {deviceRegistry, DeviceRegistry} = await import('./deviceDetails.js');

test('direct fixture use keeps real device observations in memory and never selects global persistence', async t => {
  const ready = deviceRegistry.ready;
  const flush = deviceRegistry.flush;
  t.mock.timers.enable({apis: ['setTimeout']});
  for (const kind of ['private', 'registered', 'repeated'] as const) {
    await t.test(kind, async child => {
      let account: string;
      let credentialId: string;
      let requestAgain: () => Promise<unknown>;
      if (kind !== 'registered') {
        if (kind === 'repeated') await privateListenerFixture(child);
        const fixture = await privateListenerFixture(child);
        const credential = await fixture.enroll();
        requestAgain = () => fixture.request('GET', '/context', {}, {}, true);
        account = fixture.principal;
        credentialId = credential.id;
        assert.equal((await fixture.request('GET', '/context', {}, {}, true)).status, 200);
      } else {
        const fixture = await registeredAdmissionFixture(child);
        const client = fixture.client(fixture.accounts[0].id);
        await client.enroll();
        await client.login();
        requestAgain = () => client.request('GET', '/context');
        account = client.principal;
        credentialId = client.auth.id;
        assert.equal((await client.request('GET', '/context')).status, 200);
      }
      assert.ok(deviceRegistry.get(account, credentialId)?.lastSeenAt);
      await deviceRegistry.ready();
      await deviceRegistry.flush().catch(() => {});
      await requestAgain();
      t.mock.timers.tick(6000);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(configurationReads, 0, 'explicit and delayed persistence must stay inside the fixture');
      await requestAgain(); // Leave a scheduled observation for teardown to cancel.
    });
    assert.equal(deviceRegistry.ready, ready, 'child restored the shared registry ready method');
    assert.equal(deviceRegistry.flush, flush, 'child restored the shared registry flush method');
    t.mock.timers.tick(6000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(configurationReads, 0, 'no pending timer may outlive fixture mocks');
  }
});

test('the real persistent DeviceRegistry still uses its explicit disposable provider', async t => {
  const top = await fs.mkdtemp(path.join(os.tmpdir(), 'device-persistence-control-'));
  t.after(() => fs.rm(top, {recursive: true, force: true}));
  const file = path.join(top, 'devices', 'last-seen.json');
  const registry = new DeviceRegistry(4096, {file: async () => file});
  registry.attachStore(() => ({accounts: [{id: 'synthetic-person', remote: {credentials: [{id: 'synthetic-key', state: 'active'}]}}]} as never));
  registry.observe({account: 'synthetic-person', credentialId: 'synthetic-key', at: 1000});
  await registry.flush();
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.devices[0].lastSeenAt, 1000);
  assert.equal(configurationReads, 0);
});
