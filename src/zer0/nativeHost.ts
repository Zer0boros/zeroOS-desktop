/** A fixed presentation event can request reads; it carries no command or native capability. */
export async function revalidateForNativeHost(navigation: {connect: () => Promise<void>}) {
  await navigation.connect();
}

import {APPEARANCES} from '../lib/zeroos/appearance';
import {canProvision,canStartNewChat,type NavigationController} from './state/presentation';
import type {TaskController} from './state/taskController';
import type {ThemeController} from './theme';

export const MENU_COMMANDS=['openSplit','openWindow','settings','newChat','openProject','stopTask','continueTask','toggleSidebar','toggleContext','history','shortcuts','diagnostics','appearance','mode'] as const;
export type MenuName=typeof MENU_COMMANDS[number];
export type MenuCommand={command:Exclude<MenuName,'appearance'|'mode'>}|{command:'appearance'|'mode';value:string};
export type SettingsSection='general'|'shortcuts'|'connection'|'access';
export interface MenuContext {
 views?:{canSplit:()=>boolean;canWindow:()=>boolean;split:()=>void;window:()=>void};
 conversation?:{canNew:()=>boolean;newChat:()=>void;canStop:()=>boolean;stop:()=>Promise<void>;canContinue:()=>boolean;continue:()=>void};
 navigation:NavigationController;task:TaskController;theme:ThemeController;blocked:boolean;settingsOpen:boolean;
 openSettings:(section?:SettingsSection)=>void;closeOverlay:()=>void;toggleSidebar:()=>void;toggleContext:()=>void;
}
/** Only UI intents with closed values enter the menu path; no script, URL, tool or backend operation. */
export function parseMenuCommand(value:unknown):MenuCommand|null {
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const record=value as Record<string,unknown>,command=record.command;
 if(typeof command!=='string'||!MENU_COMMANDS.includes(command as MenuName))return null;
 if(command==='appearance'||command==='mode') {
  if(Object.keys(record).length!==2||typeof record.value!=='string')return null;
  if(command==='appearance'?!APPEARANCES.some(item=>item.id===record.value):!['dark','light'].includes(record.value))return null;
  return {command,value:record.value};
 }
 return Object.keys(record).length===1?{command:command as Exclude<MenuName,'appearance'|'mode'>}:null;
}
export function enabledMenuCommands(context:MenuContext):MenuName[] {
 if(context.blocked)return [];
 const nav=context.navigation.getSnapshot(),task=context.task.getSnapshot();
 const enabled:MenuName[]=['settings','shortcuts','diagnostics','toggleSidebar','toggleContext','appearance','mode'];
 if(context.settingsOpen)return enabled;
 enabled.push('history');
 if(context.views?.canSplit())enabled.push('openSplit');if(context.views?.canWindow())enabled.push('openWindow');
 if(!nav.review&&!nav.actionBusy&&(context.conversation?context.conversation.canNew():task.phase!=='pending'&&canStartNewChat(nav)))enabled.push('newChat');
 if(!nav.review&&canProvision(nav)&&task.phase!=='pending')enabled.push('openProject');
 if(context.conversation?context.conversation.canStop():context.task.stopTarget()&&task.stop.phase!=='pending')enabled.push('stopTask');
 const value=nav.detail.value;
 if(context.conversation?context.conversation.canContinue():value&&value.executionId===nav.selection.executionId&&value.outcome!=='completed'&&(value.phase==='terminal'||value.historyInert)&&context.task.continueReason()===null)enabled.push('continueTask');
 return enabled;
}
/** Re-read eligibility at the Owner click; published native state is only an availability hint. */
export async function executeMenuCommand(value:unknown,context:MenuContext):Promise<void> {
 const intent=parseMenuCommand(value);if(!intent||!enabledMenuCommands(context).includes(intent.command))return;
 const {navigation,task}=context;
 switch(intent.command) {
  case 'openSplit':context.views?.split();return;
  case 'openWindow':context.views?.window();return;
  case 'settings':context.openSettings();return;
  case 'shortcuts':context.openSettings('shortcuts');return;
  case 'diagnostics':context.openSettings('connection');return;
  case 'toggleSidebar':context.toggleSidebar();return;
  case 'toggleContext':context.toggleContext();return;
  case 'history':context.closeOverlay();navigation.setScreen('history');return;
  case 'newChat':context.closeOverlay();if(context.conversation)context.conversation.newChat();else await navigation.newChat();return;
  case 'openProject':context.closeOverlay();await navigation.openWorkspace();return;
  case 'stopTask':if(context.conversation)await context.conversation.stop();else await task.stop(task.stopTarget());return;
  case 'continueTask':if(context.conversation)context.conversation.continue();else await task.continue(navigation.getSnapshot().selection.executionId);return;
  case 'appearance':context.theme.select({...context.theme.getSnapshot().preference,appearance:intent.value});return;
  case 'mode':context.theme.select({...context.theme.getSnapshot().preference,mode:intent.value});return;
 }
}
export function nativeOwnsShortcut(event:Pick<KeyboardEvent,'metaKey'|'altKey'|'shiftKey'|'key'>,nativeMenus:boolean):boolean {
 return nativeMenus&&event.metaKey&&!event.altKey&&!event.shiftKey&&['n','o',','].includes(event.key.toLowerCase());
}
