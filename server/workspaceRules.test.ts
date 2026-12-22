// RB3 phone FROZEN v3 (audit AUDIT-RB3-PHONE-PROD-RECHECK-e6ff190 N-R2, N-R6/W4; the lead's call, AppArchitect): the production
// workspace is one directory name under home that the Owner's home does not already use. Pure decisions; no file is read.
import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {validWorkspace,productionWorkspace,RESERVED_WORKSPACES,type RequiredSelection} from './identitySelection.js';
// 206 fix 8 (gate 2026-12-08-206-data-folder-name): exactly ZeroOS is the one accepted reserved name; other spellings stay refused.
const RESERVED=['zeroos','ZEROOS','zeroOS','ZeroOs','Library','library','Applications','Desktop','Documents','Downloads','Movies','Music','Pictures','Public','Sites','SITES','.Trash','.trash'];
test('reserved and dot-prefixed workspace names are refused case-insensitively; exactly ZeroOS and zeroos-qualification are accepted',()=>{
 for(const w of RESERVED)assert.equal(validWorkspace(w),false,w);
 for(const w of ['.zeroos','.x','..','../x','a/b','','zeroos-p2-preview-x','ZeroOS-P2-Preview-x','x'.repeat(65),'name\n',7,null])assert.equal(validWorkspace(w),false,String(w));
 for(const w of ['ZeroOS','zeroos-qualification','zeroos-home','Work_2','a','ZeroOS2','LibraryX'])assert.equal(validWorkspace(w),true,w);
 assert.deepEqual([...RESERVED_WORKSPACES].sort(),['.trash','applications','desktop','documents','downloads','library','movies','music','pictures','public','sites','zeroos']);
});
test('productionWorkspace: reserved names refuse; W4 the root must lie strictly inside the bound workspace',()=>{
 const home='/synthetic-home',base=path.join(home,'zeroos-qualification');
 const ok:RequiredSelection={mode:'production-required',scope:'production',workspace:'zeroos-qualification',home,root:path.join(base,'data'),workspaceParent:base,configurationDirectory:path.join(base,'.zeroos')};
 assert.equal(productionWorkspace(ok),base);
 for(const w of ['zeroos','ZEROOS','Library','Documents','.Trash']){const b=path.join(home,w);assert.throws(()=>productionWorkspace({...ok,workspace:w,root:path.join(b,'data'),workspaceParent:b,configurationDirectory:path.join(b,'.zeroos')}),/missing or invalid/,w);}
 const zero=path.join(home,'ZeroOS');
 assert.equal(productionWorkspace({...ok,workspace:'ZeroOS',root:path.join(zero,'data'),workspaceParent:zero,configurationDirectory:path.join(zero,'.zeroos')}),zero);
 for(const root of [path.join(home,'data'),base,path.join(home,'zeroos-qualification-other/data'),path.join(home,'ZeroOS')])
  assert.throws(()=>productionWorkspace({...ok,root}),/binding differs/,`root outside the workspace refuses: ${root}`);
});
