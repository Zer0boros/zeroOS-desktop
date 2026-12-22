import {MANAGED_AREA_COLLISION} from '../../shared/contracts/managedCoding.js';
import {checkNativeCodingCaller} from '../nativeCodingCaller.js';
import {CONTENT_UI_ORIGIN} from '../requestGuard.js';
import {handle as handleSecurityCheck} from './codingSecurity.js';
import {handle as handleAdvisoryReview} from './codingReview.js';
import * as seedAdapter from '../conversationCodingAdapter.js';
import {parseConversationAccess} from '../conversations.js';
import { suggestBuildDestination, browseBuildDestination } from '../codingBuildDestination.js';
import {handle as handleProductActions} from './codingProductActions.js';
import {handle as handleCaller} from './codingCaller.js';
import {handle as handleProduct} from './codingProduct.js';
import { handle as handleExpiry } from './codingExpiry.js';
import { handle as handleRecovery } from './codingRecovery.js';
import * as supervisor from "../supervisor.js";
import * as codingAgent from "../codingAgent.js";
import * as permissions from "../permissions.js";
import { parseBuildTaskWait, waitForBuildTaskPage } from '../codingBuildWait.js';
import {withConversationSection} from '../conversationSection.js';
import {FolderPickerTimedOut} from '../storageFolderChooser.js';

import type { RouteHandler } from "./types.js";

const handleOrdinary: RouteHandler = async context => {
      const {req,res,url,sendJson,readJson,streamUpload,contentScope,checkUploadAdmission}=context;
      const zer0Origin=req.headers?.origin===CONTENT_UI_ORIGIN;
      const refuseLegacyFolderGrant=()=>{
        sendJson(res,403,{ok:false,error:{message:'Choose a working folder in ZER0.'}});
        return true;
      };
      const checkWorkingFolderCaller=()=>{
        if(!zer0Origin||req.aborted||res.destroyed)throw new Error('Use the local ZER0 app to choose a folder.');
        checkUploadAdmission?.();
        contentScope?.check();
      };
      if(zer0Origin&&req.method==='POST'&&['/coding/projects/build','/coding/projects/enroll','/coding/projects/register'].includes(url.pathname))
        return refuseLegacyFolderGrant();
      if((req.method==='POST'&&['/coding/working-folder/choose','/coding/working-folder/default'].includes(url.pathname))
       ||(['GET','POST'].includes(req.method??'')&&url.pathname==='/coding/working-folder/location')
       ||(req.method==='GET'&&url.pathname==='/coding/working-folder/current')){
        const caller=checkWorkingFolderCaller;
        try{
          caller();
          let checkDelivery:(()=>void)|undefined;
          const data=await withConversationSection('zer0',async()=>{
           if(url.pathname.endsWith('/current'))
            return seedAdapter.currentConversationWorkingFolder(url.searchParams.get('access'),url.searchParams.get('conversationId')??'',caller);
           if(url.pathname.endsWith('/location')){
            const nativeCaller=()=>checkNativeCodingCaller(context);
            if(req.method==='GET'){
             if(url.searchParams.get('setting')!=='session-saving')return seedAdapter.currentDefaultWorkingLocation();
             checkDelivery=nativeCaller;nativeCaller();return permissions.readSessionSaveCatalog();
            }
            const body=await readJson(req);
            if(body.version===2||body.version===3){
             checkDelivery=nativeCaller;nativeCaller();
             if(body.version===3)return seedAdapter.setDefaultSessionSaving(body,nativeCaller);
             try{return await seedAdapter.chooseFirstFileLocation(body,nativeCaller);}
             catch(error){if(error instanceof permissions.ManagedAreaCollision)return MANAGED_AREA_COLLISION;throw error;}
            }
            if(Object.keys(body).length!==1||body.version!==1)throw new Error('Invalid folder picker request.');
            return seedAdapter.chooseDefaultWorkingLocation(caller);
           }
           const input=await readJson(req);
           return url.pathname.endsWith('/choose')?seedAdapter.chooseConversationWorkingFolder(input,caller):seedAdapter.prepareDefaultWorkingFolder(input,caller);
          });
          checkDelivery?.();
          if(data===MANAGED_AREA_COLLISION)sendJson(res,409,{ok:false,error:{code:MANAGED_AREA_COLLISION,message:'The working folder already contains files.'}});
          else sendJson(res,200,{ok:true,data});
        }catch(error){
          const header=url.pathname==='/coding/working-folder/choose';
          const message=header && error instanceof FolderPickerTimedOut
            ? 'The folder picker timed out. Click Choose folder to try again.'
            : header && error instanceof seedAdapter.ProjectFolderRequired
              ? 'Choose the top folder of an existing Git project. To create new files in a plain folder, start a new Coding chat and choose where to save when asked.'
              : 'Couldn’t open that folder. Choose a working folder from the chat.';
          sendJson(res,409,{ok:false,error:{message}});
        }
        return true;
      }
      if(['/coding/save-elsewhere','/coding/restored-captures','/coding/restored-captures/adopt'].includes(url.pathname)&&['GET','POST'].includes(req.method??'')){
        if(req.method==='POST'&&url.pathname==='/coding/save-elsewhere'){
          if(!zer0Origin)return refuseLegacyFolderGrant();
          try{
            checkWorkingFolderCaller();
            const body=await readJson(req);
            const data=await withConversationSection('zer0',()=>seedAdapter.saveCodingElsewhereFromPicker(body,checkWorkingFolderCaller));
            sendJson(res,200,{ok:true,data});
          }catch{
            sendJson(res,409,{ok:false,error:{message:'Save elsewhere could not be confirmed. Check the saved chats before trying again.'}});
          }
          return true;
        }
        try{let data:unknown;
          if(req.method==='POST'){const body=await readJson(req);data=url.pathname==='/coding/restored-captures/adopt'?await seedAdapter.adoptRestoredCodingCapture(body):(()=>{throw new Error('Read-only capture route.');})();}
          else{const access=parseConversationAccess(url.searchParams.get('access')),operationId=url.searchParams.get('operationId');data=operationId?await seedAdapter.getCodingSeedOperation(access,operationId):url.pathname==='/coding/save-elsewhere'?await seedAdapter.proposeSaveCodingElsewhere(access,url.searchParams.get('conversationId')??'',url.searchParams.get('taskId')??''):url.pathname==='/coding/restored-captures/adopt'?await seedAdapter.proposeRestoredCodingAdoption(access,url.searchParams.get('captureId')??'',url.searchParams.get('codingProjectId')??''):url.searchParams.has('captureId')?await seedAdapter.inspectRestoredCodingCapture(access,url.searchParams.get('captureId')??'',url.searchParams.get('codingProjectId')??''):await seedAdapter.getRestoredCodingCaptures(access);}
          if(Buffer.byteLength(JSON.stringify(data))>(req.method==='GET'&&url.pathname==='/coding/restored-captures'&&url.searchParams.has('captureId')?2*1024*1024:131072))throw new Error('Capture observation exceeds page capacity.');sendJson(res,200,{ok:true,data});
        }catch(e){sendJson(res,409,{ok:false,error:{message:e instanceof Error?e.message:'Seed operation unavailable.'}});}return true;
      }
      if(url.pathname==='/coding/scoped-save'&&['GET','POST'].includes(req.method??'')){/* zer0a-gates: closed. GET reports no active consent (stored ones are inert); POST changes nothing. */try{if(req.method==='GET'){const st=await codingAgent.scopedSaveStatus();sendJson(res,200,{ok:true,data:{version:1,peRevision:st.peRevision,consents:[]}});}else sendJson(res,410,{ok:false,error:{message:'Automatic saving was removed. Changes wait for Review unless Approve for me is on.'}});}catch(e){sendJson(res,409,{ok:false,error:{message:e instanceof Error?e.message:'Scoped saving unavailable.'}});}return true;}
      if(url.pathname==='/coding/scoped-access'&&['GET','POST'].includes(req.method??'')){try{const body=req.method==='POST'?await readJson(req):null;if(req.method==='POST'&&!body)throw new Error('Invalid folder access request.');if(zer0Origin&&body?.op==='allow')return refuseLegacyFolderGrant();const data=body?await codingAgent.scopedAccessControl(body):await codingAgent.scopedAccessStatus();sendJson(res,200,{ok:true,data});}catch(e){sendJson(res,409,{ok:false,error:{message:e instanceof Error?e.message:'Scoped access unavailable.'}});}return true;}
      if(url.pathname==='/coding/projects/enroll'&&req.method==='POST'){try{sendJson(res,200,{ok:true,data:await codingAgent.enrollScopedProject(await readJson(req))});}catch(e){sendJson(res,409,{ok:false,error:{message:e instanceof Error?e.message:'Project enrollment unavailable.'}});}return true;}
      if(url.pathname==='/coding/managed-area'&&['GET','POST'].includes(req.method??'')){try{const body=req.method==='POST'?await readJson(req):null;if(req.method==='POST'&&!body)throw new Error('Invalid folder access request.');if(zer0Origin&&(body?.op==='allow'||body?.op==='set-default'))return refuseLegacyFolderGrant();const data=body?await codingAgent.managedAreaControl(body):await codingAgent.getManagedArea(url.searchParams.get('parent')??undefined,url.searchParams.get('areaId')??undefined);sendJson(res,200,{ok:true,data});}catch(e){sendJson(res,409,{ok:false,...(e instanceof permissions.ManagedAreaCollision?{code:e.code}:{}),error:{message:e instanceof Error?e.message:'Managed area unavailable.'}});}return true;}
      if(req.method==='GET'&&url.pathname==='/coding/build/result'){try{const id=url.searchParams.get('id')??'';await codingAgent.assertBuildObservationVersion(url.searchParams.get('observationVersion'),[id]);sendJson(res,200,{ok:true,data:await codingAgent.getCodingBuildResult(id,url.searchParams.get('path')??undefined,url.searchParams.get('sourceDiff')==='1')});}catch(e){sendJson(res,e instanceof codingAgent.CodingControlRefusal?e.status:409,{ok:false,error:{message:e instanceof Error?e.message:'Result unavailable.'}});}return true;}
      // B20: read-only folder check after an unknown Apply; merge permission plus the bound candidate digest. Writes nothing.
      if(req.method==='GET'&&url.pathname==='/coding/build/folder-check'){try{sendJson(res,200,{ok:true,data:await codingAgent.checkCodingTaskFolder(url.searchParams.get('id')??'',url.searchParams.get('candidateDigest'))});}catch(e){sendJson(res,e instanceof codingAgent.CodingControlRefusal?e.status:409,{ok:false,error:{message:e instanceof codingAgent.CodingControlRefusal?e.message:'Folder check unavailable; nothing was changed.'}});}return true;}
      // B7: one-time Owner OK for foreign project instructions. Distinct from needs-folder-consent; never widens grants/roots.
      if(req.method==='POST'&&url.pathname==='/coding/projects/instructions-approve'){try{const body=await readJson(req);sendJson(res,200,{ok:true,data:await codingAgent.acknowledgeProjectInstructionsOwnerOk({projectId:typeof body.projectId==='string'?body.projectId:'',confirm:body.confirm===true})});}catch(e){sendJson(res,e instanceof codingAgent.CodingControlRefusal?e.status:409,{ok:false,error:{message:e instanceof Error?e.message:'Instructions approval unavailable.'}});}return true;}
      if(req.method==='POST'&&url.pathname==='/coding/build/open-source'){
        const checkCaller=()=>{
          if(req.headers.origin!==CONTENT_UI_ORIGIN||req.aborted||res.destroyed)throw new codingAgent.CodingControlRefusal('Use the local ZER0 file panel to open source.',403);
          checkUploadAdmission?.();
          contentScope?.check();
        };
        checkCaller();
        const data=await codingAgent.openCodingResultSource(await readJson(req),checkCaller);
        sendJson(res,200,{ok:true,data});
        return true;
      }
      if(req.method==='POST'&&url.pathname==='/coding/build/reveal'){try{sendJson(res,200,{ok:true,data:await codingAgent.revealCodingBuildResult(await readJson(req))});}catch(e){sendJson(res,e instanceof codingAgent.CodingControlRefusal?e.status:409,{ok:false,error:{message:e instanceof Error?e.message:'Directory reveal unavailable.'}});}return true;}
      if (req.method === 'GET' && ['/coding/build/catalog','/coding/build/task','/coding/build/candidate','/coding/projects/build-destination'].includes(url.pathname)) {
        try {
          const id = url.searchParams.get('id') ?? '', cursor = url.searchParams.get('cursor') ?? undefined;
          const data = url.pathname === '/coding/build/catalog' ? await codingAgent.getCodingBuildCatalog(cursor)
            : url.pathname === '/coding/build/task' ? await (async () => {
              // B2: opt-in bounded long-poll of this same versioned page (no events endpoint).
              const revision = url.searchParams.get('revision') ?? undefined, waitMs = parseBuildTaskWait(url.searchParams.get('wait'));
              const read = () => codingAgent.getCodingBuildTaskPage(id, { cursor, revision });
              if (!revision || cursor || waitMs === 0) return await read();
              // CR L-4: a malformed observationVersion is refused before any wait (the row-aware check still runs after).
              const requested = url.searchParams.get('observationVersion');
              if (requested !== null && requested !== '2' && requested !== '3') throw new codingAgent.CodingControlRefusal('Unsupported Build observation version.', 400);
              const gone = new AbortController(), close = () => { if (!res.writableFinished) gone.abort(); };
              res.once('close', close);
              try {
                const outcome = await waitForBuildTaskPage({ read, waitMs, key: contentScope?.sessionId ?? 'local', signal: gone.signal, check: checkUploadAdmission });
                return outcome.kind === 'page' ? outcome.page : null;
              } finally { res.off('close', close); }
            })()
            : url.pathname === '/coding/build/candidate' ? await codingAgent.getCodingBuildCandidatePage(id, cursor)
            : await suggestBuildDestination();
          if (data === null) return true; // B2: the client left during its wait; nothing is sent.
          // Run60: observation version negotiation for every exposed Build task row.
          if (url.pathname !== '/coding/projects/build-destination') {
            const rows = 'tasks' in data ? data.tasks : 'task' in data && data.task ? [data.task] : [];
            await codingAgent.assertBuildObservationVersion(url.searchParams.get('observationVersion'), [...(url.pathname === '/coding/build/catalog' ? [] : [id]), ...rows.flatMap(row => [row.id, ...((row.successors ?? []) as (string | { id: string })[]).map(s => typeof s === 'string' ? s : s.id)])]);
          }
          if (Buffer.byteLength(JSON.stringify({ok:true,data})) > 131072) throw new Error('Build observation capacity exceeded.');
          sendJson(res, 200, { ok: true, data });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Build observation unavailable.';
          if (error instanceof codingAgent.CodingControlRefusal) { sendJson(res, error.status, { ok: false, error: { message } }); return true; }
          const status = /authority|approval/i.test(message) ? 403 : /not found/i.test(message) ? 404 : /Invalid.*(cursor|wait)/i.test(message) ? 400 : 503;
          sendJson(res, status, { ok: false, error: { message } });
        }
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/coding/projects/build-destination/browse') {
        if (!supervisor.canAcceptAIRequests() || !(await permissions.authorize('coding.project.approve')).allowed) {
          sendJson(res, 409, { ok: false, error: { message: 'Build folder selection requires READY and Mac admin authority.' } }); return true;
        }
        sendJson(res, 200, { ok: true, data: await browseBuildDestination() }); return true;
      }
      if (req.method === 'POST' && url.pathname === '/coding/tasks/preview') {
        const body = await readJson(req);
        const data = await codingAgent.previewCodingBuildTask(typeof body.id === 'string' ? body.id : '', body.confirm === true);
        sendJson(res, 200, { ok: true, data }); return true;
      }

      if (req.method === "GET" && url.pathname === "/coding/status") {
        sendJson(res, 200, { ok: true, data: await codingAgent.listStatus() });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/coding/projects/browse") {
        if (!supervisor.canAcceptAIRequests()) {
          sendJson(res, 409, { ok: false, error: { message: `Project inspection is unavailable while zeroOS is ${supervisor.status().lifecycle.toUpperCase()}.` } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await codingAgent.browseProject() });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/coding/projects/tree") {
        const projectId = url.searchParams.get("projectId") ?? "";
        const decision = await permissions.authorize("coding.task.create", projectId);
        if (!decision.allowed) {
          sendJson(res, 403, { ok: false, error: { message: decision.reason } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await codingAgent.listProjectTree({
          projectId,
          directory: url.searchParams.get("directory") ?? undefined,
          expectedScope: url.searchParams.get("expectedScope") ?? undefined,
        }) });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/projects/build") {
        const decision = await permissions.authorize("coding.project.approve");
        if (!decision.allowed) { sendJson(res, 403, { ok: false, error: { message: decision.reason } }); return true; }
        const body = await readJson(req);
        if (body.confirm !== true || typeof body.destination !== 'string' || typeof body.name !== 'string') {
          sendJson(res, 400, { ok: false, error: { message: "Build creation requires explicit destination, name and Mac admin confirmation." } }); return true;
        }
        const data = await codingAgent.createCodingBuildProject({ destination: body.destination, name: body.name });
        sendJson(res, 201, { ok: true, data }); return true;
      }
      if (req.method === "POST" && ["/coding/tasks/dispose-interrupted", "/coding/tasks/continue", "/coding/tasks/retire-run"].includes(url.pathname)) {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        if (body.confirm !== true) { sendJson(res, 400, { ok: false, error: { message: "Explicit Mac admin confirmation required." } }); return true; }
        const moreSteps = body.moreSteps === undefined ? undefined : body.moreSteps;
        if (url.pathname === '/coding/tasks/continue' && moreSteps !== undefined && (typeof moreSteps !== 'number' || !Number.isSafeInteger(moreSteps))) {
          sendJson(res, 400, { ok: false, error: { message: "moreSteps must be a safe integer." } }); return true;
        }
        const data = url.pathname === '/coding/tasks/dispose-interrupted' ? await codingAgent.disposeInterruptedBuildTask(id, true)
          : url.pathname === '/coding/tasks/retire-run' ? await codingAgent.retireCodingBuildRun(id, typeof body.runId === 'string' ? body.runId : '', true)
          : await codingAgent.continueCodingBuildTask(id, { prompt: typeof body.prompt === 'string' ? body.prompt : undefined, moreSteps: typeof moreSteps === 'number' ? moreSteps : undefined });
        sendJson(res, url.pathname === '/coding/tasks/continue' ? 202 : 200, { ok: true, data }); return true;
      }

      // B15: rewind to before a step via Continue/continuedFrom (checkpoint commit tree seed).
      if (req.method === "POST" && url.pathname === "/coding/tasks/rewind") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        if (body.confirm !== true) { sendJson(res, 400, { ok: false, error: { message: "Explicit Mac admin confirmation required." } }); return true; }
        if (typeof body.beforeStep !== 'number' || !Number.isSafeInteger(body.beforeStep)) {
          sendJson(res, 400, { ok: false, error: { message: "beforeStep must be a safe integer." } }); return true;
        }
        const data = await codingAgent.rewindCodingBuildTask(id, {
          beforeStep: body.beforeStep,
          prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
        });
        sendJson(res, 202, { ok: true, data }); return true;
      }

      // B8 Needs-you / steer (BE). Prediction chip UI is Mac/Screens; these expose the fields.
      if (req.method === "POST" && url.pathname === "/coding/tasks/needs-you") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        if (body.confirm !== true) { sendJson(res, 400, { ok: false, error: { message: "Explicit confirmation required." } }); return true; }
        const data = await codingAgent.pauseCodingBuildNeedsYou(id, {
          confirm: true,
          reasonCode: typeof body.reasonCode === 'string' ? body.reasonCode as 'three_strike'|'unclear'|'owner_pause'|'steer_now'|'repeated_refusal'|'invalid_streak' : undefined,
          reason: typeof body.reason === 'string' ? body.reason : undefined,
          options: Array.isArray(body.options) ? body.options as { id: string; label: string }[] : undefined,
        });
        sendJson(res, 200, { ok: true, data }); return true;
      }
      if (req.method === "POST" && url.pathname === "/coding/tasks/needs-you-resume") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        if (body.confirm !== true) { sendJson(res, 400, { ok: false, error: { message: "Explicit confirmation required." } }); return true; }
        const resumeSteps = body.moreSteps === undefined ? undefined : body.moreSteps;
        if (resumeSteps !== undefined && (typeof resumeSteps !== 'number' || !Number.isSafeInteger(resumeSteps))) {
          sendJson(res, 400, { ok: false, error: { message: "moreSteps must be a safe integer." } }); return true;
        }
        const data = await codingAgent.resumeCodingBuildNeedsYou(id, { confirm: true, prompt: typeof body.prompt === 'string' ? body.prompt : undefined, moreSteps: typeof resumeSteps === 'number' ? resumeSteps : undefined });
        sendJson(res, 202, { ok: true, data }); return true;
      }
      if (req.method === "POST" && url.pathname === "/coding/tasks/steer") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        if (typeof body.text !== 'string') { sendJson(res, 400, { ok: false, error: { message: "Steer text required." } }); return true; }
        const force = body.forceMode === 'steer' || body.forceMode === 'queue' || body.forceMode === 'steer_now' ? body.forceMode : undefined;
        const data = await codingAgent.submitCodingBuildSteer(id, { text: body.text, forceMode: force });
        sendJson(res, 200, { ok: true, data }); return true;
      }
      if (req.method === "POST" && url.pathname === "/coding/tasks/steer-flip") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        const data = await codingAgent.flipCodingBuildSteerPrediction(id, { deliveryId: typeof body.deliveryId === 'string' ? body.deliveryId : undefined });
        sendJson(res, 200, { ok: true, data }); return true;
      }
      if (req.method === "POST" && url.pathname === "/coding/tasks/steer-cancel") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        const data = await codingAgent.cancelCodingBuildSteer(id, { deliveryId: typeof body.deliveryId === 'string' ? body.deliveryId : undefined });
        sendJson(res, 200, { ok: true, data }); return true;
      }
      if (req.method === "POST" && url.pathname === "/coding/tasks/steer-now") {
        const body = await readJson(req), id = typeof body.id === 'string' ? body.id : '';
        const task = (await codingAgent.listStatus()).tasks.find(item => item.id === id);
        const decision = await permissions.authorize("coding.task.create", task?.projectId);
        if (!task || !decision.allowed) { sendJson(res, 403, { ok: false, error: { message: "Task authority unavailable." } }); return true; }
        if (typeof body.text !== 'string') { sendJson(res, 400, { ok: false, error: { message: "Steer text required." } }); return true; }
        const data = await codingAgent.steerCodingBuildNow(id, { text: body.text });
        sendJson(res, 200, { ok: true, data }); return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/projects/register") {
        const decision = await permissions.authorize("coding.project.approve");
        if (!decision.allowed || !supervisor.canAcceptAIRequests()) {
          sendJson(res, 409, { ok: false, error: { message: `Coding project access can only be granted while zeroOS is READY. Current lifecycle: ${supervisor.status().lifecycle}.` } });
          return true;
        }
        const body = await readJson(req);
        const data = await codingAgent.registerProject({
          name: typeof body.name === "string" ? body.name : undefined,
          path: typeof body.path === "string" ? body.path : undefined,
          allowedRoots: Array.isArray(body.allowedRoots) ? body.allowedRoots.map(String) : [],
        });
        await permissions.grantProject({ projectId: data.id, path: data.realPath, allowedRoots: data.allowedRoots });
        sendJson(res, 201, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && (url.pathname === "/coding/tasks/create" || url.pathname === "/coding/tasks/build")) {
        if (!supervisor.canAcceptAIRequests()) {
          sendJson(res, 409, { ok: false, error: { message: `Coding Agent is unavailable while zeroOS is ${supervisor.status().lifecycle.toUpperCase()}.` } });
          return true;
        }
        const body = await readJson(req);
        const decision = await permissions.authorize("coding.task.create", typeof body.projectId === "string" ? body.projectId : undefined);
        if (!decision.allowed) {
          sendJson(res, 403, { ok: false, error: { message: decision.reason } });
          return true;
        }
        const submit = url.pathname === "/coding/tasks/build" ? codingAgent.submitCodingBuildTask : codingAgent.submitCodingRuntimeTask;
        const data = await submit({
          projectId: typeof body.projectId === "string" ? body.projectId : undefined,
          prompt: typeof body.prompt === "string" ? body.prompt : undefined,
          targetPaths: Array.isArray(body.targetPaths) ? body.targetPaths.map(String) : [],
          expectedScope: typeof body.expectedScope === "string" ? body.expectedScope : undefined,
        });
        sendJson(res, 202, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/tasks/cancel") {
        const body = await readJson(req);
        const data = await codingAgent.cancelTask(String(body.id ?? ""));
        sendJson(res, 200, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/tasks/question") {
        const data = await codingAgent.queueCodingBuildQuestion(await readJson(req), () => {
          checkUploadAdmission?.();
          contentScope?.check();
        });
        sendJson(res, 202, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/tasks/review") {
        const body = await readJson(req);
        const id = String(body.id ?? "");
        const task = (await codingAgent.listStatus()).tasks.find((item) => item.id === id);
        const decision = body.decision === "approve" || body.decision === "reject" ? body.decision : "";
        const permission = await permissions.authorize("coding.candidate.review", task?.projectId);
        if (!permission.allowed) {
          sendJson(res, 403, { ok: false, error: { message: permission.reason } });
          return true;
        }
        if (!decision) {
          sendJson(res, 400, { ok: false, error: { message: "Review decision must be approve or reject." } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await codingAgent.reviewTask(
          id, decision, typeof body.note === "string" ? body.note : "",
          typeof body.candidateDigest === "string" ? body.candidateDigest : undefined,
          body.confirmLocalVersion === true, body.selectedPaths,
        ) });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/tasks/merge") {
        const body = await readJson(req);
        const id = String(body.id ?? "");
        const task = (await codingAgent.listStatus()).tasks.find((item) => item.id === id);
        const permission = await permissions.authorize("coding.candidate.merge", task?.projectId);
        if (!permission.allowed) {
          sendJson(res, 403, { ok: false, error: { message: permission.reason } });
          return true;
        }
        if (body.confirm !== true) {
          sendJson(res, 400, { ok: false, error: { message: "Merge Gate requires explicit confirmation." } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await codingAgent.mergeTask(id, typeof body.candidateDigest === "string" ? body.candidateDigest : undefined) });
        return true;
      }

      // B16 Undo Apply: an explicit owner control only (confirm: true), never automatic; not discard.
      if (req.method === "POST" && url.pathname === "/coding/tasks/undo-apply") {
        const body = await readJson(req);
        const id = String(body.id ?? "");
        const task = (await codingAgent.listStatus()).tasks.find((item) => item.id === id);
        const permission = await permissions.authorize("coding.candidate.merge", task?.projectId);
        if (!permission.allowed) {
          sendJson(res, 403, { ok: false, error: { message: permission.reason } });
          return true;
        }
        if (body.confirm !== true) {
          sendJson(res, 400, { ok: false, error: { message: "Undo Apply requires explicit confirmation." } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await codingAgent.undoApplyTask(id, typeof body.candidateDigest === "string" ? body.candidateDigest : undefined, true) });
        return true;
      }

      // B16 follow-up (N-3): the way out of an unfinished Undo. Same permission and explicit confirmation as Undo;
      // each is audited (Undo-resume / Undo-abandon) and never automatic.
      if (req.method === "POST" && (url.pathname === "/coding/tasks/undo-resume" || url.pathname === "/coding/tasks/undo-abandon")) {
        const body = await readJson(req);
        const id = String(body.id ?? "");
        const task = (await codingAgent.listStatus()).tasks.find((item) => item.id === id);
        const permission = await permissions.authorize("coding.candidate.merge", task?.projectId);
        if (!permission.allowed) {
          sendJson(res, 403, { ok: false, error: { message: permission.reason } });
          return true;
        }
        const resume = url.pathname === "/coding/tasks/undo-resume";
        if (body.confirm !== true) {
          sendJson(res, 400, { ok: false, error: { message: resume ? "Undo resume requires explicit confirmation." : "Undo abandon requires explicit confirmation." } });
          return true;
        }
        const digest = typeof body.candidateDigest === "string" ? body.candidateDigest : undefined;
        sendJson(res, 200, { ok: true, data: await (resume ? codingAgent.resumeUndoTask(id, digest, true) : codingAgent.abandonUndoTask(id, digest, true)) });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/coding/tasks/discard") {
        const body = await readJson(req);
        const data = await codingAgent.discardTask(String(body.id ?? ""));
        sendJson(res, 200, { ok: true, data });
        return true;
      }
  return false;
};

export const handle:RouteHandler=async context=>{
  // Preserve specialized routes and their own error contracts. Only ordinary
  // Coding's explicitly typed pre-effect refusals become definite HTTP errors.
  if(await handleSecurityCheck(context)||await handleAdvisoryReview(context)||await handleProductActions(context)||await handleProduct(context)||await handleCaller(context)||await handleExpiry(context)||await handleRecovery(context))return true;
  try{return await handleOrdinary(context);}catch(error){
    if(typeof codingAgent.CodingControlRefusal!=='function'||!(error instanceof codingAgent.CodingControlRefusal))throw error;
    context.sendJson(context.res,error.status,{ok:false,error:{message:error.message}});return true;
  }
};
