// Kitty c10 G5: "Reopen zeroOS from zeroOS.app" read as a web address. The restart hint names the app on
// this Mac instead. Neutral copy; no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SupervisorStatusScreen} from '../src/components/zeroos/SupervisorStatusScreen';
const OPEN_APP='Open zeroOS on this Mac, then refresh this page.';
test('G5: the control-service card names the app on this Mac, not a web address',()=>{
 const html=renderToStaticMarkup(<SupervisorStatusScreen view={{checked:true,error:'Connection refused.',runtimeUnavailable:false,reconnecting:false}}/>);
 assert.match(html,/zeroOS control service is not running\./);
 assert.ok(html.includes(`<p class="mt-2 text-sm text-muted">${OPEN_APP}</p>`),html);
 assert.doesNotMatch(html,/zeroOS\.app|Reopen/);
});
test('G5: no restart hint in the web app says "Reopen zeroOS from zeroOS.app"',()=>{
 for(const f of ['components/zeroos/SupervisorStatusScreen.tsx','components/zeroos/AppShell.tsx'])
  assert.doesNotMatch(fs.readFileSync(new URL(`../src/${f}`,import.meta.url),'utf8'),/Reopen zeroOS from zeroOS\.app/,f);
});
