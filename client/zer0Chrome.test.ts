import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFile} from 'node:fs/promises';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
// The visible header must provide both layout controls and exactly one honest titlebar model disclosure.
test('compact chrome provides Project/status/Settings and navigation control and no ordinary-Chat Coding rail',()=>{
 const html=renderToStaticMarkup(React.createElement(ZER0Shell));
 const header=html.match(/<header class="zer0-chrome"[\s\S]*?<\/header>/)![0];
 for(const name of ['Backend and model status','Settings','Toggle navigation'])assert.ok(header.includes(`aria-label="${name}"`),name);
 assert.doesNotMatch(header,/Toggle context rail/);
 assert.equal((header.match(/Titlebar model status/g)??[]).length,0);
 assert.doesNotMatch(header,/Task view|Local AI Ready|Share|Git branch|Start local services/);
 assert.match(header,/Waiting for zeroOS/);assert.match(html,/Composer model status/);
 assert.match(header,/class="zer0-chrome-context"/);assert.match(header,/class="zer0-chrome-actions"/);
});

test('native header reserves the exact center width without placing controls in its drag column',async()=>{
 const css=await readFile(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 const native=await readFile(new URL('../native/zer0/ChromePresentation.swift',import.meta.url),'utf8');
 assert.match(css,/data-zer0-native-chrome\] \.zer0-chrome\s*\{\s*display: grid; grid-template-columns: 34% 32% 34%/);
 assert.match(css,/data-zer0-native-chrome\] \.zer0-chrome-context \{ grid-column: 1/);
 assert.match(css,/data-zer0-native-chrome\] \.zer0-chrome-actions \{ grid-column: 3/);
 assert.match(css,/data-zer0-native-chrome="right"\] \.zer0-chrome-context \{ grid-column: 3/);
 assert.match(css,/data-zer0-native-chrome="right"\] \.zer0-chrome-actions \{ grid-column: 1/);
 assert.match(native,/headerDrag\.widthAnchor\.constraint\(equalTo: root\.widthAnchor, multiplier: 0\.32\)/);
});
