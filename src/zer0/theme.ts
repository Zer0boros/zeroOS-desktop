import {APPEARANCES,applyAppearance,normalizeAppearance,type AppearanceName} from '../lib/zeroos/appearance';

export type ThemeMode='dark'|'light';
export type ThemePreference={version:1;mode:ThemeMode;appearance:AppearanceName};
export const THEME_STORAGE_KEY='zer0-theme-v1';
export const DEFAULT_THEME:ThemePreference={version:1,mode:'dark',appearance:'steel'};
type ThemeRoot={dataset:Record<string,string|undefined>;style:Pick<CSSStyleDeclaration,'setProperty'>};
type Storage=Pick<globalThis.Storage,'getItem'|'setItem'>;
type Options={root?:ThemeRoot;storage?:Storage;nativePreference?:unknown;saveNative?:(preference:ThemePreference)=>Promise<unknown>};
type Snapshot={preference:ThemePreference;saveState:'ready'|'saving'|'session'};

export function validateThemePreference(value:unknown):ThemePreference|null {
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const record=value as Record<string,unknown>;
 if(Object.keys(record).length!==3||record.version!==1||(record.mode!=='dark'&&record.mode!=='light')||!APPEARANCES.some(item=>item.id===record.appearance))return null;
 return {version:1,mode:record.mode,appearance:normalizeAppearance(record.appearance)};
}

/** A presentation preference only; never reads the zeroOS store or issues backend commands. */
export class ThemeController {
 private snapshot:Snapshot;
 private listeners=new Set<()=>void>();
 private generation=0;
 private pendingSave:Promise<void>=Promise.resolve();
 constructor(private options:Options={}) {
  let preference=validateThemePreference(options.nativePreference);
  if(!preference&&options.storage)try{preference=validateThemePreference(JSON.parse(options.storage.getItem(THEME_STORAGE_KEY)??'null'));}catch{/* Missing/unavailable storage uses the collection default. */}
  this.snapshot={preference:preference??{...DEFAULT_THEME},saveState:options.storage||options.saveNative?'ready':'session'};
  this.apply();
 }
 getSnapshot=()=>this.snapshot;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};};
 private notify(){for(const listener of this.listeners)listener();}
 private apply(){const root=this.options.root;if(!root)return;applyAppearance(root,this.snapshot.preference.appearance);root.dataset.theme=this.snapshot.preference.mode;root.dataset.zer0Appearance=this.snapshot.preference.appearance;}
 select(value:unknown) {
  const preference=validateThemePreference(value);if(!preference)return;
  const previous=this.snapshot.preference;
  if(previous.mode===preference.mode&&previous.appearance===preference.appearance)return;
  const generation=++this.generation;
  this.snapshot={preference,saveState:this.options.saveNative?'saving':'session'};
  this.apply();
  if(!this.options.saveNative){
   try{if(this.options.storage){this.options.storage.setItem(THEME_STORAGE_KEY,JSON.stringify(preference));this.snapshot={preference,saveState:'ready'};}}catch{/* Selection remains usable for this session. */}
  }
  this.notify();
  const saveNative=this.options.saveNative;if(!saveNative)return;
  // Serialize native writes and skip superseded selections; a late reply cannot undo a choice.
  this.pendingSave=this.pendingSave.then(async()=>{
   if(generation!==this.generation)return;
   const saved=validateThemePreference(await saveNative(preference));
   if(!saved||saved.mode!==preference.mode||saved.appearance!==preference.appearance)throw new Error('Theme preference not saved');
   if(generation===this.generation){this.snapshot={preference,saveState:'ready'};this.notify();}
  }).catch(()=>{if(generation===this.generation){this.snapshot={preference,saveState:'session'};this.notify();}});
 }
}

export let themeController=new ThemeController();
export function initializeZER0Theme() {
 let storage:Storage|undefined;try{storage=window.localStorage;}catch{/* Sandboxed/disabled storage remains a usable in-memory preference. */}
 const native=window as Window & {__ZER0_THEME_PREFERENCE__?:unknown;webkit?:{messageHandlers?:{zer0Theme?:{postMessage:(value:ThemePreference)=>Promise<unknown>}}}};
 const handler=native.webkit?.messageHandlers?.zer0Theme;
 themeController=new ThemeController({root:document.documentElement,storage,nativePreference:native.__ZER0_THEME_PREFERENCE__,saveNative:handler?value=>handler.postMessage(value):undefined});
}
