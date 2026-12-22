import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RecordedBuildActivity,recordedStepLabel} from '../src/zer0/chat/BuildActivity';
import {buildRunLabel} from '../src/zer0/state/buildController';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
test('file-only Node success remains command success, shown as Finished, no results',async()=>{
 const f=await conversationFixture();try{
 const run={id:'run',argv:['--test','app/calculator.js'],state:'settled' as const,result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'ok 1 - app/calculator.js\n# tests 1\n# pass 1',stderr:''}};
 assert.equal(buildRunLabel(run),'Command exited 0 · settled');
 const html=renderToStaticMarkup(<RecordedBuildActivity build={f.build} state={{...f.build.getSnapshot(),task:conversationView('t',{runCount:1}),runs:[run]}}/>);
 // A3: the caveat sentence is gone; exit 0 is shown as the neutral dash "Finished, no results", never ✓.
 assert.match(html,/data-evidence="noResults"[^>]*><span[^>]*aria-label="Finished, no results">–</);assert.doesNotMatch(html,/data-evidence="done"[^>]*><span[^>]*aria-label="Done">✓<\/span><span[^>]*>Done<\/span><\/span> <strong>Command/);assert.doesNotMatch(html,/assertions.*entrypoint/i);assert.doesNotMatch(html,/PASS · settled/);
 assert.equal(recordedStepLabel({n:1,action:'FINAL',outcome:'confirmed',summary:'FINAL confirmed.'}),'Final checks');
 }finally{f.dispose();}
});
