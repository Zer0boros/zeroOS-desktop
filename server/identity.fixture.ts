import { admitIdentityRoute, fenceIdentityDelivery } from './identityAdmission.js';
import { IDENTITY_COOKIE_NAME } from '../shared/contracts/identity.js';
// TEST/DEVELOPMENT ONLY. Composes the real Identity route behind the same guard order as
// server/index.ts (loopback Host/Origin → JSON content type → launcher transport bearer →
// /identity/*) on a disposable loopback port. Never imported by the production server
// (asserted in server/identityRoutes.test.ts).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IdentityRuntime, HostEntryAuthority, NativeConfirmation } from './identity.js';
import { cookieValue, requiresJsonContentType, validateLocalRequest, validateSessionCredential } from './requestGuard.js';
import { createIdentityRouteHandler, isIdentityPath, type IdentityRouteContext } from './routes/identity.js';

export function sendJson(res: http.ServerResponse, statusCode: number, body: unknown) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 1024 * 1024) throw new SyntaxError('Request body is too large.');
    chunks.push(buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {};
}

export type IdentityTestServer = {
  base: string; host: string; launcherSecret: string;
  /** Replaces the runtime, as an API restart would (memory sessions are lost). */
  swap(runtime: IdentityRuntime): void;
  close(): Promise<void>;
};

export async function startIdentityServer(options: { runtime: IdentityRuntime; launcherSecret: string; port?: number; ordinary?: (context: IdentityRouteContext) => Promise<void> }): Promise<IdentityTestServer> {
  let runtime = options.runtime;
  let handle = createIdentityRouteHandler(runtime);
  let host = '';
  const server = http.createServer(async (req, res) => {
    const guard = validateLocalRequest(req.headers, host);
    if (!guard.ok) return sendJson(res, 403, { ok: false, code: 'ZEROOS-REQUEST-GUARD-001', error: { message: guard.message } });
    try {
      const url = new URL(req.url ?? '/', `http://${host}`);
      if (requiresJsonContentType(url.pathname, req.method ?? '') && !req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        return sendJson(res, 415, { ok: false, code: 'ZEROOS-REQUEST-GUARD-002', error: { message: 'Mutating API requests must use application/json.' } });
      }
      const session = validateSessionCredential(req.headers, options.launcherSecret);
      if (!session.ok) return sendJson(res, 401, { ok: false, code: 'ZEROOS-SESSION-001', error: { message: session.message } });
      if (!isIdentityPath(url.pathname)) {
        const admission = admitIdentityRoute(runtime, req.method ?? '', url.pathname, cookieValue(req.headers.cookie, IDENTITY_COOKIE_NAME));
        if (admission.status !== 200) return sendJson(res, admission.status, { ok: false, error: { message: admission.reason } });
        if (admission.ticket) fenceIdentityDelivery(res, admission.ticket);
        if (options.ordinary) return options.ordinary({ req, res, url, sendJson, readJson });
        // Synthetic response only; no content, Backup or lifecycle owner is imported.
        if (req.method === 'POST') await readJson(req);
        return sendJson(res, 200, { ok: true, synthetic: true });
      }
      await handle({ req, res, url, sendJson, readJson });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: { message: error instanceof Error ? error.message : 'Internal error' } });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base: `http://${host}`, host, launcherSecret: options.launcherSecret,
    swap(next) { runtime = next; handle = createIdentityRouteHandler(runtime); },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

// Synthetic interfaces for disposable fixtures only. The description convention is
// test-owned input to an in-process issuer, never an HTTP or production authority.
export const syntheticHostEntryAuthority: HostEntryAuthority = {
  authorize: async ({ description }) => ({ admin: !description.endsWith('[content-only]'), valid: () => true }),
};
export const syntheticNativeConfirmation: NativeConfirmation = {
  confirm: async () => ({ valid: () => true }),
};
