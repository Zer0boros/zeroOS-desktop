/** Scripted public model replies only. Hidden assertions live in another file
 * and are never included in the provider prompt or feedback. */
export const notesPrompt='Build an offline notes page with a toggle and a local test.';
const broken="globalThis.NoteApp={add:(items,text)=>[...items,{text:String(text).trim(),done:false}],toggle:items=>items.map(item=>({...item,done:false}))};\n";
export const notesActions=[
 {version:2,action:'CREATE',path:'app/index.html',text:'<!doctype html><html><head><link rel="stylesheet" href="assets/style.css"></head><body><h1>Notes</h1><main id="notes"></main><script src="assets/notes.js"></script></body></html>\n',note:'Creating the offline page.'},
 {action:'CREATE',path:'app/assets/style.css',text:'body{font-family:system-ui}main{max-width:40rem}\n'},
 {version:2,action:'CREATE',path:'app/assets/notes.js',text:broken,note:'Adding the note operations.'},
 {action:'CREATE',path:'app/tests/notes.test.js',text:"const test=require('node:test');const assert=require('node:assert/strict');require('../assets/notes.js');test('toggle',()=>assert.equal(NoteApp.toggle(NoteApp.add([],'note'))[0].done,true));\n"},
 {action:'RUN',argv:['--test','app/tests/notes.test.js']},
 {version:2,action:'EDIT',path:'app/assets/notes.js',search:'done:false}))',replace:'done:!item.done}))',note:'Correcting the failed toggle.'},
 {action:'RUN',argv:['--test','app/tests/notes.test.js']},
 {version:2,action:'FINAL',summary:'The notes page and local test are ready for review.',note:'Finished this candidate.'},
];
export const financeActions=[
 {action:'CREATE',path:'app/index.html',text:'<!doctype html><html><body><h1>Budget</h1><script src="logic/budget.js"></script></body></html>\n'},
 {action:'CREATE',path:'app/logic/budget.js',text:'globalThis.BudgetApp={balance:rows=>rows.reduce((sum,row)=>sum+row.amount,0)};\n'},
 {action:'FINAL',summary:'Budget page ready for review.'},
];
export const counterActions=[
 {version:2,action:'CREATE',path:'app/index.html',text:'<!doctype html><html><body><h1>Counter</h1><script src="logic/counter.js"></script></body></html>\n'},
 {version:2,action:'CREATE',path:'app/logic/counter.js',text:'globalThis.CounterApp={next:value=>value+1,reset:()=>0};\n'},
 {version:2,action:'FINAL',summary:'Counter page ready for review.'},
];
