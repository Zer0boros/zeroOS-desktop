/** Fresh-process replay against only the parent test's disposable root. */
import assert from 'node:assert/strict';
import {coding,config,fs,path} from './codingBuild.fixture.js';
const conversations=await import('./conversations.js');
const {routeConversationTurn}=await import('./conversationCodingAdapter.js');
const [root,taskId]=process.argv.slice(2);assert.equal((await config.readConfig()).dataRoot,root);
const workspace=(await conversations.loadWorkspace('user')).workspace;
const files=[path.join(root,'coding/store.json'),path.join(root,'conversations/user.json'),path.join(root,'agent-sessions/store.json')];
const before=await Promise.all(files.map(f=>fs.readFile(f).catch(()=>null)));
await assert.rejects(routeConversationTurn({version:1,access:'user',conversationId:'conversation',userMessageId:'typed',requestId:'request',expectedRevision:workspace.revision}),/not admitted|reservation/);
assert.ok(!(await coding.listStatus()).tasks.some(t=>t.id===taskId));
for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]).catch(()=>null),before[i]);
console.log('Fresh process rejects retained unadmitted workRef; no store mutation or dispatch.');
