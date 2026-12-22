// TEST/DEVELOPMENT ONLY. Real production AppShell, request guard, Identity routes,
// classifier and actual content/lifecycle handlers and Supervisor. Disposable corpus;
// model/process observations use the existing isolated lifecycle fixture only. No models, native proof or production index import.
import { mkdtempSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
const root = mkdtempSync('/private/tmp/zero-identity-recovery-');
for (const [key, name] of Object.entries({ HOME: 'home', TMPDIR: 'tmp', XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state', ZEROOS_DATA_ROOT: 'root' })) {
  mkdirSync(join(root, name)); process.env[key] = join(root, name);
}
const { fixture, supervisor } = await import('../../server/codingWorkspaceLifecycle.fixture.js');
const corpus = await fixture();
const lifecycle = await import('../../server/routes/lifecycle.js');
const session = await import('../../server/routes/session.js');
const core = await import('../../server/routes/core.js');
const conversations = await import('../../server/routes/conversations.js');
const projects = await import('../../server/routes/projects.js');
const { dispatchRoutes } = await import('../../server/routes/dispatch.js');
const { createIdentityRuntime, initializeIdentityStore, durableIdentityIO } = await import('../../server/identity.js');
const { readJson, sendJson, syntheticHostEntryAuthority, syntheticNativeConfirmation } = await import('../../server/identity.fixture.js');
const { validateLocalRequest, validateSessionCredential, requiresJsonContentType, cookieValue, SESSION_COOKIE_NAME } = await import('../../server/requestGuard.js');
const { IDENTITY_COOKIE_NAME } = await import('../../shared/contracts/identity.js');
const { createIdentityRouteHandler, isIdentityPath } = await import('../../server/routes/identity.js');
const { admitIdentityRoute, fenceIdentityDelivery } = await import('../../server/identityAdmission.js');
const ai = await import('../../server/routes/aiRuntime.js');
const directory = join(corpus.root, 'identity');
await initializeIdentityStore(directory);
let clock = Date.now(), failWrite = false, mode = 'held';
const lifetimes = { admin: { idleMs: 600000, absoluteMs: 1200000 }, personal: { idleMs: 600000, absoluteMs: 1200000 } };
const options = { directory, reviewTtlMs: 60000, listenerAudience: 'host-local' as const, lifetimes, now: () => clock, hostEntryAuthority: syntheticHostEntryAuthority, nativeConfirmation: syntheticNativeConfirmation,
  io: { read: durableIdentityIO.read, write: async (dir: string, bytes: string) => { if (failWrite) throw new Error('synthetic write failure'); await durableIdentityIO.write(dir, bytes); } } };
let runtime = createIdentityRuntime(options); await runtime.open(); await runtime.applyRestoreHold('Synthetic restore hold');
let hostSession: { token: string; sessionId: string } | undefined = await runtime.issueHostSession({ description: 'SYNTHETIC host proof' });
let identityHandler = createIdentityRouteHandler(runtime);
const launcher = randomBytes(32).toString('base64url');
const cookie = (res: http.ServerResponse) => res.setHeader('Set-Cookie', [`${SESSION_COOKIE_NAME}=${launcher}; HttpOnly; SameSite=Strict; Path=/`, `${IDENTITY_COOKIE_NAME}=${hostSession?.token ?? ''}; HttpOnly; SameSite=Strict; Path=/`]);

let observationFault = '', wrongService = false;
let finishChat: (()=>void) | undefined;
const requests: { path: string; method: string; status: number; stopBody?: unknown }[] = [];
const api = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1:8787');
  let stopBody: unknown;
  res.on('finish', () => { const row = { ...(url.pathname==='/lifecycle/stop'?{stopBody}:{}), path: url.pathname, method: req.method ?? '', status: res.statusCode }; requests.push(row); appendFileSync(join(root, 'requests.jsonl'), JSON.stringify(row) + '\n'); });
  res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:8080'); res.setHeader('Access-Control-Allow-Credentials', 'true'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (!validateLocalRequest(req.headers, '127.0.0.1:8787').ok) return sendJson(res, 403, { ok: false });
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (url.pathname === '/health' && wrongService) return sendJson(res,200,{ok:true,service:'synthetic-other-service'});
  if (url.pathname === '/health') { await core.handle({req,res,url,sendJson,readJson,sessionSecret:launcher,streamUpload:async()=>0}); return; }
  if (url.pathname === '/session') { if(req.headers.origin!=='http://127.0.0.1:8080')return sendJson(res,403,{ok:false});cookie(res);res.writeHead(204,{'Cache-Control':'no-store'});res.end();return; }
  if (!validateSessionCredential(req.headers, launcher).ok) return sendJson(res, 401, { ok: false });
  if (requiresJsonContentType(url.pathname, req.method ?? '') && !req.headers['content-type']?.startsWith('application/json')) return sendJson(res, 415, { ok: false });
  try {
    const ctx = { req, res, url, sendJson: (response:http.ServerResponse,code:number,body:unknown)=>{
      // Negative-only observation corruption after the actual handler. Never a happy-path stub.
      if(url.pathname==='/ai-runtime/requests'&&code===200&&observationFault){
        const value=body as {sessionId:string;requests:unknown[]};
        body=observationFault==='stale'?{...value,sessionId:'synthetic-stale'}:{...value,requests:[null]};
      }
      sendJson(response,code,body);
    }, readJson:async(request:http.IncomingMessage)=>{const body=await readJson(request);if(url.pathname==='/lifecycle/stop')stopBody=body;return body;}, sessionSecret: launcher, streamUpload: async () => { throw new Error('No uploads'); } };
    if (isIdentityPath(url.pathname)) {
      const held = Boolean(runtime.snapshot()?.accounts[0].hold);
      let output: { code: number; body: unknown } | undefined;
      await identityHandler({ ...ctx, sendJson: (_response, code, body) => { output = { code, body }; } });
      if (held && !runtime.snapshot()?.accounts[0].hold) {
        hostSession = await runtime.issueHostSession({ description: 'SYNTHETIC fresh entry after confirmed operation' });
        cookie(res);
      }
      if (output) sendJson(res, output.code, output.body);
      return;
    }
    const admission = admitIdentityRoute(runtime, req.method ?? '', url.pathname, cookieValue(req.headers.cookie, IDENTITY_COOKIE_NAME));
    if (admission.status !== 200) return sendJson(res, admission.status, { ok: false, error: { message: admission.reason } });
    if (admission.ticket) fenceIdentityDelivery(res, admission.ticket);
    if (await dispatchRoutes(ctx, [session.handle, lifecycle.handleStatus, lifecycle.handleTransitions, ai.handle, conversations.handle, projects.handle, core.handle])) return;
    return sendJson(res, 404, { ok: false, error: { message: 'Outside disposable scenario' } });
  } catch (error) { if (!res.headersSent) sendJson(res, 500, { ok: false, error: { message: String(error) } }); }
});
await new Promise<void>((resolve, reject) => { api.once('error', reject); api.listen(8787, '127.0.0.1', resolve); });
const { createServer } = await import('vite');
const vite = await createServer({ configFile: false, plugins: [(await import('@vitejs/plugin-react')).default(), (await import('@tailwindcss/vite')).default()], resolve: { alias: { '@': new URL('../../src', import.meta.url).pathname } }, cacheDir: join(root, 'cache', 'vite'), server: { host: '127.0.0.1', port: 8080, strictPort: true } });
await vite.listen();
console.log(JSON.stringify({ ready: true, root, url: 'http://127.0.0.1:8080' }));
createInterface({ input: process.stdin }).on('line', line => { void (async () => {
  const command = JSON.parse(line); mode = command.mode;
  if(mode==='wrong-service')wrongService=true;
  if(mode==='right-service')wrongService=false;
  if(mode==='seed'){const owner=await import('../../server/conversations.js');const workspace=(await owner.loadWorkspace('admin')).workspace;await owner.saveWorkspace('admin',[{id:'synthetic-cache',title:'SYNTHETIC PRIVATE CACHE',createdAt:1,updatedAt:1,messages:[{id:'q',role:'user',content:'SYNTHETIC PRIVATE CACHE',createdAt:1}]}],'synthetic-cache',workspace.revision);}
  if (mode === 'reset') { wrongService=false;observationFault='';finishChat?.();finishChat=undefined; failWrite=false; await runtime.close({timeoutMs:100}); runtime=createIdentityRuntime(options); await runtime.open(); await runtime.applyRestoreHold('Synthetic reset hold'); hostSession=await runtime.issueHostSession({description:'SYNTHETIC reset entry'}); identityHandler=createIdentityRouteHandler(runtime); supervisor.start(); await supervisor.waitForCurrentTransition(); }
  if (mode === 'admin-revoked' && hostSession) runtime.revokeAdmin(hostSession.sessionId);
  if (mode.startsWith('observe:')) observationFault=mode.slice(8);
  if(mode==='active'){
    const chat=await import('../../server/chatRequests.js');const owner=await import('../../server/conversations.js');
    const id='synthetic-'+randomBytes(6).toString('hex');
    const body={requestId:id,conversationId:id,userMessageId:'question',access:'user',capability:'chat',messages:[{id:'question',role:'user',content:'Synthetic only'}]};
    const workspace=(await owner.loadWorkspace('user')).workspace;
    await owner.saveWorkspace('user',[...workspace.conversations,{id,title:'Synthetic active Chat',createdAt:1,updatedAt:1,messages:[{id:'question',role:'user',content:'Synthetic only',createdAt:1}]}],id,workspace.revision);
    let entered!:()=>void;const arrived=new Promise<void>(r=>{entered=r;});
    const origin=chat.parseChatOrigin(body,'/ai-runtime/chat');
    const completion=new Promise<import('../../shared/contracts/chatRequest.js').ChatReply>(resolve=>{finishChat=()=>resolve({ok:false,cancelled:true});});
    void dispatchRoutes({req:{method:'POST'} as http.IncomingMessage,res:{} as http.ServerResponse,url:new URL('http://synthetic.invalid/ai-runtime/chat'),readJson:async()=>body,sendJson:()=>{},streamUpload:async()=>0,sessionSecret:'synthetic'},[async()=>{
      await chat.runChatRequest(origin,body,supervisor.canAcceptAIRequests,async signal=>{supervisor.beginAIRequest('Synthetic');signal.addEventListener('abort',()=>finishChat?.(),{once:true});entered();try{return await completion;}finally{supervisor.endAIRequest();}});return true;
    }]);await arrived;
  }
  if (mode === 'start') {supervisor.start();await supervisor.waitForCurrentTransition();}
  if (mode === 'release') {
    const ticket=runtime.admit(hostSession?.token,'admin');if(!ticket)throw new Error('Synthetic Admin unavailable');
    const operation={kind:'review-hold' as const,targetId:'studio',expectedRevision:runtime.snapshot()!.accounts[0].revision};
    const review=runtime.review(ticket,operation);if(review.status!=='ready')throw new Error('Review refused');
    await runtime.commit(ticket,operation,review.effect.operationId);ticket.release();
    hostSession=await runtime.issueHostSession({description:'SYNTHETIC fresh entry'});
  }
  if (mode === 'fresh') { hostSession = await runtime.issueHostSession({ description: 'SYNTHETIC explicit fresh entry' }); }
  if (mode === 'absent') {hostSession = undefined;runtime.suspendHost();}
  if (mode === 'revoked') runtime.suspendHost();
  if (mode === 'expired') clock += 1300000;
  if (mode === 'latched') { failWrite = true; await runtime.applyRestoreHold('Synthetic failure').catch(() => {}); }
  if (mode === 'dirty') { runtime = createIdentityRuntime(options); await runtime.open(); hostSession = await runtime.issueHostSession({ description: 'SYNTHETIC restart' }); identityHandler = createIdentityRouteHandler(runtime); }
  if (mode === 'restore') { await runtime.applyRestoreHold('Synthetic restored content'); hostSession = await runtime.issueHostSession({ description: 'SYNTHETIC restore entry' }); }
  console.log(JSON.stringify({ command: mode, completed: true, requests }));
})().catch(error => console.error(String(error))); });
const close = async () => { await vite.close(); api.closeAllConnections(); await new Promise<void>(resolve => api.close(() => resolve())); process.exit(0); };
process.once('SIGINT', () => { void close(); }); process.once('SIGTERM', () => { void close(); });
