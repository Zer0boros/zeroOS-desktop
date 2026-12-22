/** Fixed stopped-worker read-only parser pass. No initialization or authority issuance. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readContentLayout} from '../server/contentLayout.js';
import {readIdentityCheckpoint,parseIdentityStore} from '../server/identity.js';
import {validatePersonalWorkspace} from '../server/conversations.js';
import {parseProjectsStore} from '../server/projects.js';
import {assertProjectArchiveSettled} from '../server/projectArchiveTransition.js';
import {assertBioVaultImportsSettled} from '../server/biovaultImports.js';
import {parseBioVaultStore} from '../server/biovault.js';
import {validateAppleHealthLifecycle} from '../server/appleHealth.js';
const [root,stage]=process.argv.slice(2);
if(process.argv.length!==4||!root||!stage||path.dirname(root)!==path.dirname(stage)||!/^\.zeroos-layout-[a-f0-9-]{36}$/.test(path.basename(stage)))throw Error('Fixed sibling stage required.');
readContentLayout(root,1);
await assertProjectArchiveSettled(root);
let vault:ReturnType<typeof parseBioVaultStore>|undefined;
try{vault=parseBioVaultStore(JSON.parse(await fs.readFile(path.join(root,'biovault/vault.json'),'utf8')));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
await assertBioVaultImportsSettled(path.join(root,'biovault'),vault?.documents??[],vault!==undefined);
await validateAppleHealthLifecycle(root);
const originalStore=await fs.readFile(path.join(root,'identity/store.json'));
const parsedStore=parseIdentityStore(originalStore.toString());
const checkpoint=await readIdentityCheckpoint(root);
if(!originalStore.equals(await fs.readFile(path.join(root,'identity/store.json')))||JSON.stringify(checkpoint?.store)!==JSON.stringify(parsedStore))throw Error('Identity generation changed during parser qualification.');
if(!checkpoint||checkpoint.store.authRun.state!=='clean')throw Error('Clean retired Identity required.');
// Owner ruling 21: no content foundation slot; the staged Personal parent must be empty.
if((await fs.readdir(path.join(stage,'personal'))).length)throw Error('Personal provisioning must start empty.');
console.log(JSON.stringify({storeId:checkpoint.store.storeId,epoch:checkpoint.store.epoch,revision:checkpoint.store.revision,storeSha256:createHash('sha256').update(originalStore).digest('hex')}));
