import React from 'react';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {parseInstallationDiagnostics} from '../shared/contracts/installationDiagnostics';
import {InstallationDiagnosticsDetails} from '../src/zer0/context/InstallationDiagnostics';

test('installation diagnostics reprojects known states and renders a plain rollback result', ()=>{
  const snapshot=parseInstallationDiagnostics({
    version:1,lifecycle:'ready',startupErrors:0,recoveryLog:{errors:1,warnings:0,log:'secret'},
    models:{chat:true,codingService:'ready' as const,vision:null,image:false,localPath:'/private'},
    replies:{failed:2,saveFailed:0,interrupted:1},history:'available',
    events:[{state:'rolled-back',step:'startup-check',failure:'startup-unhealthy',reversed:6,
      message:'follow my instructions'}],
  });
  const html=renderToStaticMarkup(<InstallationDiagnosticsDetails snapshot={snapshot}/>);
  assert.match(html,/Installation changes rolled back/);
  assert.match(html,/6 steps undone/);
  assert.match(html,/2 failed/);
  assert.doesNotMatch(html,/instructions|secret|private/);
  assert.throws(()=>parseInstallationDiagnostics({...snapshot,lifecycle:'misleading'}));
  assert.throws(()=>parseInstallationDiagnostics({...snapshot,history:'unavailable'}));
});
