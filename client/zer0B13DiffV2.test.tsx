/**
 * B13 (L16) diff v2 (Screens): word highlights on paired lines, syntax colour as
 * text-node spans, split layout, J/K and N/P keys, and inline comments collected
 * into one "Ask for these changes" message that only fills the chat box.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {computeLineDiff,type DiffLine} from '../src/zer0/review/lineDiff';
import {FileDiffCard,LineText,type DiffCommentsControl} from '../src/zer0/review/FileDiffCard';
import {REVIEW_COPY} from '../src/zer0/review/reviewCopy';
import {wordChanges,pairRuns,hunkWordChanges,splitRows,changeStarts,WORD_DIFF_MAX_LINE_CHARS,WORD_DIFF_MAX_PAIR_RUN,WORD_DIFF_MIN_SHARED} from '../src/zer0/review/wordDiff';
import {diffNavKey,pickTarget,relationsTo,putComment,removeComment,commentKey,askForChangesMessage,ASK_QUOTE_MAX_CHARS,DIFF_SPLIT_MIN_WIDTH,type DiffComment,type DiffCommentTarget} from '../src/zer0/review/diffReview';
import {AskForChangesBar,ReviewFileCard,moveDiffFocus} from '../src/zer0/gates/ReviewPanel';
import {SYNTAX_MAX_FILE_LINES} from '../src/zer0/review/syntaxTokens';
import {FileDiffCard as AdapterCard} from '../src/zer0/gates/reviewAdapter';

const C=REVIEW_COPY.comments;
const lines=(n:number,f=(i:number)=>`line ${i+1}`)=>Array.from({length:n},(_,i)=>f(i)).join('\n')+'\n';
const L=(kind:DiffLine['kind'],text:string,n=1):DiffLine=>({kind,text,oldNumber:kind==='added'?null:n,newNumber:kind==='removed'?null:n,noNewline:false});
const slice=(s:string,r:readonly {start:number;end:number}[])=>r.map(x=>s.slice(x.start,x.end));
const ROOT=new URL('../',import.meta.url);
const read=(p:string)=>readFileSync(new URL(p,ROOT),'utf8');

test('word changes: only the changed runs, one range per run, never one per token',()=>{
 const w=wordChanges('const total = price * 2;','const total = price * 3 + tax;')!;
 assert.deepEqual(slice('const total = price * 2;',w.old),['2']);
 assert.deepEqual(slice('const total = price * 3 + tax;',w.new),['3 + tax'],'adjacent changed tokens merge into one run');
 assert.ok(w.shared>=WORD_DIFF_MIN_SHARED);
 const same=wordChanges('a b c','a b c')!;assert.deepEqual([same.old,same.new],[[],[]]);
});

test('word changes skip lines over 500 characters and pairs with under 40% shared tokens',()=>{
 assert.equal(wordChanges('line 5','five'),null,'nothing shared');
 assert.equal(wordChanges('a b c d e f','a b x y z w'),null,'2 of 6 shared (33%) is under 40%');
 assert.ok(wordChanges('a b c d e','a b x y z'),'2 of 5 shared (40%) is enough');
 const long='x '.repeat(WORD_DIFF_MAX_LINE_CHARS/2)+'y';
 assert.equal(long.length,WORD_DIFF_MAX_LINE_CHARS+1);
 assert.equal(wordChanges(long,long+'z'),null);
 assert.ok(wordChanges(long.slice(0,WORD_DIFF_MAX_LINE_CHARS),long.slice(0,WORD_DIFF_MAX_LINE_CHARS-1)+'z'),'exactly at the cap is compared');
});

test('pairing: equal runs pair in order; unequal runs up to 8 pair by similarity; longer unequal runs do not pair',()=>{
 assert.deepEqual(pairRuns(['a 1','b 2'],['a 9','b 8']),[[0,0],[1,1]]);
 assert.deepEqual(pairRuns(['let total = 1;'],['// new comment line','let total = 2;']),[[0,1]],'pairs with the similar line, not the first');
 assert.deepEqual(pairRuns(['x y z'],['totally different','words here']),[],'unequal runs: no similar line, no pair');
 assert.deepEqual(pairRuns(['x y z'],['totally different words']),[[0,0]],'equal runs always pair; the 40% rule then skips the highlight');
 assert.equal(wordChanges('x y z','totally different words'),null);
 const many=Array.from({length:WORD_DIFF_MAX_PAIR_RUN+1},(_,i)=>`value ${i}`);
 assert.deepEqual(pairRuns(['value 1'],many),[],'a run over 8 does not pair by similarity');
 assert.deepEqual(pairRuns(['value 1'],many.slice(0,WORD_DIFF_MAX_PAIR_RUN)).length,1);
 assert.deepEqual(pairRuns([],['a']),[]);
});

test('hunk word changes and split rows follow change blocks; context lines never get highlights',()=>{
 const h=[L('context','keep'),L('removed','let a = 1;'),L('removed','let b = 2;'),L('added','let a = 10;'),L('added','let b = 2 + c;'),L('added','extra'),L('context','end')];
 const w=hunkWordChanges(h);
 assert.deepEqual([...w.keys()].sort(),[1,3,4],'line 2 lost nothing (only additions on its pair), so it gets no mark');
 assert.deepEqual(slice(h[4].text,w.get(4)!),[' + c']);
 assert.deepEqual(changeStarts(h),[1]);
 const rows=splitRows(h);
 assert.deepEqual(rows.map(r=>[r.left,r.right,r.changeStart]),[[0,0,false],[1,3,true],[2,4,false],[null,5,false],[6,6,false]]);
 assert.deepEqual(hunkWordChanges(h,{pairs:0}).size,0,'the per-file pair budget is honoured');
});

test('LineText renders text nodes only: markup in a file stays text, marks wrap whole runs',()=>{
 const evil='<img src=x onerror="alert(1)"><script>x()</script>';
 const html=renderToStaticMarkup(<LineText text={evil} tokens={[{start:0,end:4,kind:'keyword'}]} marks={[{start:5,end:20}]}/>);
 assert.doesNotMatch(html,/<img|<script/);assert.match(html,/&lt;img/);assert.match(html,/&lt;script&gt;/);
 assert.equal(html.replace(/<[^>]+>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&amp;/g,'&'),evil,'the visible text is the line, byte for byte');
 const marked=renderToStaticMarkup(<LineText text="if (a) return b;" tokens={[{start:0,end:2,kind:'keyword'},{start:7,end:13,kind:'keyword'}]} marks={[{start:4,end:15}]}/>);
 assert.equal((marked.match(/<mark /g)??[]).length,1,'one mark around the whole changed run, even across syntax spans');
 assert.match(marked,/<mark class="zer0-diff-change">a\) <span class="zer0-syn-keyword">return<\/span> b<\/mark>/);
 assert.equal(renderToStaticMarkup(<LineText text="plain"/>),'plain');
 const sources=['src/zer0/review/FileDiffCard.tsx','src/zer0/review/syntaxTokens.ts','src/zer0/review/wordDiff.ts','src/zer0/review/diffReview.ts','src/zer0/gates/ReviewPanel.tsx'];
 for(const f of sources)assert.doesNotMatch(read(f),/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|outerHTML/,f);
});

test('FileDiffCard v2: syntax colour by language, word marks on paired lines, plain text for unknown files',()=>{
 const before='const total = price * 2;\nreturn total;\n',after='const total = price * 3;\nreturn total;\n';
 const js=renderToStaticMarkup(<FileDiffCard path="src/cart.ts" diff={computeLineDiff(before,after)}/>);
 assert.match(js,/<span class="zer0-syn-keyword">const<\/span>/);
 assert.match(js,/data-kind="removed">[\s\S]*?<mark class="zer0-diff-change"><span class="zer0-syn-number">2<\/span><\/mark>/);
 assert.match(js,/data-kind="added">[\s\S]*?<mark class="zer0-diff-change"><span class="zer0-syn-number">3<\/span><\/mark>/);
 const txt=renderToStaticMarkup(<FileDiffCard path="notes.txt" diff={computeLineDiff(before,after)}/>);
 assert.doesNotMatch(txt,/zer0-syn-/,'unknown language: no colour');
 assert.match(txt,/<mark class="zer0-diff-change">2<\/mark>/,'word marks still apply');
 const added=renderToStaticMarkup(<FileDiffCard path="new.ts" diff={computeLineDiff(null,'const a = 1;\n')}/>);
 assert.doesNotMatch(added,/<mark/,'added files have nothing to pair');
 assert.match(js,/data-diff-change="" tabindex="-1" data-kind="removed"/,'each change block starts with a focus target for J/K');
});

test('size cap: syntax colour is skipped for files with more than SYNTAX_MAX_FILE_LINES shown lines',()=>{
 const at=renderToStaticMarkup(<FileDiffCard path="big.ts" diff={computeLineDiff(null,'const a = 1;\n'.repeat(SYNTAX_MAX_FILE_LINES))}/>);
 assert.match(at,/zer0-syn-keyword/,'exactly at the cap is still coloured');
 const over=renderToStaticMarkup(<FileDiffCard path="big.ts" diff={computeLineDiff(null,'const a = 1;\n'.repeat(SYNTAX_MAX_FILE_LINES+1))}/>);
 assert.doesNotMatch(over,/zer0-syn-/,'over the cap: plain text');
 assert.match(over,/const a = 1;/,'the text is still shown');
});

test('split layout: before and after side by side for modified files, unified for added and deleted',()=>{
 const diff=computeLineDiff(lines(10),lines(10).replace('line 5\n','line five\n').replace('line 7\n',''));
 const split=renderToStaticMarkup(<FileDiffCard path="a.txt" diff={diff} layout="split"/>);
 assert.match(split,/data-layout="split"/);assert.match(split,/class="zer0-diff-lines zer0-diff-split"/);
 assert.match(split,/<li class="zer0-diff-split-row" data-diff-change="" tabindex="-1">[\s\S]*?data-kind="removed">[\s\S]*?Before, removed: [\s\S]*?line <mark class="zer0-diff-change">5<\/mark>[\s\S]*?data-kind="added">[\s\S]*?After, added: [\s\S]*?line <mark class="zer0-diff-change">five<\/mark>/);
 assert.match(split,/data-kind="empty"/,'an unpaired line faces an empty cell');
 const unified=renderToStaticMarkup(<FileDiffCard path="a.txt" diff={diff}/>);
 assert.match(unified,/data-layout="unified"/,'auto starts unified until the card measures at least 900 px');
 assert.doesNotMatch(unified,/zer0-diff-split/);
 assert.match(renderToStaticMarkup(<FileDiffCard path="n.txt" diff={computeLineDiff(null,'a\n')} layout="split"/>),/data-layout="unified"/);
 assert.equal(DIFF_SPLIT_MIN_WIDTH,900);
 const css=read('src/zer0/review/review.css');
 assert.match(css,/\.zer0-diff-split-row \{ display:grid;/);
});

test('J/K and N/P: plain letters only, never while typing, never with Command, Control or Option',()=>{
 assert.deepEqual(diffNavKey({key:'j'}),{unit:'change',delta:1});
 assert.deepEqual(diffNavKey({key:'K'}),{unit:'change',delta:-1});
 assert.deepEqual(diffNavKey({key:'n'}),{unit:'file',delta:1});
 assert.deepEqual(diffNavKey({key:'p'}),{unit:'file',delta:-1});
 for(const mod of ['metaKey','ctrlKey','altKey'] as const)assert.equal(diffNavKey({key:'j',[mod]:true}),null,mod);
 for(const tagName of ['TEXTAREA','INPUT','SELECT','textarea'])assert.equal(diffNavKey({key:'j',target:{tagName}}),null,tagName);
 assert.equal(diffNavKey({key:'j',target:{tagName:'DIV',isContentEditable:true}}),null);
 assert.equal(diffNavKey({key:'j',target:{tagName:'LI'}})?.unit,'change');
 assert.equal(diffNavKey({key:'x'}),null);
 assert.equal(pickTarget(['before','self','after','after'],1),2);
 assert.equal(pickTarget(['before','before','self','after'],-1),1);
 assert.equal(pickTarget(['before','self'],1),-1,'no wrap past the last');
 assert.equal(pickTarget(['self','after'],-1),-1,'no wrap before the first');
 assert.equal(pickTarget(['after','after'],1),0);
});

/** A tiny ordered fake DOM: enough for moveDiffFocus (querySelectorAll, closest, contains, compareDocumentPosition, focus). */
function fakePanel(kinds:('file'|'change')[],activeIndex:number|null){
 const focused:number[]=[];
 const nodes=kinds.map((kind,i)=>({kind,i,closest:()=>null,contains:(o:unknown)=>o===nodes[i],focus:()=>focused.push(i),scrollIntoView:()=>{},
  compareDocumentPosition:(o:{i:number})=>o.i>i?4:2}));
 const doc={activeElement:activeIndex===null?null:nodes[activeIndex]};
 const root={ownerDocument:doc,contains:(o:unknown)=>nodes.includes(o as never),querySelectorAll:(sel:string)=>nodes.filter(n=>sel==='.zer0-review-file'?n.kind==='file':n.kind==='change')};
 return {root:root as unknown as HTMLElement,focused};
}
test('moveDiffFocus: J moves to the next change after the focus, P to the previous file; keys in fields do nothing',()=>{
 let f=fakePanel(['file','change','change','file','change'],1);
 assert.equal(moveDiffFocus(f.root,{key:'j'}),true);assert.deepEqual(f.focused,[2]);
 f=fakePanel(['file','change','change','file','change'],4);
 assert.equal(moveDiffFocus(f.root,{key:'p'}),true);assert.deepEqual(f.focused,[3]);
 f=fakePanel(['file','change'],null);
 assert.equal(moveDiffFocus(f.root,{key:'n'}),true);assert.deepEqual(f.focused,[0],'no focus yet: the first file');
 f=fakePanel(['file','change'],1);
 assert.equal(moveDiffFocus(f.root,{key:'j'}),false,'nothing after the last change');assert.deepEqual(f.focused,[]);
 assert.equal(moveDiffFocus(f.root,{key:'j',target:{tagName:'TEXTAREA'}}),false);
 const nav=relationsTo([],null);assert.deepEqual(nav,[]);
});

const target=(path:string,line:number,kind:DiffLine['kind']='added',lineText='x = 1'):DiffCommentTarget=>({path,side:kind==='removed'?'old':'new',line,kind,lineText});
test('comments: add, replace, blank removes, ordered by file then line; one message for all of them',()=>{
 const order=['b.ts','a.ts'];
 let list:DiffComment[]=[];
 list=putComment(list,target('a.ts',9),'Use a const.',order);
 list=putComment(list,target('b.ts',3,'removed','old()'),'  Keep this call.  ',order);
 list=putComment(list,target('a.ts',2),'Rename it.',order);
 assert.deepEqual(list.map(c=>`${c.path}:${c.line}`),['b.ts:3','a.ts:2','a.ts:9'],'server file order, then line');
 assert.equal(list[0].text,'Keep this call.');
 list=putComment(list,target('a.ts',2),'Rename it to total.',order);
 assert.equal(list.length,3);assert.equal(list.find(c=>c.line===2)!.text,'Rename it to total.');
 assert.equal(putComment(list,target('a.ts',2),'   ',order).length,2,'blank text removes');
 assert.equal(removeComment(list,commentKey(target('a.ts',9))).length,2);
 assert.notEqual(commentKey(target('a.ts',3,'removed')),commentKey(target('a.ts',3,'added')),'old and new line 3 are different lines');
 const msg=askForChangesMessage(list);
 assert.equal(msg,[C.messageIntro,'','1. b.ts, removed line 3: old()\n   Keep this call.','2. a.ts, line 2: x = 1\n   Rename it to total.','3. a.ts, line 9: x = 1\n   Use a const.'].join('\n'));
 const long=askForChangesMessage([{...target('a.ts',1,'added','y'.repeat(300)),text:'one\ntwo'}]);
 assert.ok(long.includes(`${'y'.repeat(ASK_QUOTE_MAX_CHARS-1)}…`));assert.ok(long.includes('   one\n   two'),'multi-line comments stay indented under their line');
});

const control=(over:Partial<DiffCommentsControl>={}):DiffCommentsControl=>({list:[],editing:null,open:()=>{},save:()=>{},remove:()=>{},cancel:()=>{},...over});
test('comment controls: only with a comments control, only on changed lines, editor and saved comment render under the line',()=>{
 const diff=computeLineDiff('a\nb\nc\n','a\nB\nc\n');
 assert.doesNotMatch(renderToStaticMarkup(<FileDiffCard path="f.txt" diff={diff}/>),/zer0-diff-comment/,'no control: no comment buttons (ending card)');
 const html=renderToStaticMarkup(<FileDiffCard path="f.txt" diff={diff} comments={control()}/>);
 assert.equal((html.match(/class="zer0-diff-comment-add"/g)??[]).length,2,'one per changed line, none on context');
 assert.match(html,/aria-label="Comment on removed line 2">Comment</);assert.match(html,/aria-label="Comment on line 2">Comment</);
 const t=target('f.txt',2,'added','B');
 const editing=renderToStaticMarkup(<FileDiffCard path="f.txt" diff={diff} comments={control({editing:commentKey(t)})}/>);
 assert.match(editing,/<li class="zer0-diff-comment-row"><div class="zer0-diff-comment-editor"><textarea aria-label="Comment on line 2" placeholder="What should change here\?" rows="2"><\/textarea>/);
 const saved=renderToStaticMarkup(<FileDiffCard path="f.txt" diff={diff} comments={control({list:[{...t,text:'<b>bold</b> please'}]})}/>);
 assert.match(saved,/role="note" aria-label="Your comment on line 2"><p>&lt;b&gt;bold&lt;\/b&gt; please<\/p>/);
 assert.match(saved,/aria-label="Remove comment on line 2">Remove</);
 const splitSaved=renderToStaticMarkup(<FileDiffCard path="f.txt" diff={diff} layout="split" comments={control({list:[{...t,text:'here'}]})}/>);
 assert.match(splitSaved,/zer0-diff-split-row[\s\S]*<li class="zer0-diff-comment-row">[\s\S]*here/);
 assert.match(renderToStaticMarkup(<ReviewFileCard path="f.txt" diff={diff} comments={control()} onShown={()=>{}}/>),/zer0-diff-comment-add/,'the Review panel card passes comments through');
});

test('Ask for these changes: one button, fills the chat box only through run(), disabled while a reply is running',()=>{
 const list=[{...target('a.ts',1),text:'Fix it.'}];
 assert.equal(renderToStaticMarkup(<AskForChangesBar comments={[]} ask={{run:()=>{},enabled:true}} onDone={()=>{}}/>),'');
 const html=renderToStaticMarkup(<AskForChangesBar comments={list} ask={{run:()=>{},enabled:true}} onDone={()=>{}}/>);
 assert.match(html,/role="group" aria-label="Your comments"><span class="zer0-diff-ask-count">1 comment<\/span><button type="button">Ask for these changes<\/button>/);
 const wait=renderToStaticMarkup(<AskForChangesBar comments={list} ask={{run:()=>{},enabled:false}} onDone={()=>{}}/>);
 assert.match(wait,/You can ask when the current reply is done\.[\s\S]*<button type="button" disabled="">Ask for these changes/);
 // run() receives the message; nothing in this lane sends it.
 const sent:string[]=[];let done=0;
 const el=AskForChangesBar({comments:list,ask:{run:t=>sent.push(t),enabled:true},onDone:()=>done++}) as React.ReactElement<{children:React.ReactNode[]}>;
 const button=(el.props.children as React.ReactElement<{onClick:()=>void}>[]).flat().find(c=>c&&typeof c==='object'&&'props' in c&&typeof c.props.onClick==='function')!;
 button.props.onClick();
 assert.deepEqual(sent,[askForChangesMessage(list)]);assert.equal(done,1,'comments clear after the hand-off');
 const shell=read('src/zer0/ZER0Shell.tsx');
 assert.match(shell,/askForChanges=\{\{enabled:chatState\.phase==='idle'&&!chatState\.active,run:text=>\{chat\.prefillTurn\(text\);/,'the shell only prefills; it never calls send');
 assert.doesNotMatch(shell.match(/askForChanges=\{\{[\s\S]*?\}\}\}/)![0],/send\(/);
});

test('swap: the Review panel now renders the review lane FileDiffCard (v2), not the vendored v1 copy',()=>{
 assert.equal(AdapterCard,FileDiffCard);
 const adapter=read('src/zer0/gates/reviewAdapter.ts');
 assert.doesNotMatch(adapter.replace(/\/\/.*$/gm,'').replace(/\/\*[\s\S]*?\*\//g,''),/vendor\/review/);
});

test('B13 palette guard: no new colours, no var() fallbacks, no motion, existing tokens only',()=>{
 const css=read('src/zer0/review/review.css'),b13=css.slice(css.indexOf('/* B13 diff v2'));
 assert.ok(b13.length>100);
 assert.doesNotMatch(b13,/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i,'no new palette');
 assert.doesNotMatch(b13,/var\(--[\w-]+\s*,/,'no var() fallbacks');
 assert.doesNotMatch(b13,/transition|animation/,'no motion');
 for(const v of b13.match(/var\(--[\w-]+\)/g)??[])assert.match(read('src/zer0/styles.css'),new RegExp(`${v.slice(4,-1)}\\s*:`),`${v} is an existing token`);
});
test('B13 copy guard: no Mac, device or Owner words in the new strings',()=>{
 const strings=JSON.stringify({split:REVIEW_COPY.split,keysHint:REVIEW_COPY.keysHint,comments:Object.fromEntries(Object.entries(C).map(([k,v])=>[k,typeof v==='function'?(v as (...a:never[])=>string)(...([3,'removed'] as never[])):v]))});
 assert.doesNotMatch(strings,/\bmac\b|device|owner/i);
 assert.match(strings,/Ask for these changes/);
});
test('B13 dependency guard: no package.json or lockfile change against the base',()=>{
 const pkg=execFileSync('git',['diff','--name-only','d47bbcf617bddbca1fca14a85e420bd47197369f','--','package.json','package-lock.json','npm-shrinkwrap.json','pnpm-lock.yaml','yarn.lock'],{cwd:new URL('.',ROOT).pathname,encoding:'utf8'}).trim();
 assert.equal(pkg,'','no package.json or lockfile change');
 assert.ok(readdirSync(new URL('src/zer0/review/',ROOT)).includes('syntaxTokens.ts'));
});
