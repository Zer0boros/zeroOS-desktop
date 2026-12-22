import {conversationPartitionAccess,personalConversationRoute,personalProjectRoute} from '../contentPartition.js';
import {isPersonalPrincipal} from '../../shared/contracts/registeredPrincipals.js';
import {personalRouteAllowed} from '../identity.js';
import {isProductControlRoute} from './codingProductActionRoute.js';
import {isCallerStopRoute} from './codingCaller.js';
import {isThreadExpiryRoute} from './codingExpiryRoute.js';
import { isWorkspaceRecoveryRoute } from './codingRecoveryRoute.js';
import { withProjectArchiveBoundary } from "../projectArchiveBoundary.js";
import { assertProjectArchiveSettled } from "../projectArchiveTransition.js";
import { readConfig } from "../config.js";
import { ConfigurationError } from "../configErrors.js";
import { ordinaryOperations } from "../ordinaryOperations.js";
import type { RouteContext, RouteHandler } from "./types.js";
import { acquireDataRootMutation } from "../dataRoot.js";
import { CONTENT_UI_ORIGIN } from "../requestGuard.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ROOT_TRANSITIONS = new Set(['/config/data-root', '/data-root/create', '/data-root/adopt', '/data-root/repair', '/data-root/move']);
// These GETs perform a write probe, initialize a data-root directory, or
// persist telemetry as part of their existing read path.
const DATA_ROOT_WRITING_GETS = new Set([
  "/lifecycle/purge-clock",
  "/data-root/status",
  "/storage/telemetry",
  "/assets",
  "/biovault",
  "/biovault/health",
  "/projects",
  "/knowledge",
  "/lifecycle/audit",
  "/backup/status",
]);

// Transitions own their own drains. The synchronous runtime cancellation control remains available while draining.
// Coding cancellation writes an audit record and therefore takes ordinary ownership.
const CONTROL_POSTS = new Set([
  '/lifecycle/start', '/lifecycle/stop', '/lifecycle/restart', '/lifecycle/recover',
  '/bootstrap/start', '/bootstrap/tick', '/ai-runtime/cancel',
]);

// Only the canonical recovery read bypasses NEW-work admission. Serving views,
// subpaths and extra/duplicate query parameters keep ordinary admission.
function isCanonicalObservation(context: RouteContext): boolean {
  const { searchParams, pathname } = context.url;
  return context.req.method === 'GET' && pathname === '/conversations'
    && [...searchParams.keys()].length === 1
    && ['user', 'advanced', 'admin'].includes(searchParams.get('access') ?? '');
}

function isScheduledHistoryRead({req,url}: RouteContext): boolean {
  const query = url.searchParams;
  return req.method === 'GET' && url.pathname === '/conversations' && req.headers?.origin === CONTENT_UI_ORIGIN
    && query.size === 3 && query.get('refresh') === 'scheduled'
    && ['user','advanced','admin'].includes(query.get('access') ?? '')
    && ['zer0','zeroos'].includes(query.get('experience') ?? '');
}

function needsOrdinaryLease(context: RouteContext): boolean {
  if (isProductControlRoute(context.req.method,context.url)||isCallerStopRoute(context.req.method,context.url)||isWorkspaceRecoveryRoute(context.req.method,context.url)||isThreadExpiryRoute(context.req.method,context.url))return false;
  if (context.url.pathname === '/data-root/browse' || context.req.method === 'POST' && context.url.pathname === '/backup/choose-folder' && !context.url.search) return false;
  const method = (context.req.method ?? '').toUpperCase();
  if (method === 'POST' && ROOT_TRANSITIONS.has(context.url.pathname)) return false;
  if (method === 'POST' && CONTROL_POSTS.has(context.url.pathname)) return false;
  if (context.url.pathname === '/data-root/move') return MUTATING_METHODS.has(method);
  return MUTATING_METHODS.has(method) || (method === 'GET' && (
    context.url.pathname.startsWith("/conversations") || DATA_ROOT_WRITING_GETS.has(context.url.pathname)
    || context.url.pathname.startsWith('/assets/') || context.url.pathname.startsWith('/biovault/')));
}

function needsDataRootLease(context: RouteContext): boolean {
  // Health and the declared availability reads remain usable during a stopped
  // owner's native confirmation. Availability takes its own root lease only
  // when the Supervisor is running and observing actual model files.
  if (context.req.method === 'GET') {
    if (context.url.pathname === '/health' && !context.url.search) return false;
    if (context.url.pathname === '/runtime/availability' &&
        ['', '?schema=1', '?schema=2'].includes(context.url.search)) return false;
  }
  if (isProductControlRoute(context.req.method,context.url)||isCallerStopRoute(context.req.method,context.url)||isWorkspaceRecoveryRoute(context.req.method,context.url)||isThreadExpiryRoute(context.req.method,context.url))return false;
  if (context.url.pathname === '/data-root/browse' || context.req.method === 'POST' && context.url.pathname === '/backup/choose-folder' && !context.url.search) return false;
  const method = (context.req.method ?? "").toUpperCase();
  if (method === 'POST' && ROOT_TRANSITIONS.has(context.url.pathname)) return false;
  // Reads may resolve the root more than once across awaits. Pin their identity
  // without taking an OFF mutation lease or dirtying the marker.
  return MUTATING_METHODS.has(method) || method === 'GET';
}

/** Run the registered handlers in their declared order and preserve the
 * existing not-found response when none claims the request. */
export async function dispatchRoutes(
  context: RouteContext,
  handlers: readonly RouteHandler[],
): Promise<boolean> {
  const scopeCurrent=()=>{
    try {context.contentScope?.check();return true;}
    catch {
      context.sendJson(context.res,403,{ok:false,code:'ZEROOS-CONTENT-PARTITION',error:{message:'Content partition or feature unavailable.'}});
      return false;
    }
  };
  // RB3 L3: every phone principal (Owner's own devices and registered people) is held to the Personal route set, and a
  // registered person additionally to their per-person feature switches. One shared check with the private listener.
  const personal = context.contentScope !== undefined && isPersonalPrincipal(context.contentScope.principal);
  if (context.contentScope) {
    try {
      conversationPartitionAccess(context.contentScope);
      if (personal && (!personalConversationRoute(context.req.method,context.url)&&!personalProjectRoute(context.req.method,context.url) || !personalRouteAllowed(context.contentScope,context.url.pathname))) throw Error('Personal feature unavailable.');
    } catch {
      context.sendJson(context.res,403,{ok:false,code:'ZEROOS-CONTENT-PARTITION',error:{message:'Content partition or feature unavailable.'}});
      return true;
    }
  }
  // Decide synchronously before taking either lease. A delayed timer must never
  // open an OFF management session. Running reads still take the ordinary lease.
  if (isScheduledHistoryRead(context) && !ordinaryOperations.isRunning()) {
    if (!scopeCurrent()) return true;
    context.sendJson(context.res,200,{ok:true,data:{deferred:true}});
    return true;
  }
  const canonicalObservation = isCanonicalObservation(context);
  const ownsOrdinary = !canonicalObservation && needsOrdinaryLease(context);
  const ordinary = ownsOrdinary ? ordinaryOperations.acquire() : null;
  if (ownsOrdinary && !ordinary) {
    context.sendJson(context.res, 409, { ok: false, code: 'ZEROOS-ORDINARY-ADMISSION-CLOSED',
      error: { message: 'This operation is unavailable while a lifecycle transition is draining or validating state.' } });
    return true;
  }
  const needsLease = needsDataRootLease(context);
  const lease = needsLease ? acquireDataRootMutation() : null;
  if (needsLease && !lease) {
    ordinary?.release();
    context.sendJson(context.res, 409, {
      ok: false,
      code: "ZEROOS-DATA-ROOT-MOVE-CONFLICT",
      error: { message: "This operation is paused while the zeroOS data root is being moved. Try again when it finishes." },
    });
    return true;
  }

  try {
    const dispatch = async () => {
      if (!personal && (ownsOrdinary || canonicalObservation)) {
        const archiveRoot = (await readConfig()).dataRoot;
        try { await assertProjectArchiveSettled(archiveRoot); }
        catch (error) {
          context.sendJson(context.res, 409, { ok: false, error: { message: error instanceof Error ? error.message : 'Project transition requires recovery.' } });
          return true;
        }
      }
      if(!scopeCurrent())return true;
      await ordinary?.prepare();
      if(!scopeCurrent())return true;
      for (const handler of handlers) {
        if (await handler({ ...context, ordinaryLease: ordinary ?? undefined })) return true;
      }

      context.sendJson(context.res, 404, {
        ok: false,
        error: { message: "Not found" },
      });
      return false;
    };
    // Hold the same boundary across intent validation AND the awaited read.
    // Root pinning remains outside it; Archive drains ordinary work before entry.
    return await (!personal && canonicalObservation ? withProjectArchiveBoundary(dispatch) : dispatch());
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    context.sendJson(context.res, error.kind === "invalid_write" ? 400 : 500, {
      ok: false, code: error.code, error: { kind: error.kind, message: error.message },
    });
    return true;
  } finally {
    lease?.();
    ordinary?.release();
  }
}
