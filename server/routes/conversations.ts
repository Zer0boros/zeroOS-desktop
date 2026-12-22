import {createHash} from 'node:crypto';
import {checkNativeCodingCaller} from '../nativeCodingCaller.js';
import type {GeneratedDocumentListItem} from '../../shared/contracts/generatedDocument.js';
import {readGeneratedDocument} from '../generatedDocumentLibrary.js';
import {currentConversationSection} from '../conversationSection.js';
import {readConfig} from '../config.js';
import {type ContentScope,contentPromptFilterEnabled,conversationPartitionAccess,personalConversationRoute} from '../contentPartition.js';
import {isPersonalPrincipal} from '../../shared/contracts/registeredPrincipals.js';
import {conversationFolderApproval} from '../conversationCodingAdapter.js';
import {CodingControlRefusal} from '../codingAgent.js';
import {organizeCodingConversation,transitionCodingConversation,prepareConversationRouteV2,routeConversationTurnHttp,bindConversationCodingProjectHttp,checkConversationCodingLifecycle,type ConversationRouteInput} from '../conversationCodingAdapter.js';
import {handleConversationChat} from './aiRuntime.js';
import {previewCodingSessionDelete,deleteCodingSession} from '../codingSessionDelete.js';
import * as conversations from "../conversations.js";
import * as recall from "../conversationRecall.js";
import { recallExperienceOf, recallExperienceGate, recallExperienceWorkspaces } from "../recallExperience.js";
import { ProjectStateConflict } from "../projects.js";
import {CONTENT_UI_ORIGIN,TRUSTED_UI_ORIGIN,trustedFrontendOrigin} from '../requestGuard.js';
import {checkPromptFilter} from '../promptFilterFeedback.js';

import type { RouteHandler } from "./types.js";

const workbenchRoute = (path: string) => path === '/conversations/document-workbench/inspect' || path === '/conversations/document-workbench/save';

const handleStudio: RouteHandler = async context => {
 const {req,res,url,sendJson,readJson,streamUpload}=context;
 if(['GET','POST'].includes(req.method??'')&&url.pathname==='/conversations/coding-project/approval'){try{const raw=req.method==='POST'?await readJson(req):{version:1,access:url.searchParams.get('access'),conversationId:url.searchParams.get('conversationId')};sendJson(res,200,{ok:true,data:await conversationFolderApproval(raw,req.method==='POST')});}catch(e){mutationError(res,sendJson,e);}return true;}
 if(req.method==='POST'&&url.pathname==='/conversations/organize'){try{const raw=await readJson(req);sendJson(res,200,{ok:true,data:{workspace:await organizeCodingConversation(raw)}});}catch(e){mutationError(res,sendJson,e);}return true;}
 if(req.method==='POST'&&url.pathname==='/conversations/turn'){try{sendJson(res,200,{ok:true,data:await conversations.publishProjectSourceTurn(await readJson(req))});}catch(e){mutationError(res,sendJson,e);}return true;}
 if(req.method==='POST'&&url.pathname==='/conversations/create'){try{sendJson(res,200,{ok:true,data:await conversations.createConversation(await readJson(req))});}catch(e){mutationError(res,sendJson,e);}return true;}
 if(req.method==='POST'&&['/conversations/route','/conversations/coding-project'].includes(url.pathname)){
  try{
   const raw=await readJson(req);const input={...raw,access:conversations.parseConversationAccess(raw.access)} as ConversationRouteInput;
   if(url.pathname.endsWith('coding-project')){
    const picker=req.headers?.origin===CONTENT_UI_ORIGIN?{caller:()=>{
     if(req.aborted||res.destroyed)throw new Error('Folder selection ended.');
     context.checkUploadAdmission?.();
     context.contentScope?.check();
    }}:undefined;
    const workspace=await bindConversationCodingProjectHttp(input as Parameters<typeof bindConversationCodingProjectHttp>[0],picker);
    sendJson(res,200,{ok:true,data:{workspace}});
   }
   else if(raw.version===2){
    const admitted=context.checkUploadAdmission;
    const localVersionCaller=req.headers?.origin===CONTENT_UI_ORIGIN && admitted &&
      (!context.contentScope || context.contentScope.principal==='studio') ? ()=>{
       admitted();
       context.contentScope?.check();
      } : undefined;
    const prepared=await prepareConversationRouteV2({...input,version:2},localVersionCaller);
    await handleConversationChat({...context,url:new URL('/ai-runtime/chat',url),readJson:async()=>prepared.body},prepared.source,prepared);
   }
   else{const result=await routeConversationTurnHttp(input);if(result.chatBody)await handleConversationChat({...context,url:new URL('/ai-runtime/chat',url),readJson:async()=>result.chatBody!},result.chatSource);else sendJson(res,result.task?202:200,{ok:true,data:result});}
  }catch(error){mutationError(res,sendJson,error);}
  return true;
 }
      if (workbenchRoute(url.pathname)) {
        const scope = context.contentScope;
        if (req.method !== 'POST' || !scope || scope.principal !== 'studio' ||
            req.headers.origin !== TRUSTED_UI_ORIGIN || url.search !== '?experience=zeroos') {
          sendJson(res, 403, { ok: false, error: { message: 'Document Workbench unavailable.' } });
          return true;
        }
        const cancellation = new AbortController();
        const disconnect = () => cancellation.abort();
        req.once('aborted', disconnect);
        res.once('close', disconnect);
        const guard = () => {
          if (req.aborted || res.destroyed) throw new Error('The Workbench request ended.');
          cancellation.signal.throwIfAborted();
          conversationPartitionAccess(scope);
        };
        try {
          guard();
          const input = await readJson(req);
          const { inspectWorkbenchSource, saveWorkbenchVersion } = await import('../documentWorkbench.js');
          const checkText = (text: string) => {
            guard();
            checkPromptFilter(text, 'chat', contentPromptFilterEnabled(scope));
          };
          const saving = url.pathname.endsWith('/save');
          const data = saving ? await saveWorkbenchVersion(input, guard, checkText, cancellation.signal) :
            await inspectWorkbenchSource(input, guard, cancellation.signal);
          if ('text' in data) checkText(data.text);
          guard();
          sendJson(res, 200, { ok: true, data });
        } catch (error) { mutationError(res, sendJson, error); }
        finally {
          req.off('aborted', disconnect);
          res.off('close', disconnect);
        }
        return true;
      }
      const nativeOpen = req.method === 'POST' && url.pathname === '/conversations/generated-document/open';
      if (nativeOpen || (req.method === 'GET' && (url.pathname === '/conversations/generated-documents' || url.pathname === '/conversations/generated-document'))) {
        if (new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length) {
          sendJson(res, 400, { ok: false, error: { message: 'Duplicate document request field.' } });
          return true;
        }
        const input = nativeOpen ? await readJson(req) : Object.fromEntries(url.searchParams);
        const access = conversations.parseConversationAccess(input.access);
        if (nativeOpen && (!context.contentScope || context.contentScope.principal !== 'studio' || !trustedFrontendOrigin(req.headers.origin) ||
            Object.keys(input).sort().join(',') !== 'access,conversationId,messageId,sha256')) {
          sendJson(res, 403, { ok: false, error: { message: 'Document unavailable.' } });
          return true;
        }
        const experience = currentConversationSection() === 'zer0' ? 'zer0' : 'zeroos';
        const visible = async () => (await conversations.servingGeneratedDocuments(access))
          .filter(({ chat }) => (chat.experience ?? 'zeroos') === experience);
        const issued = (message: conversations.StoredMessage) => message.role === 'assistant' && message.provenanceOrigin === 'server-recorded' ? message.generatedDocument : undefined;
        if (nativeOpen || url.pathname === '/conversations/generated-document') {
          const pick = (rows: conversations.StoredConversation[]) => {
            const chats = rows.filter(chat => chat.id === input.conversationId && (chat.experience ?? 'zeroos') === experience);
            const messages = chats.length === 1 ? chats[0].messages.filter(message => message.id === input.messageId) : [];
            return messages.length === 1 ? issued(messages[0]) : undefined;
          };
          const lookup = async () => pick((await visible()).map(({ chat }) => chat));
          const file = await lookup();
          if (!file || (nativeOpen && file.sha256 !== input.sha256)) {
            sendJson(res, 404, { ok: false, error: { message: 'Document unavailable.' } });
            return true;
          }
          const check = () => {
            if (req.aborted || res.destroyed) throw new Error('Document request ended.');
            context.contentScope?.check();
          };
          try {
            const document = await readGeneratedDocument(file, check);
            const verify = async () => {
              const current = await lookup();
              if (!current || current.sha256 !== file.sha256) throw new Error('Document changed.');
              check();
            };
            if (!nativeOpen) {
              await verify();
              sendJson(res, 200, { ok: true, data: document });
              return true;
            }
            const { openGeneratedDocument } = await import('../openGeneratedDocument.js');
            await openGeneratedDocument(document, verify);
            sendJson(res, 200, { ok: true });
          } catch {
            sendJson(res, nativeOpen ? 409 : 404, { ok: false,
              error: { message: nativeOpen ? 'Could not open the document. Download it instead.' : 'Document unavailable.' } });
          }
          return true;
        }
        const rows: GeneratedDocumentListItem[] = [];
        for (const { chat, state } of await visible()) for (const message of chat.messages) {
          const file = issued(message);
          if (file) rows.push({ name: file.name, format: file.format, sizeBytes: file.sizeBytes, sha256: file.sha256,
            experience, conversationId: chat.id, messageId: message.id, createdAt: message.createdAt,
            ...(experience === 'zeroos' && state === 'active' && file.format !== 'pdf' ? { workbenchAvailable: true as const } : {}) });
        }
        rows.sort((a, b) => b.createdAt - a.createdAt);
        sendJson(res, 200, { ok: true, data: rows.slice(0, 200) });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/conversations") {
        const access = conversations.parseConversationAccess(url.searchParams.get("access"));
        const view = url.searchParams.get("view");
        const result = view === "active" || view === "archived" || view === "deleted"
          ? await conversations.servingConversations(access, view)
          : await conversations.loadWorkspace(access);
        const data = "conversations" in result
          ? { workspace: { ...result.workspace, conversations: result.conversations.map(conversation => ({
            ...conversation, effectiveState: view,
            ...(conversation.projectId ? { projectName: result.projects.find(project => project.id === conversation.projectId)?.name } : {}),
          })) } }
          : result;
        sendJson(res, 200, {
          ok: true,
          data,
        });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/conversations/save") {
        try {
          const body = await readJson(req);
          const access = conversations.parseConversationAccess(body.access);
          const workspace = await conversations.saveSectionWorkspace(access,currentConversationSection(),body.conversations,body.currentId,body.expectedRevision);
          sendJson(res, 200, { ok: true, data: { path: await conversations.workspacePath(access), workspace } });
        } catch (error) { mutationError(res, sendJson, error); }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/conversations/continue") {
        try {
          const body = await readJson(req);
          const access = conversations.parseConversationAccess(body.access);
          if (typeof body.sourceConversationId !== "string" || !body.sourceConversationId) throw new Error("A source conversation is required.");
          const revision = conversations.requireRevision(body.expectedRevision);
          const result = await conversations.continueConversation(access, body.sourceConversationId, revision);
          sendJson(res, 200, { ok: true, data: result });
        } catch (error) { mutationError(res, sendJson, error); }
        return true;
      }

      if (req.method === "POST" && (url.pathname === "/conversations/archive" || url.pathname === "/conversations/restore" || url.pathname === "/conversations/delete")) {
        try {
          const body = await readJson(req);
          const access = conversations.parseConversationAccess(body.access);
          const revision = conversations.requireRevision(body.expectedRevision);
          if (typeof body.conversationId !== "string" || !body.conversationId) throw new Error("Conversation identity is required.");
          const workspace = await transitionCodingConversation(access, body.conversationId,
            url.pathname.endsWith("archive") ? "archived" : url.pathname.endsWith("delete") ? "deleted" : "active", revision, typeof body.expectedProjectId==='string'?body.expectedProjectId:undefined);
          sendJson(res, 200, { ok: true, data: { workspace } });
        } catch (error) { mutationError(res, sendJson, error); }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/conversations/recall/search") {
        const body = await readJson(req);
        let access: conversations.ConversationAccess;
        try {
          access = conversations.parseConversationAccess(body.access);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { message: error instanceof Error ? error.message : "Conversation access is invalid." } });
          return true;
        }
        try {
          const loaded = await conversations.servingConversations(access, "active");
          const asking = recallExperienceOf(loaded.conversations, body.conversationId);
          if (!asking) {
            sendJson(res, 400, { ok: false, error: { message: "Recall needs a known asking chat in this access set." } });
            return true;
          }
          const scope = body.scope === "conversation" || body.scope === "project" || body.scope === "all" ? body.scope : "all";
          const recallWorkspaces = scope === "all"
            ? await Promise.all(([
              "user",
              "advanced",
              "admin",
            ] as const).map(async (workspaceAccess) => {
              const workspace = await conversations.servingConversations(workspaceAccess, "active");
              return { access: workspaceAccess, conversations: workspace.conversations };
            }))
            : undefined;
          const data = await recall.search(access, loaded.conversations, body.query, {
            scope,
            conversationId: typeof body.conversationId === "string" ? body.conversationId : undefined,
            projectId: typeof body.projectId === "string" ? body.projectId : undefined,
            limit: typeof body.limit === "number" ? body.limit : undefined,
            excludeConversationId: scope === "conversation"
              ? undefined
              : typeof body.conversationId === "string" ? body.conversationId : undefined,
            workspaces: recallWorkspaces,
            allowConversation: recallExperienceGate(asking,
              [...(recallWorkspaces ?? []), { access, conversations: loaded.conversations }]),
          });
          sendJson(res, 200, { ok: true, data });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { message: error instanceof Error ? error.message : "Conversation recall search failed." } });
        }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/conversations/recall/fetch") {
        const body = await readJson(req);
        let access: conversations.ConversationAccess;
        try {
          access = conversations.parseConversationAccess(body.access);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { message: error instanceof Error ? error.message : "Conversation access is invalid." } });
          return true;
        }
        if (typeof body.conversationId !== "string" || !Array.isArray(body.messageIds) || !body.messageIds.every((id) => typeof id === "string")) {
          sendJson(res, 400, { ok: false, error: { message: "Recall fetch requires a conversation and message IDs." } });
          return true;
        }
        try {
          const sourceAccess = body.sourceAccess === "user" || body.sourceAccess === "advanced" || body.sourceAccess === "admin"
            ? body.sourceAccess
            : access;
          const workspaces = await Promise.all(([
            "user",
            "advanced",
            "admin",
          ] as const).map(async (workspaceAccess) => {
            const workspace = await conversations.servingConversations(workspaceAccess, "active");
            return { access: workspaceAccess, conversations: workspace.conversations };
          }));
          const data = recall.fetchPassages([], [{
            conversationId: body.conversationId,
            messageIds: body.messageIds,
            access: sourceAccess,
          }], recallExperienceWorkspaces(currentConversationSection(), workspaces));
          sendJson(res, 200, { ok: true, data });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { message: error instanceof Error ? error.message : "Conversation recall fetch failed." } });
        }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/conversations/recall/rebuild") {
        const body = await readJson(req);
        let access: conversations.ConversationAccess;
        try {
          access = conversations.parseConversationAccess(body.access);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { message: error instanceof Error ? error.message : "Conversation access is invalid." } });
          return true;
        }
        const loaded = await conversations.servingConversations(access, "active");
        const data = await recall.rebuildIndex(access, loaded.conversations);
        const current = await recall.status(access);
        sendJson(res, 200, { ok: true, data: { ...data, path: current.path, semantic: current.semantic } });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/conversations/recall/status") {
        const access = conversations.parseConversationAccess(url.searchParams.get("access"));
        sendJson(res, 200, { ok: true, data: await recall.status(access) });
        return true;
      }
  return false;
};

function mutationError(res: Parameters<import("./types.js").SendJson>[0], sendJson: import("./types.js").SendJson, error: unknown) {
  if (error instanceof conversations.WorkspaceConflict) {
    sendJson(res, 409, { ok: false, error: { code: error.code, message: error.message, expectedRevision: error.expectedRevision, currentRevision: error.currentRevision } });
  } else if (error instanceof ProjectStateConflict || error instanceof CodingControlRefusal) {
    sendJson(res, 409, { ok: false, error: { code: error instanceof ProjectStateConflict?error.code:'CODING_CONTROL_REFUSED', message: error.message } });
  } else {
    sendJson(res, 400, { ok: false, error: { code: "CONVERSATION_SAVE_FAILED", message: error instanceof Error ? error.message : "Conversation mutation failed." } });
  }
}

// Presentation hint only. Never read from a mutation or used to authorize a request.
function codingWorkspaceHint(scope:ContentScope|undefined,access:conversations.ConversationAccess){
 if(scope?.principal!=='studio')return {};
 return {draftScope:createHash('sha256').update(JSON.stringify([
  'coding-draft-v1',scope.ownerKey,scope.accountRevision,scope.sessionId,access,'zer0',
 ])).digest('hex')};
}

/** A mode selects only this Studio principal's own view; stored rows still decide membership. */
const handleSelectedStudio:RouteHandler=async context=>{
 if(!context.url.pathname.startsWith('/conversations'))return false;
 if(workbenchRoute(context.url.pathname))return conversations.withConversationSection('zeroos',()=>handleStudio(context));
 try{
  const {req,res,url,sendJson}=context;
  if(url.pathname==='/conversations/coding-delete'||url.pathname==='/conversations/coding-delete/preview'){
   const caller=()=>checkNativeCodingCaller(context);
   if(req.method!=='POST'||url.search!=='?experience=zer0')throw Error('Use Delete in ZER0 Coding.');
   caller();
   const raw=await context.readJson(req);caller();
   const access=conversations.parseConversationAccess(raw.access);
   await conversations.adoptCodingWorkspace(access,caller);caller();
   const data=await conversations.withConversationSection('zer0',()=>url.pathname.endsWith('/preview')
    ?previewCodingSessionDelete(raw):deleteCodingSession(raw,caller));
   caller();
   sendJson(res,200,{ok:true,data:'workspace' in data?{...data,...codingWorkspaceHint(context.contentScope,access)}:data});
   return true;
  }
  let body:Record<string,unknown>|undefined;
  const selected=context.url.searchParams.get('experience');if(selected!==null&&selected!=='zeroos'&&selected!=='zer0')throw Error('Conversation section invalid.');
  if(context.req.method!=='GET')body=await context.readJson(context.req);
  const access=conversations.parseConversationAccess(body?.access??context.url.searchParams.get('access'));
  const id=body?.conversationId??body?.sourceConversationId??context.url.searchParams.get('conversationId');
  let section: 'zeroos'|'zer0'=selected==='zer0'?'zer0':'zeroos';
  if(selected==='zer0'&&!context.url.pathname.startsWith('/conversations/generated-document'))await conversations.adoptCodingWorkspace(access,context.contentScope?.check);
  const current=await conversations.loadWorkspace(access),row=typeof id==='string'?current.workspace.conversations.find(c=>c.id===id):undefined;
  // Legacy mutation callers name a canonical row; explicit current clients always send the mode.
  const recallRead=context.url.pathname.startsWith('/conversations/recall');
  if(selected===null&&context.req.method!=='GET'&&!recallRead&&row)section=row.experience==='zer0'?'zer0':'zeroos';
  if(context.url.pathname==='/conversations/create'&&selected===null)section=body?.experience==='zer0'?'zer0':'zeroos';
  if(!recallRead&&row&&(row.experience==='zer0'?'zer0':'zeroos')!==section)throw Error('Conversation belongs to another section.');
  if(context.url.pathname==='/conversations/create'&&body?.experience!==section)throw Error('Creation section mismatch.');
  return conversations.withConversationSection(section,()=>handleStudio({...context,readJson:async()=>body??{},sendJson:(res,status,payload)=>{
   const value=payload as {data?:{workspace?:conversations.ConversationWorkspace}};
   const scope=context.contentScope;
   scope?.check();
   if(!value?.data?.workspace){context.sendJson(res,status,payload);return;}
   const workspace=conversations.sectionWorkspace(value.data.workspace,section);
   const hint=section==='zer0'&&status===200&&!context.url.searchParams.has('view')?codingWorkspaceHint(scope,access):{};
   context.sendJson(res,status,{...value,data:{...value.data,workspace,...hint}});
  }}));
 }catch(error){mutationError(context.res,context.sendJson,error);return true;}
};

/** Explicit legacy/host Studio adapter; never constructs Personal authority. */
export const handle: RouteHandler = async context => {
 const scope=context.contentScope;
 if(!scope)return handleLegacyStudio(context);
 if(scope.principal==='studio'){try{const binding=conversationPartitionAccess(scope);if(binding.root!==(await readConfig()).dataRoot)throw Error('Root changed.');scope.check();return await handleSelectedStudio(context);}catch(error){mutationError(context.res,context.sendJson,error);return true;}}
 const {req,res,url,sendJson,readJson}=context;
 try{conversationPartitionAccess(scope);}catch{sendJson(res,403,{ok:false,code:'ZEROOS-CONTENT-PARTITION',error:{message:'Content partition unavailable.'}});return true;}
 // Ruling 16: the Personal response shape (no workspace path, exact save fields, opaque refusal) applies to every phone
 // principal; it used to be keyed to the removed second Owner and left registered people with the host shape.
 const personal=isPersonalPrincipal(scope.principal);
 if(personal&&url.searchParams.has('experience')&&url.searchParams.get('experience')!=='zeroos'){sendJson(res,403,{ok:false,error:{message:'Personal section unavailable.'}});return true;}
 if(personal&&!url.pathname.startsWith("/conversations"))return false;
 if(personal&&!personalConversationRoute(req.method,url)){
  sendJson(res,403,{ok:false,error:{message:'Personal feature unavailable.'}});return true;
 }
 const simpleRead=req.method==='GET'&&url.pathname==='/conversations';
 const create=req.method==='POST'&&url.pathname==='/conversations/create';
 const save=req.method==='POST'&&url.pathname==='/conversations/save';
 const lifecycle=req.method==='POST'&&['/conversations/archive','/conversations/delete','/conversations/restore'].includes(url.pathname);
 if(!simpleRead&&!create&&!save&&!lifecycle)return handleStudio(context);
 try {
  const owner=conversations.createConversationOwner(scope);
  let data:unknown;
  if(simpleRead){
   const result=await owner.loadWorkspace(conversations.parseConversationAccess(url.searchParams.get('access')));
   const view=url.searchParams.get('view');data=personal?{exists:result.exists,workspace:view?{...result.workspace,conversations:result.workspace.conversations.filter(c=>(c.state??'active')===view)}:result.workspace}:result;
  }else{
   const raw=await readJson(req);scope.check();
   if(create)data=await owner.createConversation(raw);
   else if(lifecycle){if(Object.keys(raw).length!==3||['access','conversationId','expectedRevision'].some(k=>!Object.hasOwn(raw,k))||raw.access!=='user'||typeof raw.conversationId!=='string')throw Error('Personal action fields invalid.');data={workspace:await owner.transitionConversation(raw.conversationId,url.pathname.endsWith('/archive')?'archived':url.pathname.endsWith('/delete')?'deleted':'active',raw.expectedRevision)};}
   else {
    if(personal&&(Object.keys(raw).length!==4||['access','conversations','currentId','expectedRevision'].some(k=>!Object.hasOwn(raw,k))))throw Error('Personal save fields are invalid.');
    const access=conversations.parseConversationAccess(raw.access);
    const workspace=await owner.saveWorkspace(access,raw.conversations,raw.currentId,raw.expectedRevision);
    data=personal?{workspace}:{path:await conversations.workspacePath(access),workspace};
   }
  }
  scope.check();sendJson(res,200,{ok:true,data});
 }catch(error){
  if(personal&&error instanceof conversations.PersonalChatOperationRefused){try{scope.check();sendJson(res,409,{ok:false,error:{code:error.code,message:error.message}});}catch{sendJson(res,403,{ok:false,error:{message:'Personal request unavailable.'}});}}
  else if(personal&&!(error instanceof conversations.WorkspaceConflict))sendJson(res,400,{ok:false,error:{message:'Personal conversation request refused.'}});
  else mutationError(res,sendJson,error);
 }
 return true;
};

/** Named compatibility entry for the pre-partition Studio composition only. */
export const handleLegacyStudio:RouteHandler=async context=>{
 if(context.contentScope){context.sendJson(context.res,403,{ok:false,error:{message:'Scoped content cannot enter legacy host content.'}});return true;}
 return handleSelectedStudio(context);
};
