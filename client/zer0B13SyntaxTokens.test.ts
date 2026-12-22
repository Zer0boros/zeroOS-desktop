/**
 * B13 (L16) diff v2: the in-house syntax tokenizer (no dependency). One regex per
 * language family, per line; unknown, long or busy input falls back to plain text;
 * adversarial lines finish in linear time.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {languageFor,tokenizeLine,SYNTAX_MAX_LINE_CHARS,SYNTAX_MAX_TOKENS_PER_LINE,type LanguageId,type SyntaxToken} from '../src/zer0/review/syntaxTokens';

const show=(text:string,tokens:readonly SyntaxToken[])=>tokens.map(t=>`${t.kind}:${text.slice(t.start,t.end)}`);
const of=(text:string,lang:LanguageId|null)=>show(text,tokenizeLine(text,lang));

test('languageFor: by extension only, case-insensitive; unknown, dotfiles and no extension are plain',()=>{
 for(const [p,l] of [['app/app.js','js'],['src/x.TSX','js'],['a.mjs','js'],['data.json','json'],['s.css','css'],['index.html','markup'],['icon.svg','markup'],['run.py','python'],['go.sh','shell'],['App.swift','swift'],['main.go','cfamily'],['lib.rs','cfamily']] as const)assert.equal(languageFor(p),l,p);
 for(const p of ['README','notes.txt','.env','dir.js/file','a.unknownext','Makefile'])assert.equal(languageFor(p),null,p);
});

test('JS/TS: keywords, strings with escapes, comments and numbers; identifiers stay plain',()=>{
 assert.deepEqual(of('const x = "a\\"b" + 42; // done','js'),['keyword:const','string:"a\\"b"','number:42','comment:// done']);
 assert.deepEqual(of("return 'it\\'s' /* c */ ?? null",'js'),["keyword:return","string:'it\\'s'",'comment:/* c */','keyword:null']);
 assert.deepEqual(of('let t = `x ${y}`; 1.5e-3 0xff','js'),['keyword:let','string:`x ${y}`','number:1.5e-3','number:0xff']);
 assert.deepEqual(of('import {a} from "b"','js'),['keyword:import','keyword:from','string:"b"']);
 assert.deepEqual(of('counter.value2 = constant','js'),[],'words that merely contain keywords or digits are plain');
 assert.deepEqual(of('"open','js'),['string:"open'],'an unterminated string runs to the end of the line');
 assert.deepEqual(of('/* open','js'),['comment:/* open']);
 assert.deepEqual(of('x = "//not a comment"','js'),['string:"//not a comment"'],'comment markers inside strings stay string');
});

test('JSON, CSS, markup, Python, shell, Swift and C-family',()=>{
 assert.deepEqual(of('{"a": [1, -2.5, true, null]}','json'),['string:"a"','number:1','number:-2.5','keyword:true','keyword:null']);
 assert.deepEqual(of('@media (min-width: 900px) { a { color: #fff !important; } } /* x */','css'),['keyword:@media','number:900px','number:#fff','keyword:!important','comment:/* x */']);
 assert.deepEqual(of('<a href="x.html" title=\'t\'>Don\'t</a> <!-- c -->','markup'),['keyword:<a','string:"x.html"',"string:'t'",'keyword:>','keyword:</a>','comment:<!-- c -->'],'quotes in text are not strings');
 assert.deepEqual(of('def f(self): return "s" # c','python'),['keyword:def','keyword:self','keyword:return','string:"s"','comment:# c']);
 assert.deepEqual(of("x = b'raw' if None else 3",'python'),["string:b'raw'",'keyword:if','keyword:None','keyword:else','number:3']);
 assert.deepEqual(of('if [ "$a" ]; then echo $#; fi # end','shell'),['keyword:if','string:"$a"','keyword:then','keyword:fi','comment:# end'],'$# is not a comment');
 assert.deepEqual(of('@MainActor func go() -> Int { return 1 }','swift'),['keyword:@MainActor','keyword:func','keyword:return','number:1']);
 assert.deepEqual(of('#include "x.h"','cfamily'),['keyword:#include','string:"x.h"']);
});

test('ranges are in order, never overlap, stay inside the line, and same-kind neighbours merge',()=>{
 const line='const a = 1; let b = "x"; /* c */ return b ?? 2;';
 const t=tokenizeLine(line,'js');
 for(let i=0;i<t.length;i++){assert.ok(t[i].start<t[i].end);assert.ok(t[i].end<=line.length);if(i)assert.ok(t[i-1].end<=t[i].start);}
 assert.deepEqual(of('"a""b"','js'),['string:"a""b"'],'adjacent strings are one range');
 assert.equal(tokenizeLine('a.b(c)','js').length,0,'punctuation and identifiers get no range at all');
});

test('safe fallback: unknown language, empty, over-long and very busy lines',()=>{
 assert.deepEqual(tokenizeLine('const x = 1','js').length>0,true);
 assert.deepEqual(tokenizeLine('const x = 1',null),[]);
 assert.deepEqual(tokenizeLine('','js'),[]);
 assert.deepEqual(tokenizeLine('const '.repeat(Math.ceil((SYNTAX_MAX_LINE_CHARS+1)/6)),'js'),[],'over the length cap is plain');
 assert.equal(tokenizeLine('const x'.padEnd(SYNTAX_MAX_LINE_CHARS,' '),'js').length,1,'exactly at the cap is still coloured');
 const busy=Array.from({length:SYNTAX_MAX_TOKENS_PER_LINE+50},(_,i)=>i%2?'if':'x').join(' ').slice(0,SYNTAX_MAX_LINE_CHARS);
 assert.ok(tokenizeLine(busy,'js').length<=SYNTAX_MAX_TOKENS_PER_LINE);
 // 500 separate numbers in one line: colour stops at the per-line cap, the rest stays plain.
 const numbers='1 '.repeat(SYNTAX_MAX_LINE_CHARS/2);
 const capped=tokenizeLine(numbers,'js');
 assert.equal(capped.length,SYNTAX_MAX_TOKENS_PER_LINE,'at most the per-line cap');
 assert.equal(capped.at(-1)!.end,2*SYNTAX_MAX_TOKENS_PER_LINE-1,'the first tokens are kept, the tail is plain');
 // Control and odd characters never throw.
 for(const lang of ['js','json','css','markup','python','shell','swift','cfamily'] as const)for(const s of ['\u0000\u0007','\\','"\\','\'\\','`','<','<!--','/*','#','@','é😀"x"'])assert.doesNotThrow(()=>tokenizeLine(s,lang));
});

test('no catastrophic backtracking: adversarial lines at the length cap stay fast in every language',()=>{
 const L=SYNTAX_MAX_LINE_CHARS;
 const evil=['"'+'\\'.repeat(L-2)+'x','"'+'\\a'.repeat(L/2-1),"'"+"\\'".repeat(L/2-1),'`'+'\\`'.repeat(L/2-1),'/*'+'*'.repeat(L-2),'/*'+'*/'.repeat(0)+'* '.repeat(L/2-1),'<!--'+'-'.repeat(L-4),'<!--'+'- '.repeat(L/2-2),'1'+'e+'.repeat(L/2-1),'1e'.repeat(L/2),'9'.repeat(L),'a'.repeat(L),'= "'.repeat(L/3),'#'.repeat(L),' #'.repeat(L/2),'@'.repeat(L),'<a'.repeat(L/2)];
 const langs=['js','json','css','markup','python','shell','swift','cfamily'] as const;
 const start=performance.now();
 for(let r=0;r<20;r++)for(const s of evil)for(const lang of langs)tokenizeLine(s.slice(0,L),lang);
 const ms=performance.now()-start;
 assert.ok(ms<3000,`${evil.length*langs.length*20} adversarial lines took ${ms.toFixed(0)} ms`);
});

test('size cap: 4,000 ordinary lines tokenize quickly',()=>{
 const line='export function add(a: number, b = "x\\"y") { return a + 1.5e3; } // sum';
 const start=performance.now();
 for(let i=0;i<4000;i++)tokenizeLine(line,'js');
 assert.ok(performance.now()-start<1500);
});
