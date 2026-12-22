import {currentConversationSection,withConversationSection} from '../conversationSection.js';
import {conversationPartitionAccess,personalProjectRoute} from '../contentPartition.js';
import {createPersonalProjects} from '../personalProjects.js';
import { ordinaryOperations } from "../ordinaryOperations.js";
import { readConfig } from "../config.js";
import { reviewProjectArchive, commitProjectArchive, reviewProjectLifecycle, commitProjectLifecycle, ProjectArchiveConflict, ProjectArchiveDeletedMembersConflict, ProjectDeleteDeletedMembersConflict } from "../projectArchiveTransition.js";
import * as conversations from "../conversations.js";
import { projects, ProjectStateConflict } from "../projects.js";

import type { RouteHandler } from "./types.js";

import {changeProjectSources,revealProjectDirectory} from '../projectSources.js';

const handleStudio: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload, ordinaryLease }) => {
      if(req.method==='POST'&&url.pathname==='/projects/reveal'){try{sendJson(res,200,{ok:true,data:await revealProjectDirectory(await readJson(req))});}catch(e){projectError(res,sendJson,e);}return true;}
      const emptyMatch=url.pathname.match(/^\/projects\/([^/]+)\/archive-empty$/);
      if(req.method==='POST'&&emptyMatch){try{const body=await readJson(req);if(body.confirm!==true)throw Error('Explicit organization-only confirmation required.');sendJson(res,200,{ok:true,data:await projects.archive(decodeURIComponent(emptyMatch[1]),conversations.requireRevision(body.expectedRevision))});}catch(e){projectError(res,sendJson,e);}return true;}
      if(req.method==='GET'&&url.pathname==='/projects/members'){try{const projectId=url.searchParams.get('projectId');const members=[];for(const access of ['user','advanced','admin'] as const){const {workspace}=await conversations.loadSectionWorkspace(access,currentConversationSection());for(const c of workspace.conversations)if(c.projectId===projectId)members.push({access,id:c.id,title:c.title,state:c.state??'active',revision:workspace.revision,projectId:c.projectId});}sendJson(res,200,{ok:true,data:{members}});}catch(e){projectError(res,sendJson,e);}return true;}
      if(req.method==='POST'&&url.pathname==='/projects/sources'){
        try{sendJson(res,200,{ok:true,data:await changeProjectSources(await readJson(req))});}catch(e){projectError(res,sendJson,e);}return true;
      }
      if (req.method === "GET" && url.pathname === "/projects") {
        sendJson(res, 200, { ok: true, data: await projects.list() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/projects/create") {
        const body = await readJson(req);
        const project = await projects.create({
          id: typeof body.id === "string" ? body.id : undefined,
          name: typeof body.name === "string" ? body.name : undefined,
          note: typeof body.note === "string" ? body.note : undefined,
          updatedAt: typeof body.updatedAt === "number" ? body.updatedAt : undefined,
          chats: typeof body.chats === "number" ? body.chats : undefined,
          files: typeof body.files === "number" ? body.files : undefined,
          memory: typeof body.memory === "number" ? body.memory : undefined,
          agents: typeof body.agents === "number" ? body.agents : undefined,
          tasks: typeof body.tasks === "number" ? body.tasks : undefined,
        }, body.expectedRevision === undefined ? undefined : conversations.requireRevision(body.expectedRevision));
        sendJson(res, 201, { ok: true, data: project });
        return true;
      }

      const projectMatch = url.pathname.match(/^\/projects\/([^/]+)$/);
      if (req.method === "PATCH" && projectMatch) {
        try {
          const body = await readJson(req);
          const project = await projects.update(decodeURIComponent(projectMatch[1]), {
            name: body.name,
            note: body.note,
          }, body.expectedRevision === undefined ? undefined : conversations.requireRevision(body.expectedRevision));
          sendJson(res, 200, { ok: true, data: project });
        } catch (error) { projectError(res, sendJson, error); }
        return true;
      }

      const reviewMatch = url.pathname.match(/^\/projects\/([^/]+)\/archive-review$/);
      const lifecycleMatch = url.pathname.match(/^\/projects\/([^/]+)\/(archive|restore)$/);
      if (req.method === "POST" && (reviewMatch || lifecycleMatch)) {
        let gate: ReturnType<typeof ordinaryOperations.beginCapture> = null;
        try {
          const id = decodeURIComponent((reviewMatch ?? lifecycleMatch)![1]);
          const body = await readJson(req);
          if (!ordinaryLease || conversations.hasActiveProjectGeneration(id))
            throw new ProjectStateConflict("Finish active work before reviewing Project Archive.");
          gate = ordinaryOperations.beginCapture(ordinaryLease);
          if (!gate) throw new ProjectStateConflict("Project Archive is busy. Reopen the review.");
          await gate.drain();
          await Promise.all([projects.flush(), conversations.flushConversationWrites()]);
          const root = (await readConfig()).dataRoot;
          const data = lifecycleMatch?.[2] === "restore"
            ? await (async () => {
                const review = await reviewProjectLifecycle(root, id, "project-unarchive");
                return commitProjectLifecycle(root, id, "project-unarchive", review.token,
                  review.members.map(({ access, id }) => ({ access, id })));
              })()
            : reviewMatch ? await reviewProjectArchive(root, id)
              : await commitProjectArchive(root, id, body.token, body.selected);
          sendJson(res, 200, { ok: true, data });
        } catch (error) { projectError(res, sendJson, error); }
        finally { gate?.release(); }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/projects/delete") {
        let gate: ReturnType<typeof ordinaryOperations.beginCapture> = null;
        try {
          const body = await readJson(req);
          if (body.confirm !== true || typeof body.id !== "string" || typeof body.token !== "string" || !Array.isArray(body.selected))
            throw new ProjectArchiveConflict("Project deletion requires a current review and explicit confirmation.");
          if (!ordinaryLease || conversations.hasActiveProjectGeneration(body.id))
            throw new ProjectStateConflict("Finish active work before deleting a Project.");
          gate = ordinaryOperations.beginCapture(ordinaryLease);
          if (!gate) throw new ProjectStateConflict("Project deletion is busy. Reopen the review.");
          await gate.drain();
          await Promise.all([projects.flush(), conversations.flushConversationWrites()]);
          const project = await commitProjectLifecycle((await readConfig()).dataRoot, body.id, "project-delete", body.token, body.selected);
          sendJson(res, 200, { ok: true, data: project });
        } catch (error) { projectError(res, sendJson, error); }
        finally { gate?.release(); }
        return true;
      }

      const deletedLifecycleMatch = url.pathname.match(/^\/projects\/([^/]+)\/(delete-review|restore-deleted-review|restore-deleted)$/);
      if (req.method === "POST" && deletedLifecycleMatch) {
        let gate: ReturnType<typeof ordinaryOperations.beginCapture> = null;
        try {
          const id = decodeURIComponent(deletedLifecycleMatch[1]);
          const action = deletedLifecycleMatch[2];
          const body = await readJson(req);
          if (!ordinaryLease || conversations.hasActiveProjectGeneration(id))
            throw new ProjectStateConflict("Finish active work before changing Project lifecycle.");
          gate = ordinaryOperations.beginCapture(ordinaryLease);
          if (!gate) throw new ProjectStateConflict("Project lifecycle is busy. Reopen the review.");
          await gate.drain();
          await Promise.all([projects.flush(), conversations.flushConversationWrites()]);
          const root = (await readConfig()).dataRoot;
          const data = action === "delete-review"
            ? await reviewProjectLifecycle(root, id, "project-delete")
            : action === "restore-deleted-review"
              ? await reviewProjectLifecycle(root, id, "project-restore")
              : await commitProjectLifecycle(root, id, "project-restore", body.token, body.selected);
          sendJson(res, 200, { ok: true, data });
        } catch (error) { projectError(res, sendJson, error); }
        finally { gate?.release(); }
        return true;
      }
  return false;
};

function projectError(res: Parameters<RouteHandler>[0]["res"], sendJson: Parameters<RouteHandler>[0]["sendJson"], error: unknown) {
  sendJson(res, (error instanceof ProjectStateConflict || error instanceof ProjectArchiveConflict) ? 409 : 400, {
    ok: false, ...(error instanceof ProjectArchiveDeletedMembersConflict || error instanceof ProjectDeleteDeletedMembersConflict
      ? { code: error.code } : {}),
    error: { message: error instanceof Error ? error.message : "Project mutation failed." },
  });
}

const handleSelectedStudio:RouteHandler=async context=>{
 if(!context.url.pathname.startsWith('/projects'))return false;
 const mode=context.url.searchParams.get('experience');
 if(mode!==null&&mode!=='zeroos'&&mode!=='zer0'){projectError(context.res,context.sendJson,Error('Project section invalid.'));return true;}
 try{
  if(mode!=='zer0'&&['/projects/sources','/projects/reveal'].includes(context.url.pathname))throw Error('Project source folders are available only in Coding.');
  if(mode==='zer0')await conversations.adoptCodingWorkspace('user',context.contentScope?.check);
  return await withConversationSection(mode==='zer0'?'zer0':'zeroos',()=>handleStudio(context));
 }catch(error){projectError(context.res,context.sendJson,error);return true;}
};

/** Scoped Personal adapter never reaches Studio Projects or Coding suppliers. */
export const handle:RouteHandler=async context=>{
 const scope=context.contentScope;
 if(!scope)return handleSelectedStudio(context);
 if(scope.principal==='studio'){
  try{const binding=conversationPartitionAccess(scope);if((await readConfig()).dataRoot!==binding.root)throw Error('The data root changed.');scope.check();}
  catch{context.sendJson(context.res,403,{ok:false,error:{message:'Content partition unavailable.'}});return true;}
  return handleSelectedStudio(context);
 }
 const {req,res,url,sendJson,readJson}=context;
 if(!url.pathname.startsWith('/projects'))return false;
 try{
  conversationPartitionAccess(scope);if(context.url.searchParams.has('experience')&&context.url.searchParams.get('experience')!=='zeroos')throw Error('Personal section unavailable.');if(!personalProjectRoute(req.method,url))throw Error('Unsupported feature.');
  const owner=createPersonalProjects(scope);let data:unknown;
  if(req.method==='GET')data=url.pathname==='/projects'?await owner.list():await owner.members(url.searchParams.get('projectId')!);
  else{
   const body=await readJson(req);scope.check();
   const create=req.method==='POST';const allowed=create?['id','name','note','expectedRevision']:['name','note','expectedRevision'];
   if(Object.keys(body).some(k=>!allowed.includes(k)))throw Error('Unsupported Project fields.');
   const revision=conversations.requireRevision(body.expectedRevision);
   if(create){if(body.id!==undefined&&typeof body.id!=='string')throw Error('Invalid id.');data=await owner.create({id:body.id as string|undefined,name:body.name as string,note:body.note as string|undefined},revision);}
   else data=await owner.update(url.pathname.slice('/projects/'.length),{name:body.name,note:body.note},revision);
  }
  scope.check();sendJson(res,req.method==='POST'?201:200,{ok:true,data});
 }catch{sendJson(res,403,{ok:false,code:'ZEROOS-CONTENT-PARTITION',error:{message:'Personal Project request refused.'}});}
 return true;
};
