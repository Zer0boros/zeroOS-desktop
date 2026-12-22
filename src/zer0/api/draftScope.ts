import type {WorkspacePayload} from '../../lib/zeroos/conversationDurability';

// Bind the exact server projection, including projections returned by mark-read and rename.
// Neither the opaque tag nor its provenance is a field on the saved workspace.
const draftScopes=new WeakMap<WorkspacePayload,{tag:string;read:boolean}>();
export const workspaceDraftScope=(workspace:WorkspacePayload)=>draftScopes.get(workspace);

export function bindCodingWorkspace(payload:unknown,read:boolean){
 const data=payload as {workspace?:WorkspacePayload;draftScope?:unknown}|undefined;
 if(data?.workspace&&typeof data.workspace==='object'&&typeof data.draftScope==='string'&&/^[a-f0-9]{64}$/.test(data.draftScope)){
  draftScopes.set(data.workspace,{tag:data.draftScope,read});
 }
}
