// 69202 working-folder location and individual Coding Delete stay Studio content.
// Their paired ZER0 request and write-time checks are recorded in the Coding Delete gate.
// P2a closed admission table. No content-owner import or per-record policy engine.
// Only enumerated method/path pairs escape Studio-content admission. All other
// handlers (including unknown paths/methods) default to content. Production disabled.
import type { ServerResponse } from 'node:http';
import type { IdentityRuntime, IdentityTicket } from './identity.js';
import { classifyIdentityRoute } from '../shared/contracts/identityRoutes.js';
export { classifyIdentityRoute, IDENTITY_ROUTE_TABLE } from '../shared/contracts/identityRoutes.js';
export type { IdentityRouteClass } from '../shared/contracts/identityRoutes.js';
export type IdentityAdmission = { status: 200 | 401 | 403; ticket?: IdentityTicket; reason?: string };
export function admitIdentityRoute(runtime: IdentityRuntime, method: string, pathname: string, token: string | undefined): IdentityAdmission {
  if (runtime.state === 'disabled') return { status: 200 };
  const scope = classifyIdentityRoute(method, pathname);
  if (scope === 'safety' || scope === 'bootstrap' || scope === 'identity') return { status: 200 };
  const ticket = runtime.admit(token, scope === 'admin' ? 'admin' : 'personal');
  if (ticket && (scope === 'admin' || ticket.session.principal === 'studio')) return { status: 200, ticket };
  ticket?.release();
  return { status: token ? 403 : 401, reason: scope === 'admin'
    ? 'Local Admin authority is required.' : 'Content is unavailable or held. Review the hold on this computer.' };
}

/** Fence every later chunk/end, including direct writes and piped assets. Never recall
 * bytes already sent. This ticket cannot earn the Identity own-ack exception because
 * ordinary routes receive only a check callback for uploads, never the ticket or Identity commit. */
export function fenceIdentityDelivery(res: ServerResponse, ticket: IdentityTicket) {
  const write = res.write.bind(res), end = res.end.bind(res);
  res.write = ((...args: Parameters<ServerResponse['write']>) => {
    if (!ticket.valid()) { res.destroy(); return false; }
    return write(...args);
  }) as ServerResponse['write'];
  res.end = ((...args: Parameters<ServerResponse['end']>) => {
    if (!ticket.valid()) { res.destroy(); return res; }
    return end(...args);
  }) as ServerResponse['end'];
  res.once('close', () => ticket.release());
  res.once('finish', () => ticket.release());
}

// Reviewed source inventory binds every method/path decision, including helpers and
// dynamic matchers, to its actual source. Tests enumerate files and fail on additions
// or handler changes. Updating a digest requires reviewing the route classification.
export const REVIEWED_ROUTE_MODULES: Readonly<Record<string, string>> = {
  // 69220 review against 79716c0. Existing Chat survey grounding, scoped Review/model
  // selection and the response-only draft hint keep the same methods, paths and access classes.
  // server-fix-1120: Recall framing (recallContextFor) and the zeroOS-only Mac Chat preview sink, both inside POST chat;
  // same method/path and classification
  // fix-b69188 (6): timing marks + per-message count cache (BA S-1: per-caller keys); same method/path/classification
  // ec55186: role-model selection in the AI runtime routes; recomputed on the merged file (int-b69190)
  // 69190 follow-up: only prompt wording; same method/path and classification.
  // 69193 documents and cards use the existing content route; only canonical prompt intent can select them.
  // 69202: check Knowledge evidence before generation and final delivery through existing AI routes.
  // 206 integration: one code comment reworded (the Owner's name out of shipped comments); no code change.
  // 69213 review: capacity guidance, model context and document titles keep every method, path and scope.
  // 69217 review: Word chart conversion and Recall grounding stay inside POST chat/reason (content).
  // MRE 217 (3895595, ab63759): only the POST /ai-runtime/vision error mapping changed (typed selection refusals
  // answer 409, store failures stay 500); same 18 method/path checks and classification. Re-reviewed by diff.
  // MRE 217 #57: the POST /ai-runtime/image error mapping uses the same typed refusal; same method/path/classification.
  // MRE 217 copy sweep (5212cf5): three Imagine/Vision memory refusals now say "This computer"; old ff3899ef -> new aeac4e62; same method/path checks and classification.
  // 220 c59dad4 carries the verified table unit through conversion. Same content routes and checks.
  // Presentation instructions only. No change to route coverage or access checks.
  // 221 only narrows optional saved Memory. Paths, methods and admission are unchanged.
  // Image preparation, Recall and document timing stay inside the existing content routes.
  // 223 only adds image-model memory guidance to the existing Imagine refusal. Methods, paths and scopes are unchanged.
  "aiRuntime.ts": "1d317b45e97e66c2037b336ce011097c3d960d314911e57a626f05adb1e38693",
  "assets.ts": "728b9468dd01482beae3f76f2ab69c640a302aca2970a3da9827b90a78be3271",
  // 217 Mac string sweep: only user/Admin wording in backup.ts changed; methods, paths and classes unchanged.
  "backup.ts": "e693077fbea3e29b9a4ccaf98b80701b3127b68a6f3e89fda77f41eaff274895",
  "biovault.ts": "2b9164c3c6654a748f86c6df435d073ef71bd139f9e96859323979bf7cb78611",
  // zer0a-gates 17 Nov: removed GET/POST /coding/managed-autosave; /coding/scoped-save closed (GET reports no consent, POST 410). CR re-review.
  // B16 pin refresh (f483938 coding.ts): POST /coding/tasks/undo-apply, /coding/tasks/undo-resume, /coding/tasks/undo-abandon.
  // Classification review: those three POST routes are not in IDENTITY_ROUTE_TABLE, so classifyIdentityRoute defaults them to 'content' (same as merge and review). No table change.
  // Who may call: coding.candidate.merge, project-scoped to the caller's own task/project; body requires confirm:true and the candidate digest.
  // There is no POST /coding/tasks/undo; the Apply path is /coding/tasks/undo-apply.
  // B2 17 Nov: GET /coding/build/task gains an opt-in bounded long-poll (wait + revision); same method/path, same classification.
  // B2 r2 (CR 51884ea L-4): malformed observationVersion refused before the wait; same method/path and class.
  // B20 17 Nov: GET /coding/build/folder-check (read-only; merge permission + candidate digest); default content class like the other Coding GETs.
  // B8 pin refresh (31bc4cad coding.ts): POST /coding/tasks/needs-you, /coding/tasks/needs-you-resume,
  // /coding/tasks/steer, /coding/tasks/steer-flip, /coding/tasks/steer-cancel, /coding/tasks/steer-now.
  // Classification review: those six POSTs are not in IDENTITY_ROUTE_TABLE /coding/tasks* rows, so classifyIdentityRoute
  // defaults them to 'content' (same as merge/review/undo). No table change.
  // Who may call: coding.task.create, project-scoped; needs-you / needs-you-resume require confirm:true;
  // steer / steer-now require string text.
  // B11 pin refresh (lane/b11-continue coding.ts): existing POST /coding/tasks/continue and
  // /coding/tasks/needs-you-resume accept optional moreSteps; needs-you reasonCode adds invalid_streak.
  // Same methods/paths; classifyIdentityRoute still defaults them to 'content'. No table change.
  // B15 pin refresh (lane/b15-rewind coding.ts): POST /coding/tasks/rewind (beforeStep + optional prompt).
  // Not in IDENTITY_ROUTE_TABLE /coding/tasks* rows → classifyIdentityRoute defaults to 'content' (same as continue).
  // Who may call: coding.task.create, project-scoped; body requires confirm:true and beforeStep safe integer.
  // B7 pin refresh (lane/b7-instructions coding.ts, R4): POST /coding/projects/instructions-approve (renamed from /instructions-owner-ok) — not in IDENTITY_ROUTE_TABLE → default 'content'; who may call: coding.task.create + confirm:true; never widens grants/roots/approvalScope. No table change.
  // C10: the existing owner Review path accepts only an exact subset of the current Build candidate.
  // C11: POST /coding/tasks/question is content for the exact live conversation Build.
  // File panel: a local ZER0 content request can open an exact, permission-checked text copy.
  // 211 header folder picker. Same content POST and caller checks. Only fixed 409 guidance changed.
  "coding.ts": "52eebd5773d80a8a7ee546dd64c5832d9539d03004072ce709175dbd67649a16",
  "codingCaller.ts": "57bc7e68e3ae47b42911eeaf327e6f2d67f0ba99e86ea3926341e06b89c59dd2",
  "codingExpiry.ts": "d4b365675fc8f6ef7aea6a1010f7feeb94198e7e0b5d7b2227279dc218193524",
  "codingExpiryRoute.ts": "c5bbd14a42571b98b1abc8db18ba37b2257e211ee42869e1bef545effd1d93e5",
  "codingProduct.ts": "07db45910fc83362e53446b131a9da79770311af91a89a53177e56fc376385d0",
  "codingProductActionRoute.ts": "ce48a088f3a999f9947abc8ede150e946407b66320b95b0fa5943635f1fe430a",
  "codingProductActions.ts": "d5023b6cb26f021218bacff03546045471a4c6b93696c5eb6f543d3a25692bc3",
  "codingProductRecovery.ts": "2e6d4b0ef54f25da4cbf2a4df7a0951714d17e3b8d2c76426b498c063890b5ae",
  "codingRecovery.ts": "9ef2cc5aaa8481fd312ed866701dcc32e39e2ec4b462ce1268738e21e2bbdc60",
  "codingRecoveryRoute.ts": "9528f10c3cb983a7d39520103f2ce70dee29be55550b231b2539d36fb7ff6740",
  "codingReview.ts": "9c87d888d3a22a904835455d38fd5679f662272e2a62516a922b8648488efc09",
  "codingSecurity.ts": "2e29a041aaad1e2e8019b78aa05a8218533c5cf801ed400083ab27c58f51f41f",
  "continuity.ts": "69f5b73623d0c3f1bfa3bebace508fca6cb0fbbd0e9f8a3058e9e337ca3afeb9",
  // 69193: generated document reads keep the caller's section; native Open and Workbench use live Studio scope.
  // 69193 review: document routes resolve Library blobs through the same scoped conversation receipt.
  "conversations.ts": "3f614c1b450f7e42ff20a376ca1fe0c189bb4118c884feb42f1fb0f15ff43263",
  "core.ts": "f535c915c88f8c8c66d977d643c4d0409c4e47e2cbc51a7244712c11e5a11546",
  "dataRoot.ts": "4f19f58c31723d29d3a57be59ad81123caf1161ba8b717635dcb0130da4dbd0a",
  "deployment.ts": "3897334ed53d4211519bd2e260df35ec0bc4b18dcdffa3aa45d350f22d578c80",
  "dispatch.ts": "a99417283b076ffd3217c257aea6fd2fb81b6b039bbdd9a41b5e1ecb1077de5b",
  // 206 fix 6 (a607a4e): POST /identity/host/confirmation reads one more field (replaces) for approve-fresh-replace and maps
  // one more refusal code; same method/path and classification (native /identity/host/ paths), no table change.
  // 219 review: POST /identity/content/resume remains a browser entry route restricted to the
  // content origin. The new signed body variant requires fresh approval. Signed cancellation and controller receipts retain the same origins and methods.
  // The native confirmation receipt and browser completion and cancellation checks
  // keep the same HTTP methods, paths, trusted origins and identity classifications.
  "identityEntry.ts": "2bd7b9dbac2920fd75b1a5d18d12d5db2b19eb64bf3a547a118cf2a73a54a4f3",

  "helper2Rb3.ts": "6b64aeb803e8760dbaa988623cddb39e5249eb9a702439ce18e3adee8d30f2ba",
  // 205 S8 (7 Dec): classification review. S8-b d5ac194 changed only the refusal mapping inside POST /identity/p3-setup
  // (already 'admin'; same method/path). S8-e 0258505 added GET /identity/private-ca-certificate: Mac admin route
  // (isMacAdminIdentityRoute), admin ticket only, trusted origin, context admin, audience host-local, no query; root.crt only.
  // Table row added as 'admin'. /identity/* is served by handleIdentity before P2a admission (index.ts:228-231).
  // 206 route 2 (S8-d, 8 Dec): GET /identity/private-dns-status added with the certificate GET's exact guard (Mac admin
  // route, admin ticket only, trusted origin, context admin, audience host-local, no query); read-only status, no effect.
  // Table row added as 'admin'.
  // 215 changes the refusal message for provider setup. GET and POST /identity/p3-setup
  // still require a local Mac admin and trusted UI origin. Only a stopped host accepts writes.
  // The temporary browser save notice stays on existing local admin routes. No admission change.
  "identity.ts": "d2582d4b99e48c81b9c9e7791342db3500ac5ba3b301d155a583ec6b4229f858",
  // Imported skill management is Mac Admin, with exact methods and a root-bound native admission supplier.
  "importedSkills.ts": "176737c6b3a5e41f23f97555138c45befc873094a381e9d7fb76fa1a1f5394a4",
  "knowledge.ts": "f6d501dbe1247150cca35f89a67557f91439651faac7fe18e9f175cd20849c22",
  // Read-only, pathless receipt observation for the cryptographically paired local ZER0 Studio session.
  "installationDiagnostics.ts": "4eeeb8f8e4e413c3df1a325b9d402e2b584f06076bb856ccd10ca0283c941842",
  "lifecycle.ts": "4560aa8db1eabc8dc397764947770aadc03f4c64e6714ecfb3e6a463de60295a",
  // Model Library and Tester require the live host-local Admin configuration proof. Scoped Coding remains content.
  // MRE 217 copy: only the fallback error text now says "this computer"; same 8 method/path checks and classification. Re-reviewed by diff.
  // MRE 217 copy sweep (5212cf5): the non-Admin 403 text now says "this computer"; old 31c89294 -> new 61ee1867; same method/path checks and classification.
  "modelLibrary.ts": "ab9c14d2bdf8babbec5ab3c641061be2525c5e1f325bda72d7d9411f556ada0a",
  "memory.ts": "8788c77a09664ec9879c95ffded31caa3100c03a1cb19e99abde36e7214c48cd",
  "models.ts": "b64333e898dba8c18fe592a832706b32bd5a17f9f3cbae678973fc30265376f7",
  "permissions.ts": "f60f3182618542215921e22aea5d4c7d39d695b6df5e79d4dac9bf02795a0513",
  "projects.ts": "f34e34949e76c7b1f87b0153f29d592909a6baba0744d711b714d5d6d272c1f3",
  // MRE 217 copy: only the fallback error text now says "this computer"; same method/path checks and classification. Needs Security Auditor review.
  // MRE 217 copy sweep (5212cf5): the non-Admin 403 text now says "this computer"; old 4dace003 -> new 7ba9ba90; same method/path checks and classification.
  "ram.ts": "7ba9ba90230667929942767810c2207c1e99e6f38c5e1f238588ae826dd7839a",
  "session.ts": "a909c666d8edbc4f340d3cd4b7554f1a7a1a9dc3050e04b820cde75632355317",
  "storage.ts": "52ccd75641460b5950628f099fcbc686ebacbcd49b6a807646bbb2142fc24c75",
  "types.ts": "36ccff6e41befdd636a21ea547f32e31397650e6582b9e53e72b9cd8c8f1d36f"
};
