/** Manual opt-in only: NODE --import tsx --experimental-test-module-mocks --test this file.
 * Requires explicit browser-fixture authorization. No production server, personal profile or real model. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {createServer} from 'node:http';import {build} from 'esbuild';
import {launchChrome} from './cdp.mjs';
mock.module('../../server/supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('../../server/registeredAdmission.fixture.js');
const output=process.env.ZEROOS_BROWSER_EVIDENCE;if(!output||!output.startsWith('/private/tmp/'))throw Error('Explicit disposable evidence directory required');await fs.mkdir(output,{recursive:true});
const root=process.cwd(),assets=path.join(output,'assets');await fs.mkdir(assets,{recursive:true});
const checks:Array<{name:string;detail?:unknown}>=[],screens:string[]=[],network:Array<{method:string;path:string;status:number}>=[];
const check=(name:string,condition:unknown,detail?:unknown)=>{assert.ok(condition,name);checks.push({name,detail});console.log('BROWSER PASS '+name);};
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
function gate(){let release!:()=>void;const hold=new Promise<void>(r=>release=r);return {hold,release};}
await build({entryPoints:['scripts/browser-qualification/desktop.tsx'],absWorkingDir:root,outfile:path.join(assets,'desktop.js'),bundle:true,format:'esm',platform:'browser',jsx:'automatic',alias:{'@':path.join(root,'src')},plugins:[{name:'unexercised-vite-url-assets',setup(b){b.onResolve({filter:/\?url$/},args=>({path:args.path,namespace:'fixture-url'}));b.onLoad({filter:/.*/,namespace:'fixture-url'},()=>({contents:'export default "/unexercised-pdf-worker"',loader:'js'}));}}]});
await build({entryPoints:['scripts/browser-qualification/personal-bridge.ts'],absWorkingDir:root,outfile:path.join(assets,'personal.js'),bundle:true,format:'esm',platform:'browser',plugins:[{name:'fixture-power-observation-only',setup(b){b.onLoad({filter:/personal\/ui\/phoneShell\.ts$/},async args=>({loader:'ts',contents:(await fs.readFile(args.path,'utf8')).replace('export function mountPhone(','function actualMountPhone(')+`\nexport function mountPhone(...args:Parameters<typeof actualMountPhone>){const shell=actualMountPhone(...args);Object.assign(globalThis,{__phoneFixture:shell});return shell;}` }));}}]});
const cssRoot=process.env.ZEROOS_BROWSER_DESKTOP_ASSETS;if(!cssRoot||!cssRoot.startsWith('/private/tmp/'))throw Error('Explicit built desktop assets required');const css=(await fs.readdir(cssRoot)).find(n=>/^zeroOS-.*\.css$/.test(n));assert.ok(css);await fs.copyFile(path.join(cssRoot,css),path.join(assets,'desktop.css'));await fs.copyFile('personal/personal.css',path.join(assets,'personal.css'));
const phoneHTML=(await fs.readFile('personal/index.html','utf8')).replace('</head>',`<script src="/events.js"></script></head>`);
const desktopHTML='<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/desktop.css"></head><body><div id="app"></div><script type="module" src="/desktop.js"></script></body></html>';

// RB3 (a): the Users05 phone people-management run used the second Super flow removed in RB3 r5. It is BLOCKED and
// kept only as a skipped stub until rebased onto a Mac-granted Super (post-RB3); no retired-principal client remains here.
test('Users05 actual Personal management browser with real Identity and PE', {timeout:180000,skip:'BLOCKED (RB3): the second Super flow was removed in RB3 r5; needs rebase onto Mac-granted Super'},()=>{});
