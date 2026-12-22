import {useSyncExternalStore,type CSSProperties} from 'react';
import {APPEARANCES,appearanceVariables} from '../../lib/zeroos/appearance';
import {themeController} from '../theme';
import {revealFromElement} from '../identity/motion';

export function ThemeSettings(){
 const {preference,saveState}=useSyncExternalStore(themeController.subscribe,themeController.getSnapshot,themeController.getSnapshot);
 return <div className="zer0-theme-settings">
  <fieldset className="zer0-mode-fieldset"><legend>Color mode</legend><div className="zer0-mode-choices">{(['dark','light'] as const).map(mode=><label className="zer0-mode-choice" data-selected={preference.mode===mode} key={mode}><input type="radio" name="zer0-mode" value={mode} checked={preference.mode===mode} onChange={event=>{const next={...preference,mode};revealFromElement(event.currentTarget.closest('label'),()=>themeController.select(next));}}/><span>{mode==='dark'?'Dark':'Light'}</span></label>)}</div></fieldset>
  <fieldset className="zer0-appearance-fieldset"><legend>Appearance</legend><div className="zer0-appearance-choices">{APPEARANCES.map(({id,name})=>{
   const tokens=appearanceVariables(id);
   const prefix=preference.mode==='light'?'--appearance-light-':'--appearance-';
   const swatch={'--zer0-swatch-accent':tokens[`${prefix}accent`],'--zer0-swatch-a':tokens[`${prefix}skin-a`],'--zer0-swatch-b':tokens[`${prefix}skin-b`],'--zer0-swatch-c':tokens[`${prefix}skin-c`]} as CSSProperties;
   return <label className="zer0-appearance-choice" data-selected={preference.appearance===id} key={id} style={swatch}><input type="radio" name="zer0-appearance" value={id} checked={preference.appearance===id} onChange={event=>{const next={...preference,appearance:id};revealFromElement(event.currentTarget.closest('label'),()=>themeController.select(next));}}/><span className="zer0-appearance-swatch" aria-hidden="true"><span/></span><span className="zer0-appearance-name">{name}</span></label>;
  })}</div></fieldset>
  <p className="zer0-source-caption">Uses the zeroOS collection with an independent ZER0 choice.</p>
  {saveState==='session'&&<p role="status" className="zer0-source-caption">Theme choice is available for this session; persistent storage is unavailable.</p>}
 </div>;
}
