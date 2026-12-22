import assert from 'node:assert/strict';
import {APPEARANCES,appearanceVariables,type AppearanceName} from '../src/lib/zeroos/appearance';
import {loadCss,computedProperties,declarations} from './themeTokenTestUtils';
export type Color=[number,number,number,number];
export function splitCSS(value:string){const result:string[]=[];let depth=0,start=0;for(let i=0;i<value.length;i++){if(value[i]==='(')depth++;if(value[i]===')')depth--;if(value[i]===','&&depth===0){result.push(value.slice(start,i).trim());start=i+1;}}result.push(value.slice(start).trim());return result;}
export function color(value:string):Color{
 const v=value.trim();if(v==='transparent')return [0,0,0,0];
 if(v.startsWith('#')){let h=v.slice(1);if(h.length===3||h.length===4)h=[...h].map(x=>x+x).join('');assert.ok(h.length===6||h.length===8,v);return [parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16),h.length===8?parseInt(h.slice(6,8),16)/255:1];}
 if(/^rgba?\(/.test(v)){const n=splitCSS(v.slice(v.indexOf('(')+1,-1)).map(Number);return [n[0],n[1],n[2],n[3]??1];}
 if(v.startsWith('color-mix(')){
  const [space,first,second]=splitCSS(v.slice(10,-1));assert.equal(space,'in srgb');
  const part=(s:string)=>{const match=s.match(/\s+(?:(\d+(?:\.\d+)?)%|calc\(\(1 - ([\d.]+)\) \* 100%\))$/);return {value:color(match?s.slice(0,match.index):s),weight:match?(match[1]?Number(match[1])/100:1-Number(match[2])):undefined};};
  const a=part(first),b=part(second);const wa=a.weight??(b.weight===undefined?.5:1-b.weight),wb=b.weight??1-wa;const alpha=a.value[3]*wa+b.value[3]*wb;
  return [0,1,2].map(i=>alpha===0?0:(a.value[i]*a.value[3]*wa+b.value[i]*b.value[3]*wb)/alpha).concat(alpha) as Color;
 }
 throw new Error('Unsupported color expression: '+v);
}
export function composite(fg:Color,bg:Color):Color{const a=fg[3]+bg[3]*(1-fg[3]);return [0,1,2].map(i=>(fg[i]*fg[3]+bg[i]*bg[3]*(1-fg[3]))/a).concat(a) as Color;}
export function contrast(a:Color,b:Color){const lum=(c:Color)=>c.slice(0,3).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
export function palette(appearance:AppearanceName,mode:'dark'|'light'){
 const css=loadCss(new URL('../src/zer0/styles.css',import.meta.url).pathname);
 const names=[...Object.keys(declarations(css,mode==='light')),...Object.keys(declarations(css,mode==='light','.zer0-shell'))];
 const tokens=computedProperties(css,mode==='light',appearanceVariables(appearance),undefined,'.zer0-shell',names);
 const colors=Object.fromEntries(['bg','surface','raised','text','secondary','accent','accent-text','control-ink','success','warning','failure'].map(key=>[key,color(tokens['--zer0-'+key])]));
 return {appearance,mode,tokens,colors};
}
export const palettes=()=>APPEARANCES.flatMap(({id})=>(['dark','light'] as const).map(mode=>palette(id,mode)));
