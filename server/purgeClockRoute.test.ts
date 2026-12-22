import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import { requiresJsonContentType, requiresSession, validateLocalRequest, validateSessionCredential } from './requestGuard.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-purge-clock-route-'));
await fs.mkdir(path.join(root, 'projects'));
let accepting = false;
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: {
  configFilePath: () => path.join(root,'config.json'),
  readConfig: async () => ({ dataRoot: root }),
  writeConfig: async () => { throw new Error('Synthetic clock-route configuration is immutable.'); },
} });
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: { canAcceptAIRequests: () => accepting } });
mock.module(new URL('./purgeMaintenance.ts', import.meta.url).href, { namedExports: { purgeMaintenanceFault: () => null } });
const { handleStatus, handleTransitions } = await import('./routes/lifecycle.js');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { ordinaryOperations } = await import('./ordinaryOperations.js');

async function request(method: 'GET' | 'POST', suffix: string, body: Record<string, unknown> = {}) {
  let status = 0;
  let response: unknown;
  const context = {
    req: { method }, res: {}, url: new URL(`http://127.0.0.1:8787/lifecycle/purge-clock${suffix}`),
    readJson: async () => body,
    sendJson: (_res: unknown, code: number, value: unknown) => { status = code; response = value; },
  } as never;
  assert.equal(await (method === 'GET' ? handleStatus(context) : handleTransitions(context)), true);
  return { status, response: response as { ok: boolean; data?: { token?: string; confirmationRequired?: boolean }; error?: { message: string } } };
}

test('clock confirmation route requires local authenticated JSON and an accepting Supervisor', async () => {
  const pathname = '/lifecycle/purge-clock/confirm';
  assert.equal(requiresSession(pathname, 'POST'), true);
  assert.equal(requiresSession('/lifecycle/purge-clock/review', 'POST'), true);
  assert.equal(requiresSession('/lifecycle/purge-clock', 'GET'), true);
  assert.equal(requiresJsonContentType(pathname, 'POST'), true);
  assert.equal(requiresJsonContentType('/lifecycle/purge-clock/review', 'POST'), true);
  assert.deepEqual(validateLocalRequest({ host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8080' }, '127.0.0.1:8787'), { ok: true });
  assert.equal(validateLocalRequest({ host: '127.0.0.1:8787', origin: 'https://elsewhere.invalid' }, '127.0.0.1:8787').ok, false);
  assert.equal(validateSessionCredential({}, 'synthetic-session').ok, false);
  assert.equal(validateSessionCredential({ 'x-zeroos-session': 'synthetic-session' }, 'synthetic-session').ok, true);
  assert.equal((await request('GET', '')).response.data?.confirmationRequired, true);
  assert.equal((await request('POST', '/review')).status, 409);
  accepting = true;
  const review = await request('POST', '/review');
  assert.equal(review.status, 200);
  assert.equal(typeof review.response.data?.token, 'string');
  assert.equal((await request('POST', '/confirm', { token: review.response.data?.token })).status, 409);
  const confirmed = await request('POST', '/confirm', { token: review.response.data?.token, confirm: true });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.response));
  assert.equal(confirmed.response.data?.confirmationRequired, false);
  assert.equal((await request('POST', '/confirm', { token: review.response.data?.token, confirm: true })).status, 409);
});

test('synthetic guard and dispatcher reject unauthenticated clock mutation before the route', async () => {
  accepting = true;
  ordinaryOperations.open('running');
  const secret = 'synthetic-clock-session';
  const target = '/lifecycle/purge-clock/review';
  const baseHeaders = { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8080',
    'content-type': 'application/json', 'x-zeroos-session': secret };
  let reached = 0;
  async function guarded(headers: typeof baseHeaders) {
    let status = 0;
    let response: unknown;
    const local = validateLocalRequest(headers, '127.0.0.1:8787');
    if (!local.ok) status = 403;
    else if (requiresJsonContentType(target, 'POST') && !headers['content-type'].startsWith('application/json')) status = 415;
    else if (requiresSession(target, 'POST') && !validateSessionCredential(headers, secret).ok) status = 401;
    else await dispatchRoutes({ req: { method: 'POST' } as never, res: {} as never,
      url: new URL(`http://127.0.0.1:8787${target}`), sessionSecret: secret,
      readJson: async () => ({}), streamUpload: async () => 0,
      sendJson: (_res, code, value) => { status = code; response = value; },
    }, [async context => { reached++; return handleTransitions(context); }]);
    return { status, response };
  }
  assert.equal((await guarded({ ...baseHeaders, origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await guarded({ ...baseHeaders, 'content-type': 'text/plain' })).status, 415);
  assert.equal((await guarded({ ...baseHeaders, 'x-zeroos-session': 'wrong' })).status, 401);
  assert.equal(reached, 0);
  const admitted = await guarded(baseHeaders);
  assert.equal(admitted.status, 200, JSON.stringify(admitted.response));
  assert.equal(reached, 1);
});

test.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
