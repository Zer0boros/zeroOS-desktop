import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Seeds a ZER0 Coding row exactly as a 69201-or-earlier build left it in Recently Deleted.
 * From 69202 a Coding session never enters Recently Deleted (codingSessionDelete.ts), but such
 * legacy rows keep their Restore and expiry purge. Synthetic roots only.
 */
export async function seedRecentlyDeletedCodingSession(root:string,access:'user'|'advanced'|'admin',id:string,deletedAt=Date.now()){
 const {PROJECT_RECOVERY_MS}=await import('./projects.js');
 const dir=path.join(root,'conversations'),primaryFile=path.join(dir,`${access}.json`);
 const primary=JSON.parse(await fs.readFile(primaryFile,'utf8'));
 const file=primary.schemaVersion===8?path.join(dir,`coding-${access}.json`):primaryFile;
 const workspace=file===primaryFile?primary:JSON.parse(await fs.readFile(file,'utf8'));
 const row=workspace.conversations.find((c:{id:string})=>c.id===id);
 if(!row||row.experience!=='zer0'||(row.state??'active')!=='active')throw new Error('The legacy seed needs an active Coding row.');
 Object.assign(row,{state:'deleted',deletedAt,purgeAfter:deletedAt+PROJECT_RECOVERY_MS,beforeDeleteState:'active'});
 workspace.revision+=1;workspace.savedAt=deletedAt;
 await fs.writeFile(file,JSON.stringify(workspace,null,2)+'\n');
}
