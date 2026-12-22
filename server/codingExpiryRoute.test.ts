import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handle } from './routes/codingExpiry.js';
async function request(route: string, body: unknown, credential = 'synthetic-session') {
    const req = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]) as IncomingMessage;
    req.method = 'POST';
    req.headers = { 'x-zeroos-session': credential };
    let status = 0, result: unknown;
    const handled = await handle({ req, res: {} as ServerResponse, url: new URL(route, 'http://127.0.0.1'), sessionSecret: 'synthetic-session', sendJson: (_res, code, value) => { status = code; result = value; }, readJson: async () => ({}), streamUpload: async () => 0 });
    return { handled, status, result };
}
test('internal expiry requires the existing credential and a closed bounded explicit confirmation body', async () => {
    assert.equal((await request('/api/coding/history/expiry/preview', { threadId: 'wt_00000000-0000-4000-8000-000000000001' }, 'wrong')).status, 401);
    for (const [route, body] of [['preview', { threadId: 'wt_00000000-0000-4000-8000-000000000001', root: '/outside' }], ['confirm', { ticket: 'x', operationId: 'x', consent: false }], ['retry', { threadId: 'wt_00000000-0000-4000-8000-000000000001', operationId: 'x', consent: true, helper: '/outside' }], ['preview', 'x'.repeat(4097)]] as const)
        assert.equal((await request('/api/coding/history/expiry/' + route, body)).status, 409);
    assert.equal((await request('/api/coding/history/delete', {})).handled, false);
    assert.equal((await request('/api/coding/history/expiry/preview?extra=1', {})).handled, false);
});
