/** RB3 L4: knowledge management stays Mac only. Every /knowledge route is refused on the private (phone/remote) listener,
 *  while the reply path that uses shared knowledge (/chat) is admitted with the same headers. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {privateRequestGuard, PRIVATE_COOKIE, PRIVATE_HOST, PRIVATE_ORIGIN} from './privateRequestGuard.js';

const source = await fs.readFile(new URL('./routes/knowledge.ts', import.meta.url), 'utf8');
const routes = [...new Set([...source.matchAll(/["'](\/knowledge[^"'?]*)["']/g)].map(m => m[1]))];
const headers = (method: string) => ['Host', PRIVATE_HOST, 'Origin', PRIVATE_ORIGIN, 'Cookie', `${PRIVATE_COOKIE}=${'a'.repeat(43)}`,
  ...(method === 'GET' ? [] : ['Content-Type', 'application/json', 'x-zeroos-personal', '1', 'Content-Length', '2'])];

test('every knowledge management route is refused on the private listener', () => {
  assert.ok(routes.length >= 6, `knowledge routes discovered: ${routes.join(',')}`);
  for (const target of [...routes, '/knowledge/sources', '/knowledge?x=1'])
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE'])
      for (const replies of [false, true])
        assert.throws(() => privateRequestGuard({method, url: target, rawHeaders: headers(method)}, replies), Error, `${method} ${target} must stay Mac only`);
});

test('control: the phone reply path that uses shared knowledge is admitted with the same headers', () => {
  assert.equal(privateRequestGuard({method: 'POST', url: '/chat', rawHeaders: headers('POST')}, true).kind, 'protected');
});
