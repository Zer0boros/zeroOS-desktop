/** Synthetic historical rows, created before experience existed. Never a product writer. */
import fs from 'node:fs/promises';
import path from 'node:path';
export async function seedLegacyConversationFixture(conversations:unknown[],currentId:string,revision=1,schemaVersion:1|2|3|4=4){
 const config=await import('./config.js');const {loadWorkspace,parseStoredWorkspace,flushConversationWrites}=await import('./conversations.js');
 await flushConversationWrites();const root=(await config.readConfig()).dataRoot;
 const workspace=parseStoredWorkspace('user',{schemaVersion,access:'user',revision,conversations,currentId,savedAt:1});
 const dir=path.join(root,'conversations');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'user.json'),JSON.stringify(workspace));
 return (await loadWorkspace('user')).workspace;
}
