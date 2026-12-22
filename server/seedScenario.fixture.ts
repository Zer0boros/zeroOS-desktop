import {coding,fs,path,responses,permissions,home} from './codingBuild.fixture.js';
import * as c from './conversations.js';
export async function sourceBuild(kind:'failed'|'review_ready'|'approved',key:string,managed=true,extraFiles:Record<string,string>={}){
 let area=(await permissions.readManagedArea()).area;
 if(managed&&!area){const parent=await fs.mkdtemp(path.join(home,'source-area-'));area=(await coding.managedAreaControl({version:1,operationId:key+'-area',expectedPeRevision:0,op:'allow',parent:{path:parent}})).area;}
 let w=(await c.loadWorkspace('user')).workspace;const chat=await c.createConversation({version:1,operationId:key,access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});w=(await c.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);rows.find(x=>x.id===chat.conversationId)!.messages.push({id:key+'-turn',role:'user',content:'Build a simple app',createdAt:Date.now()});w=await c.saveWorkspace('user',rows,chat.conversationId,w.revision);
 const input={access:'user' as const,conversationId:chat.conversationId,userMessageId:key+'-turn',requestId:key+'-request',expectedRevision:w.revision};
 const project=managed?await coding.allocateManagedLocation({area:area!,access:'user',conversationId:chat.conversationId},async p=>p):await coding.createCodingBuildProject({destination:home,name:key});
 w=await c.associateConversationCodingProject(input,project.id);input.expectedRevision=w.revision;const issued=await c.publishConversationCodingWork(input);
 responses.push({action:'CREATE',path:'app/index.js',text:kind==='failed'?'const answer = ;\n':'const answer = 1;\n'},
  ...Object.entries(extraFiles).map(([path,text])=>({action:'CREATE',path,text})),
  ...Array.from({length:kind==='failed'?3:1},()=>({action:'FINAL',summary:'done'})));
 let task=await coding.submitConversationCodingTask(issued.reservation,false);if(kind==='approved')task=await coding.reviewTask(task.id,'approve','',task.binding!.digest);if(task.status!==kind)throw new Error('Fixture source failed: '+JSON.stringify(task.error));return {project,task,chatId:chat.conversationId,area};
}
