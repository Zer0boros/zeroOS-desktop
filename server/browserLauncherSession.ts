import {createHash,randomBytes} from 'node:crypto';
import {SESSION_HEADER_NAME,TRUSTED_UI_ORIGIN,trustedFrontendOrigin,validateBrowserSession,validateSessionCredential} from './requestGuard.js';
import type {RouteContext} from './routes/types.js';

export const LAUNCHER_ENTRY_HEADER = 'x-zeroos-launcher-entry';
const entryLifetimeMs = 60_000;
const entryCapacity = 16;
const entryPattern = /^[A-Za-z0-9_-]{43}$/;
const digest = (entry: string) => createHash('sha256').update(entry).digest('hex');

export function createBrowserLauncherSession(options: {
  identityDisabled: () => boolean;
  launcherSecret: string;
  issueCookie: () => string;
  now?: () => number;
}) {
  const entries = new Map<string, number>();
  const now = options.now ?? (() => performance.now());

  function mint(): string | undefined {
    if (!options.identityDisabled()) return;
    const timestamp = now();
    for (const [key, expires] of entries) if (expires <= timestamp) entries.delete(key);
    if (entries.size >= entryCapacity) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    const entry = randomBytes(32).toString('base64url');
    entries.set(digest(entry), timestamp + entryLifetimeMs);
    return entry;
  }

  function handle({req,res,url,sendJson}: Pick<RouteContext,'req'|'res'|'url'|'sendJson'>): boolean {
    if (req.method === 'POST' && url.pathname === '/session/entry') {
      if (!options.identityDisabled()) {
        sendJson(res, 404, {ok:false});
        return true;
      }
      if (url.search || req.headers.origin !== undefined || req.headers.cookie !== undefined ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') ||
        Object.keys(req.headers).some(header => header.startsWith('sec-fetch-')) ||
        !validateSessionCredential({[SESSION_HEADER_NAME]:req.headers[SESSION_HEADER_NAME]},options.launcherSecret).ok) {
        sendJson(res, 403, {ok:false});
        return true;
      }
      sendJson(res, 200, {entry:mint()});
      return true;
    }
    if (req.method !== 'GET' || url.pathname !== '/session') return false;
    const supplied = req.headers[LAUNCHER_ENTRY_HEADER];
    if (supplied !== undefined) {
      if (options.identityDisabled() && !url.search && req.headers.origin === TRUSTED_UI_ORIGIN &&
          typeof supplied === 'string' && entryPattern.test(supplied)) {
        const key = digest(supplied);
        const expires = entries.get(key);
        if (expires !== undefined) {
          entries.delete(key);
          if (expires > now()) {
            res.writeHead(204, {'Cache-Control':'no-store','Set-Cookie':options.issueCookie()});
            res.end();
            return true;
          }
        }
      }
      sendJson(res, 401, {ok:false,code:'ZEROOS-SESSION-001',error:{message:'Local entry has ended. Open zeroOS again.'}});
      return true;
    }
    const credential = validateBrowserSession(req.headers, options.launcherSecret);
    if (!credential.ok) {
      sendJson(res, trustedFrontendOrigin(req.headers.origin) ? 401 : 403, {
        ok:false,code:'ZEROOS-SESSION-001',error:{message:credential.message},
      });
      return true;
    }
    res.writeHead(204, {'Cache-Control':'no-store'});
    res.end();
    return true;
  }
  return {mint,handle};
}
