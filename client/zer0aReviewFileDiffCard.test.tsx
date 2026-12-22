import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {FileDiffCard,FileChangeView,DIFF_NEW_FILE_PREVIEW_LINES} from '../src/zer0/review/FileDiffCard';
import {computeLineDiff,DIFF_MAX_CHARS} from '../src/zer0/review/lineDiff';

/** zer0a-review A4 FileDiffCard: presentation over the engine's review text only. */
const lines=(n:number,f=(i:number)=>`line ${i+1}`)=>Array.from({length:n},(_,i)=>f(i)).join('\n')+'\n';

test('FileDiffCard: badge letter is decorative, word always present, lines carry spoken added/removed', () => {
 const old=lines(10),next=old.replace('line 5\n','five\n');
 // B13: syntax colour adds spans around keywords and numbers; strip them to read the line text.
 const html=renderToStaticMarkup(<FileDiffCard path="app/app.js" diff={computeLineDiff(old,next)}/>).replace(/<span class="zer0-syn-[a-z]+">([^<]*)<\/span>/g,'$1');
 assert.match(html,/aria-label="Changes in app\/app.js"/);
 assert.match(html,/<span class="zer0-diff-badge" aria-hidden="true">M<\/span><span class="zer0-diff-word">Modified<\/span>/);
 assert.match(html,/role="img" aria-label="1 line added, 1 line removed"/);
 assert.match(html,/data-kind="removed">.*?<span class="zer0-sr-only">removed: <\/span><span class="zer0-diff-text">line 5<\/span>/);
 assert.match(html,/data-kind="added">.*?<span class="zer0-sr-only">added: <\/span><span class="zer0-diff-text">five<\/span>/);
 assert.match(html,/<span class="zer0-sr-only">unchanged: <\/span><span class="zer0-diff-text">line 4<\/span>/);
 assert.match(html,/1 unchanged line</); assert.match(html,/2 unchanged lines</);
 for(const sign of ['+','−'])assert.ok(html.includes(`class="zer0-diff-sign" aria-hidden="true">${sign}<`));
});

test('FileDiffCard: added file previews 20 lines, deleted file stays collapsed, notices for binary, large and rewritten', () => {
 const added=renderToStaticMarkup(<FileDiffCard path="a.txt" diff={computeLineDiff(null,lines(30))}/>);
 assert.match(added,/>Added</); assert.match(added,new RegExp(`Show ${30-DIFF_NEW_FILE_PREVIEW_LINES} more lines`));
 assert.ok(added.indexOf('line 20<')<added.indexOf('<details'));assert.ok(added.indexOf('line 21<')>added.indexOf('<details'));
 const deleted=renderToStaticMarkup(<FileDiffCard path="old.js" diff={computeLineDiff('x\ny\n',null)}/>);
 assert.match(deleted,/data-status="D"/); assert.match(deleted,/>Deleted</); assert.match(deleted,/<details class="zer0-diff-collapsed"><summary>Show deleted lines<\/summary>/); assert.doesNotMatch(deleted,/<details open/);
 const bin=renderToStaticMarkup(<FileDiffCard path="i.png" diff={computeLineDiff('a','\u0000')}/>);
 assert.match(bin,/Binary file · not shown/); assert.doesNotMatch(bin,/zer0-diff-line/);
 const big=renderToStaticMarkup(<FileDiffCard path="big.txt" diff={computeLineDiff('a\n','x'.repeat(DIFF_MAX_CHARS+1))}/>);
 assert.match(big,/Too large to show/); assert.match(big,/Whole file · 1 line before, 1 line after/); assert.doesNotMatch(big,/zer0-diff-line/);
 const rw=renderToStaticMarkup(<FileDiffCard path="r.txt" diff={computeLineDiff(lines(20),lines(20,i=>`x${i}`))}/>);
 assert.match(rw,/<details class="zer0-diff-collapsed"><summary><strong>Rewritten<\/strong>/);
 const mode=renderToStaticMarkup(<FileDiffCard path="run.sh" diff={computeLineDiff('a\n','a\n')} oldMode="100644" newMode="100755"/>);
 assert.match(mode,/File mode 100644 → 100755/); assert.match(mode,/Contents unchanged/);
 const eol=renderToStaticMarkup(<FileDiffCard path="w.txt" diff={computeLineDiff('a\r\n','a\n')}/>);
 assert.match(eol,/Line endings CRLF → LF/);
});

test('review CSS uses only the existing system red and green tokens and adds no motion', () => {
 const css=readFileSync(new URL('../src/zer0/review/review.css',import.meta.url),'utf8');
 assert.doesNotMatch(css,/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i,'no new palette');
 assert.doesNotMatch(css.replace(/@media \(prefers-reduced-motion: reduce\)[\s\S]*$/,''),/animation|transition/);
 assert.match(css,/var\(--zer0-success\)/); assert.match(css,/var\(--zer0-failure\)/);
});


test('never blank: empty added or deleted files and missing content say so', () => {
 assert.match(renderToStaticMarkup(<FileDiffCard path="e.txt" diff={computeLineDiff(null,'')}/>),/Empty file/);
 assert.match(renderToStaticMarkup(<FileDiffCard path="e.txt" diff={computeLineDiff('',null)}/>),/Empty file/);
 assert.match(renderToStaticMarkup(<FileChangeView path="x.js" file={null}/>),/<strong>Can’t show this file<\/strong> · ZER0 couldn’t read the changes to this file\. It won’t try again by itself\./);
 assert.match(renderToStaticMarkup(<FileChangeView path="x.js" file={undefined} loading/>),/role="status">Loading the changes for this file</);
 assert.match(renderToStaticMarkup(<FileChangeView path="x.js" file={{diff:computeLineDiff(null,'hi\n')}}/>),/data-kind="added"/);
 // Every A4 outcome renders visible body text.
 for(const d of [computeLineDiff('a\n','a\n'),computeLineDiff('a','\u0000'),computeLineDiff(null,'x'.repeat(300000)),computeLineDiff('a\n','b\n'),computeLineDiff('a\n',null),computeLineDiff(null,'a\n')])
  assert.ok(renderToStaticMarkup(<FileDiffCard path="p" diff={d}/>).replace(/<header[\s\S]*?<\/header>/,'').replace(/<[^>]+>/g,'').trim().length>0);
});
