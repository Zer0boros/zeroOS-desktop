import assert from 'node:assert/strict';import test from 'node:test';
import {harness,elements} from './phase2dUiHarness';
import {ProtectedPresentation} from '../src/components/ui/protected-presentation';
import {DialogContent} from '../src/components/ui/dialog';import {SheetContent} from '../src/components/ui/sheet';import {DropdownMenuContent} from '../src/components/ui/dropdown-menu';
for(const [name,Component] of Object.entries({DialogContent,SheetContent,DropdownMenuContent}))test(name+' carries protected checking custody into its portal content',()=>{
 const context=ProtectedPresentation as unknown as {_currentValue:boolean};const before=context._currentValue;const view=harness(()=>Component({children:'synthetic'}));
 try{context._currentValue=true;assert.ok(elements(view.render()).some(e=>(e.props as any).inert===true),'portalled content is inert while its protected page checks');context._currentValue=false;assert.ok(elements(view.render()).every(e=>(e.props as any).inert!==true),'recovery/public context remains usable');}finally{context._currentValue=before;view.restore();}
});
