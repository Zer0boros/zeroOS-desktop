import assert from 'node:assert/strict';

// Run in a fresh process against an existing synthetic home, so the old owner's
// in-memory unconfirmed-work flag cannot by itself cause this refusal.
if(!process.env.ZEROOS_BUILD_FIXTURE_HOME)throw new Error('A shared synthetic Coding fixture is required.');
const {coding,config,sessions}=await import('./codingBuild.fixture.js');
const [conversationId,taskId]=process.argv.slice(2);
const root=(await config.readConfig()).dataRoot,origin=await coding.readCodingTaskOrigin(root,taskId);
assert.ok(origin);
const classification=await (await sessions.openCodingAgentSessions(root)).classifyCodingInterruption(origin);
assert.equal(classification.kind,'historical');assert.equal(classification.lifecycle,'interrupted');
const del=await import('./codingSessionDelete.js');
del.setCodingSessionTrashForTests({inTrash:()=>false,async move(){throw Error('Unavailable in a worker');},async locate(){return null;}});
const input={version:1,access:'user',conversationId};
const preview=await del.previewCodingSessionDelete(input);
assert.equal(preview.working,false);assert.match(preview.blockedReason??'',/stopped draft/);
await assert.rejects(del.deleteCodingSession({...input,files:'keep',confirmation:preview.confirmation,operationId:'historical-stop-keep'}),/private draft|remaining files/);
