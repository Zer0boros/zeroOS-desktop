import { qualification, requiredIdentity } from './qualificationStartup.js';
import { routeErrorBody } from "./routeErrorResponse.js";
import {InvitationKeyCleanup} from './identityMobileInvitations.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {acquireDataRootMutation} from './dataRoot.js';
import {composeApplicationIdentity} from './applicationIdentity.js';
import {resolveContentPartitionHttp} from './contentPartitionHttp.js';
import type {ContentScope} from './contentPartition.js';
import {nativeEffects} from './nativeEffects.js';
import {streamUpload} from "./uploadBody.js";
import { observeChatShutdown } from './chatRequests.js';
import {bindMediaModelLibrary} from './mediaModelBindings.js';
import {getSelectedMediaModels,resolveMediaSelection,refreshMediaAvailability,captureMediaRequest} from './modelLibrary.js';
import {setMediaWorkspace} from './mediaWorkspace.js';
import { HostEntry } from './hostEntry.js';
import { identityProofFailure, checkIdentityBody, closedIdentityContext } from './identityHttp.js';
import { createIdentityEntryHandler, isNativeEntryPath, isBrowserEntryPath } from './routes/identityEntry.js';
import { cookieValue,identityCookieName,trustedFrontendOrigin,surfaceRouteAllowed } from './requestGuard.js';
import { admitIdentityRoute, fenceIdentityDelivery, classifyIdentityRoute } from './identityAdmission.js';
import { initializeLauncherRecoveryObserver } from './codingWorkspaceRecoveryBootstrap.js';
import { shutdownForSignal } from "./signalShutdown.js";
import http from "node:http";
import { URL } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { startupMark } from "../scripts/startupTrace.mjs";

import * as supervisor from "./supervisor.js";

import {
  requiresJsonContentType,
  requiresSession,
  browserLauncherCookie,
  validateLocalRequest,
  validateSessionCredential,
  TRUSTED_UI_ORIGIN,
  CONTENT_UI_ORIGIN,
} from "./requestGuard.js";
import type { RouteContext, RouteHandler } from "./routes/types.js";
import { handle as handleSession } from "./routes/session.js";
import { handle as handleBiovault } from "./routes/biovault.js";
import { handle as handleCore } from "./routes/core.js";
import { handleStatus as handleLifecycleStatus, handleTransitions as handleLifecycleTransitions } from "./routes/lifecycle.js";
import { backup } from "./backup.js";
import { handle as handleBackup } from "./routes/backup.js";
import { cancelModelTester, recoverModelTesterAfterRuntimeStop } from "./modelTesterRuntime.js";
import { observeMediaReadiness, observeTextReadiness, prepareStartupChat, requireApprovedMacModels, stopApprovedModels } from "./roleModels.js";
import { handleModelLibrary } from "./routes/modelLibrary.js";
import { handleInstallationDiagnostics } from "./routes/installationDiagnostics.js";
import { pairedStudioDiagnosticsSession } from "./installationDiagnostics.js";
import { INSTALLATION_DIAGNOSTICS_PATH } from "../shared/contracts/installationDiagnostics.js";
import { handleImportedSkills } from "./routes/importedSkills.js";
import { importedSkillsConfigurationGuard } from './importedSkillsAdmission.js';
import { modelLibraryAdminAdmission } from './modelLibraryAdmin.js';
import { handle as handleConversations } from "./routes/conversations.js";
import { handle as handleMemory } from "./routes/memory.js";
import { handle as handleContinuity } from "./routes/continuity.js";
import { handle as handlePermissions } from "./routes/permissions.js";
import { handle as handleStorage } from "./routes/storage.js";
import { handle as handleDeployment } from "./routes/deployment.js";
import { handle as handleRam } from "./routes/ram.js";
import { handle as handleKnowledge } from "./routes/knowledge.js";
import { handle as handleCoding } from "./routes/coding.js";
import { handleStatus as handleModelStatus, handleControl as handleModelControl } from "./routes/models.js";
import { handle as handleAssets } from "./routes/assets.js";
import { handle as handleProjects } from "./routes/projects.js";
import { handle as handleAiRuntime } from "./routes/aiRuntime.js";
import { handle as handleDataRoot } from "./routes/dataRoot.js";
import { dispatchRoutes } from "./routes/dispatch.js";
import { takeLauncherSession } from "./launcherSession.js";
import { createBrowserLauncherSession, LAUNCHER_ENTRY_HEADER } from "./browserLauncherSession.js";
import { createIdentityRouteHandler, isIdentityPath } from "./routes/identity.js";

import { stagedApiTransport } from './maintenanceApiStartup.js';

const HOST = "127.0.0.1";
const PORT = Number(process.env.ZEROOS_API_PORT ?? 8787);
const staged = stagedApiTransport();
let listenerPort = staged?.port ?? PORT;
// REVIEW2 L4: read once, then removed from process.env so no child process inherits it.
const SESSION_SECRET = takeLauncherSession() ?? randomBytes(32).toString("base64url");
let sessionBootstrapLogged = false;
// Closed release selection; missing required Identity never falls back to disabled.
// Enabling it still requires independent review, native and recovery qualification.
const hostEntry = new HostEntry({onMediaWorkspace: setMediaWorkspace, storeId:()=>identity.snapshot()?.storeId??null,epoch: () => identity.hostEntryEpoch(), onLoss: () => identity.endHostAdmin()});
const {identity, privateAccess, preview, p3Access} = await composeApplicationIdentity(requiredIdentity, qualification, hostEntry);
function issueLauncherCookie() {
  if (!sessionBootstrapLogged) {
    sessionBootstrapLogged = true;
    console.log(`[startup] session_bootstrap_available ${new Date().toISOString()}`);
    startupMark('session_bootstrap_available');
  }
  return browserLauncherCookie(SESSION_SECRET);
}
const browserLauncherSession=createBrowserLauncherSession({identityDisabled:()=>identity.state==='disabled',
  launcherSecret:SESSION_SECRET,issueCookie:issueLauncherCookie});
const invitationKeyCleanup=new InvitationKeyCleanup({
  candidates:()=>[...identity.invitationKeyCleanupCandidates(),...identity.deviceKeyMintCleanupCandidates(),...identity.selfDeleteNetworkCandidates()],
  // Compact explicitly cancelled accounts and completed deletion shells once linked work has settled.
  sweep:{pending:()=>identity.hiddenAccountPurgeCandidates(),run:()=>identity.sweepHiddenAccounts()},
  acquire:async()=>{
    const lease=ordinaryOperations.acquireBackground();if(!lease)return null;
    const releaseRoot=acquireDataRootMutation();if(!releaseRoot){lease.release();return null;}
    try{await lease.prepare();return ()=>{releaseRoot();lease.release();};}
    catch{releaseRoot();lease.release();return null;}
  }
});
invitationKeyCleanup.start();
supervisor.bindPrivateAccess(privateAccess);
backup.bindIdentity(identity);
nativeEffects.bind(identity);
// RB3 phone phase 1: only the disposable preview is manual-services; the installed production build keeps automatic entry Start.
const handleEntry = createIdentityEntryHandler(identity, hostEntry, observeChatShutdown, preview && !('kind' in preview) ? preview.assertCurrent : undefined, {
  observe: backup.backupFolder,
  async choose(folder, action, valid) {
    if (action === 'default') return backup.chooseDefaultFolder(folder, valid);
    const result = await backup.startAtFolder(folder, valid);
    if (!result.accepted) throw new Error(result.status.error ?? 'Backup is busy. Try again after the current operation settles.');
  },
}, issueLauncherCookie, browserLauncherSession.mint);
hostEntry.attachEnvironment();
const handleIdentity = createIdentityRouteHandler(identity, requiredIdentity??undefined,supervisor.withStoppedHostConfiguration);

startupMark("application_module_body");
startupMark("server_composition_begin");

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body, null, 2);

  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": res.getHeader("Access-Control-Allow-Origin") ?? TRUSTED_UI_ORIGIN,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": `Content-Type, X-Filename, X-Zeroos-Proof, ${LAUNCHER_ENTRY_HEADER}`,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  });

  res.end(payload);
}

async function readJson(
  req: http.IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const maxBytes = 48 * 1024 * 1024;

  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes) throw new Error("Request body exceeds the 48 MB local API limit.");
    chunks.push(buffer);
  }

  const body = Buffer.concat(chunks, bytes);
  checkIdentityBody(req, createHash("sha256").update(body).digest("hex"));
  if (chunks.length === 0) return {};

  return JSON.parse(body.toString("utf8")) as Record<
    string,
    unknown
  >;
}

async function handleApiRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  if(trustedFrontendOrigin(req.headers.origin)){res.setHeader('Access-Control-Allow-Origin',req.headers.origin);res.setHeader('Vary','Origin');}
  const requestGuard = validateLocalRequest(req.headers, `${HOST}:${listenerPort}`);
  if (!requestGuard.ok) {
    sendJson(res, 403, {
      ok: false,
      code: "ZEROOS-REQUEST-GUARD-001",
      error: { message: requestGuard.message },
    });
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": res.getHeader("Access-Control-Allow-Origin") ?? TRUSTED_UI_ORIGIN,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": `Content-Type, X-Filename, X-Zeroos-Proof, ${LAUNCHER_ENTRY_HEADER}`,
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    });
    res.end();
    return;
  }

  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${listenerPort}`);
    if(!surfaceRouteAllowed(req.headers.origin,req.method??'',url.pathname)){sendJson(res,403,{ok:false,error:{message:'ZER0 has content authority only.'}});return;}

    if (requiresJsonContentType(url.pathname, req.method ?? "") && !req.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      sendJson(res, 415, {
        ok: false,
        code: "ZEROOS-REQUEST-GUARD-002",
        error: { message: "Mutating API requests must use application/json." },
      });
      return;
    }

    if (url.pathname === '/session' && trustedFrontendOrigin(req.headers.origin)) res.setHeader('Access-Control-Allow-Credentials','true');
    if (browserLauncherSession.handle({req,res,url,sendJson})) return;

    if (isNativeEntryPath(url.pathname) || isBrowserEntryPath(url.pathname)) {
      await handleEntry({req, res, url, sendJson, readJson}); return;
    }
    const closedContext=closedIdentityContext(identity,req,url);
    if(closedContext){sendJson(res,200,closedContext);return;}
    if (requiresSession(url.pathname, req.method ?? "")) {
      const session = validateSessionCredential(req.headers, SESSION_SECRET);
      if (!session.ok) {
        sendJson(res, 401, {
          ok: false,
          code: "ZEROOS-SESSION-001",
          error: { message: session.message },
        });
        return;
      }
    }

    const refusal = identityProofFailure(identity, req, url, isIdentityPath(url.pathname));
    if (refusal) {
      sendJson(res, refusal.status, refusal.body);
      return;
    }

    // Identity owns its own admission and must stay reachable (revocation) regardless of
    // model lifecycle admission; it touches no data-root content.
    if (isIdentityPath(url.pathname)) {
      await handleIdentity({ req, res, url, sendJson, readJson });
      return;
    }

    const admission = admitIdentityRoute(identity, req.method ?? '', url.pathname, cookieValue(req.headers.cookie, identityCookieName(req.headers.origin)));
    if (admission.status !== 200) {
      sendJson(res, admission.status, { ok: false, code: 'ZEROOS-IDENTITY-CONTENT', error: { message: admission.reason } });
      return;
    }
    if (admission.ticket) fenceIdentityDelivery(res, admission.ticket);

    const checkUploadAdmission = admission.ticket ? () => {
      if (req.aborted || res.destroyed || !admission.ticket!.valid()) throw new Error("Upload admission ended. Re-enter zeroOS and retry.");
    } : undefined;
    const effectAbort=new AbortController();
    req.once('aborted',()=>effectAbort.abort());
    res.once('close',()=>{if(!res.writableFinished)effectAbort.abort();});
    // Required composition supplies the root already pinned at startup. Legacy
    // disabled/qualification composition retains the explicit Studio adapter.
    let contentScope:ContentScope|undefined;
    if(admission.ticket&&requiredIdentity&&classifyIdentityRoute(req.method??'',url.pathname)==='content'){
      const resolved=await resolveContentPartitionHttp(admission.ticket,requiredIdentity,effectAbort.signal);
      if(!resolved.ok){sendJson(res,resolved.status,resolved.body);return;}
      contentScope=resolved.scope;
    }
    const pickerBinding=requiredIdentity;
    const adminTicket = url.pathname === '/tools/imported-skills' && req.headers.origin === TRUSTED_UI_ORIGIN &&
      admission.ticket?.session.context === 'admin' && admission.ticket.session.audience === 'host-local' &&
      admission.ticket.session.hostCeiling === 'admin' ? admission.ticket : undefined;
    const checkSkillConfiguration = adminTicket && pickerBinding ? importedSkillsConfigurationGuard(pickerBinding) : undefined;
    const diagnosticSession = admission.ticket?.session;
    const diagnosticScope = contentScope;
    const diagnosticAdmission = req.method==='GET' && url.pathname===INSTALLATION_DIAGNOSTICS_PATH && !url.search &&
      req.headers.origin===CONTENT_UI_ORIGIN && pairedStudioDiagnosticsSession(diagnosticSession) && diagnosticScope?.principal==='studio' &&
      pickerBinding?.selection.scope==='production' && checkUploadAdmission ? {
        home:pickerBinding.selection.home,
        configuration:pickerBinding.selection.configurationDirectory,
        root:pickerBinding.selection.root,
        check:() => {
          checkUploadAdmission();
          diagnosticScope.check();
          pickerBinding.assertRoot(pickerBinding.selection.root);
        },
      } : undefined;
    const context: RouteContext = {
      contentScope,
      modelLibraryAdminAdmission: url.pathname === '/model-library' || url.pathname === '/model-library/tester'
        ? modelLibraryAdminAdmission(req.headers.origin, admission.ticket, pickerBinding) : undefined,
      installationDiagnosticsAdmission:diagnosticAdmission,
      importedSkillAdmission: adminTicket && checkSkillConfiguration && checkUploadAdmission ? {
        owner: adminTicket.session.id,
        check: () => {
          checkUploadAdmission();
          checkSkillConfiguration();
        },
      } : undefined,
      requestBackupFolderPicker: admission.ticket && pickerBinding && req.headers.origin===TRUSTED_UI_ORIGIN &&
        admission.ticket.session.context==='admin' && admission.ticket.session.audience==='host-local' && admission.ticket.session.hostCeiling==='admin'
        ? () => hostEntry.requestBackupFolderPicker(()=>{
          if(!admission.ticket!.valid()||effectAbort.signal.aborted)throw Error('Backup folder request ended.');
          pickerBinding.assertRoot(pickerBinding.selection.root);
          if(!['ready','active'].includes(supervisor.status().lifecycle))throw Error('Backup folder request is unavailable.');
        },effectAbort.signal) : undefined,
      confirmEffect: admission.ticket ? effect => identity.confirmEffect(admission.ticket!,effect,effectAbort.signal) : undefined,
      checkUploadAdmission,
      req,
      res,
      url,
      sessionSecret: SESSION_SECRET,
      sendJson,
      readJson,
      streamUpload: (request, destination, maxBytes) => streamUpload(request, destination, maxBytes, checkUploadAdmission),
    };

    const routeHandlers: readonly RouteHandler[] = [
      handleSession,
      handleBiovault,
      handleCore,
      handleLifecycleStatus,
      handleBackup,
      handleLifecycleTransitions,
      handleModelLibrary,
      handleInstallationDiagnostics,
      handleImportedSkills,
      handleConversations,
      handleMemory,
      handleContinuity,
      handlePermissions,
      handleStorage,
      handleDeployment,
      handleRam,
      handleKnowledge,
      handleCoding,
      handleModelStatus,
      handleAssets,
      handleProjects,
      handleModelControl,
      handleAiRuntime,
      handleDataRoot,
    ];

    await hostEntry.duringLifecycleRequest(req.method, url.pathname, async () => {
      await dispatchRoutes(context, routeHandlers);
      if (req.method === 'POST' && url.pathname === '/lifecycle/stop' && res.statusCode === 202) {
        // Keep new native material fenced beyond an immediate 202. Failed Stop
        // retains the existing Admin; clean OFF retires it before launcher exit.
        await hostEntry.completeAcceptedStop(supervisor.waitForCurrentStop(), supervisor.hasCompletedShutdown);
      }
    });
  } catch (error) {
    sendJson(res, 500, routeErrorBody(error));
  }
}

const server = staged?.server ?? http.createServer(handleApiRequest);

await initializeLauncherRecoveryObserver();
await supervisor.preparePreviewManagementSession(preview);
startupMark("server_composition_ready");
startupMark("listen_begin");
requireApprovedMacModels();
bindMediaModelLibrary({getSelectedMediaModels,resolveMediaSelection,refreshMediaAvailability,captureMediaRequest});
supervisor.bindModelSelectionLifecycle({
  prepareStartupChat,
  observeTextReadiness,
  observeMediaReadiness,
  stopWorkers: stopApprovedModels,
  cancelTester: cancelModelTester,
  recoverTester: recoverModelTesterAfterRuntimeStop,
});
function onListening() {
  console.log(`[startup] control_plane_listening ${new Date().toISOString()}`);
  startupMark('control_plane_listening');
  console.log(`zeroOS API listening at http://${HOST}:${listenerPort}`);
  // Owner t519u (2026-10-30): Start brings the phone connection up by itself. Only a selected,
  // provisioned private connection is opened; it stays text and Projects until models are ready.
  // RB3 phone phase 2: the installed build has ONE start mode (OFF, at process start) also with replies on; readiness is per request.
  if(preview&&('kind' in preview||preview.personalReplies!==true)&&privateAccess.selected!==false){
    try{preview.assertProvisioned();}catch{console.log('[private] phone connection not set up; skipped');return;}
    void supervisor.startPrivateAccess(()=>{preview.assertCurrent();preview.assertProvisioned();},false).then(()=>console.log(p3Access?'[private] local private services started; phone link waiting for ready':'[private] phone connection ready'),()=>console.log('[private] phone connection did not start'));
  }
}

if (staged) staged.register(handleApiRequest,onListening);
else server.listen(PORT, HOST, () => {
  const address = server.address();
  if (address && typeof address !== 'string') listenerPort = address.port;
  onListening();
});

async function shutdownControlPlane(signal: string) {
  hostEntry.close();
  console.log(`\n${signal} received. Stopping managed zeroOS runtime...`);
  await invitationKeyCleanup.stop();
  try {
    await shutdownForSignal();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }
  // After safety Shutdown only, bounded; a failure leaves the auth run open (R4).
  try {
    await privateAccess.stop();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }
  await identity.close({ timeoutMs: 2_000 }).catch((error) => console.error(error));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGINT", () => void shutdownControlPlane("SIGINT"));
process.once("SIGTERM", () => void shutdownControlPlane("SIGTERM"));
