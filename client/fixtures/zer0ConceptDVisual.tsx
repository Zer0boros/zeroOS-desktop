/** Synthetic presentation only; no product client, native bridge or model. */
import React,{useState,useLayoutEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {ZER0Orb} from '../../src/zer0/identity/ZER0Orb';
import {APPEARANCES,appearanceVariables} from '../../src/lib/zeroos/appearance';
import '../../src/zer0/styles.css';

window.fetch=async()=>{throw new Error('Synthetic visual preview forbids network requests.');};
delete (window as Window&{webkit?:unknown}).webkit;
function Preview(){
 const [appearance,setAppearance]=useState('grok'),[mode,setMode]=useState('dark'),[reduce,setReduce]=useState(false);
 useLayoutEffect(()=>{for(const [key,value] of Object.entries(appearanceVariables(appearance)))document.documentElement.style.setProperty(key,value);document.documentElement.dataset.theme=mode;},[appearance,mode]);
 return <main className="zer0-shell zer0-concept-gallery" style={{display:'block',height:'auto',minHeight:'100vh',padding:40,boxSizing:'border-box'} as React.CSSProperties}>
  <style>{'.zer0-concept-gallery .zer0-orb {width:96px;height:96px;}'}</style>
  {reduce&&<style>{'.zer0-shell *, .zer0-shell *::before, .zer0-shell *::after {animation: none !important;transition: none !important;}'}</style>}
  <h1>ZER0 · Concept D preview</h1><p>Synthetic states. No backend, model or personal data. The installed apps are unchanged.</p>
  <label>Theme <select value={appearance} onChange={e=>setAppearance(e.target.value)}>{APPEARANCES.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>{' '}
  <label>Appearance <select value={mode} onChange={e=>setMode(e.target.value)}><option value="dark">Dark</option><option value="light">Light</option></select></label>{' '}
  <label><input type="checkbox" checked={reduce} onChange={e=>setReduce(e.target.checked)}/> Reduced motion preview</label>
  <div style={{display:'flex',gap:50,alignItems:'center',flexWrap:'wrap',padding:'40px 0'}}>
   {[['Disconnected',false,false],['Connected idle',true,false],['Chat activity',true,true],['Coding activity',true,true],['Stale work',false,true]].map(([label,moving,working])=><section key={String(label)} style={{textAlign:'center'}}><div style={{width:110,height:110,display:'grid',placeItems:'center'}}><ZER0Orb moving={Boolean(moving)} working={Boolean(working)}/></div><p>{label}</p></section>)}
  </div>
  <h2>Static ZER0 Dock icon</h2><div style={{display:'flex',alignItems:'end',gap:24}}>{[256,128,64,32,16].map(size=><img key={size} src="./ZER0-icon.svg" width={size} height={size} alt={`ZER0 Dock icon ${size}px`}/>)}</div>
  <h2>Actual conversation UI</h2><p>Use the existing mode selector in each view. Settings and contextual permissions remain available; the permanent Working area access panel is absent.</p>
  <p><a href="./conversation.html?state=chat&appearance=grok">Saved Chat / both modes</a>{' · '}<a href="./conversation.html?state=consent&appearance=grok">Contextual consent</a>{' · '}<a href="./conversation.html?state=review&appearance=ember">Coding draft review</a></p>
  <p>The native Dock preview uses the same pulse for Chat and Coding: the existing native signal does not distinguish them. Review has no invented animation or badge.</p>
 </main>;
}
createRoot(document.getElementById('zer0-root')!).render(<Preview/>);
