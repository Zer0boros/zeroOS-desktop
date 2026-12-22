/** Existing causes retain their meaning. Member archive is a closed forward form. */
export type ArchiveCause = {kind:'individual'} | {kind:'project';projectId:string} | {kind:'member';version:1;projectId:string};
export function parseArchiveCause(value:unknown,projectId?:string):ArchiveCause {
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Conversation archive cause is invalid.');
 const c=value as Record<string,unknown>;
 if(c.kind==='individual'&&Object.keys(c).length===1&&!projectId)return {kind:'individual'};
 if(c.kind==='project'&&Object.keys(c).length===2&&projectId&&c.projectId===projectId)return {kind:'project',projectId};
 if(c.kind==='member'&&Object.keys(c).length===3&&c.version===1&&projectId&&c.projectId===projectId)return {kind:'member',version:1,projectId};
 throw Error('Conversation archive cause is invalid.');
}
