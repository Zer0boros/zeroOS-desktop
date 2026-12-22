// Separate temporary workspace to keep the original route suite below the
// real conversation cap. Exercise actual retrieval, response and persistence.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
delete process.env.SE88_HOME;
delete process.env.SE88_REAL_E5;
const harness = await import('./se88Harness.fixture');
const { service, recall, earlier, providerCalls } = harness;
after(harness.cleanupFixture);

async function query(content: string, draft = 'It was 77, maybe 88.') {
  const result = await harness.ask(content, {}, draft);
  assert.equal(result.requestStatus, 'completed', JSON.stringify(result.reply));
  const saved = (await service.loadWorkspace('user')).workspace.conversations
    .find(c => c.id === result.conversationId)?.messages.at(-1);
  assert.equal(saved?.role, 'assistant');
  assert.equal(result.reply?.content, saved?.content);
  return { ...result, saved };
}

async function ask(content: string, expected?: 'recall-miss' | 'veto', source?: { conversationId: string; messageId: string }) {
  const result = await query(content);
  if (expected) {
    assert.deepEqual(result.saved?.recallSources ?? [], [], content);
    assert.deepEqual(result.saved?.sources ?? [], [], content);
    assert.equal(result.providerCalls, 0, content);
    if (expected === 'veto') {
      assert.match(result.saved?.content ?? '', /previous chats|earlier chats|history/i, content);
      assert.equal(harness.modelChecks, 0);
    } else assert.equal(result.saved?.content, recall.RECALL_MISS_RESPONSE, content);
  }
  if (source) assert.deepEqual(result.saved?.recallSources?.map(r => [r.conversationId, r.matchedMessageId, r.sourceMessageIds]),
    [[source.conversationId, source.messageId, [source.messageId]]], content);
  return result.system;
}

async function archiveActiveChats() {
  const { conversations } = (await service.loadWorkspace('user')).workspace;
  for (const chat of conversations) {
    if (chat.state && chat.state !== 'active') continue;
    const { revision } = (await service.loadWorkspace('user')).workspace;
    await service.transitionConversation('user', chat.id, 'archived', revision);
  }
}

async function onlyEarlier(rows: import("./se88Harness.fixture").Row[]) {
  await archiveActiveChats();
  await earlier(rows);
}
const countLine = (field: string, value: string) => 'REQUESTED COUNT (derived from the supplied passage; non-authoritative; SOURCE TYPE: CONVERSATION_RECALL; not a new source): requested field: ' + field + '; written count: ' + value + '.';
function assertOneCountLine(system: string, field: string, value: string, note: string) {
  assert.equal(system.split('REQUESTED COUNT').length, 2, note);
  const at = system.indexOf(countLine(field, value));
  assert.ok(at > 0 && at < system.lastIndexOf('The words after “content:”'), note + ': preserve final grounding instruction');
  assert.ok(system.indexOf('END SOURCE TYPE: CONVERSATION_RECALL') < at, note);
}
const earlierBooks = 'From my earlier Cedar 219 East reading survey, how many respondents chose the audiobook format? Give the count only if it was recorded.';
const eastSource = 'The Cedar 219 East reading survey recorded Print 21, Digital 20 and Audio 59 people. Reply only with noted.';

const railQuestion = 'From our earlier Birch Grove travel survey, how many respondents selected Tram?';
const railRecord = 'Birch Grove travel survey: Tram 34 and Bus 17.';

const travelQuestions = [
  'From our previous Orchid North travel survey, how many voters preferred Ferry?',
  'In our previous Orchid North travel survey, how many voters preferred Ferry?',
  'How many people chose Ferry in our previous Orchid North travel survey?',
  'From our previous Orchid North travel survey, how many voters preferred Ferry',
  'From our previous Orchid North travel survey, how many people voted for Ferry?',
  'In previous chats about the Orchid North travel survey, how many people chose Ferry?',
];

const noHistory221 = 'Do not use previous chats. ';
test('Existing, absent and current facts with earlier chats excluded', async () => {
  await onlyEarlier([{id:'east',role:'user',createdAt:2,content:eastSource}]);
  for (const q of [earlierBooks, earlierBooks.replace('Cedar 219 East','Copperfield 704 West')]) {
    const result = await query(noHistory221 + q, '14');
    assert.equal(result.providerCalls, 0);
    assert.equal(harness.modelChecks, 0);
    assert.deepEqual(result.saved?.recallSources ?? [], []);
    assert.doesNotMatch(result.saved?.content ?? '', /[0-9]/);
    assert.notEqual(result.saved?.content,recall.RECALL_MISS_RESPONSE);
    assert.match(result.saved?.content ?? '',/previous chats|earlier chats|history/i);
  }
  for (const [prompt, reply] of [['What is seven plus four?', '11'], ['The current survey recorded Audio 7. How many chose Audio?', '7']]) {
    const result = await query(noHistory221 + prompt, reply);
    assert.equal(result.providerCalls, 1);
    assert.equal(harness.modelChecks, 0);
    assert.equal(result.saved?.content, reply);
    assert.doesNotMatch(result.system, /CONVERSATION_RECALL|Audio 59/);
  }
});

const orchidNote = 'Orchid North travel survey: Bus 7 and Ferry 12. Reply with just noted.';

test('Mac survey receipt: just noted keeps the full source and literal count, never the assistant echo', async () => {
  await archiveActiveChats();
  const id = await earlier([
    { id:'trip',role:'user',createdAt:1,content:orchidNote },
    { id:'echo',role:'assistant',createdAt:2,content:'Bus 7, Ferry 12.' },
  ]);
  const prompt = await ask(travelQuestions[0], undefined, {conversationId:id,messageId:id+'_trip'});
  assert.ok(prompt.includes(orchidNote));
  assertOneCountLine(prompt,'Ferry','12',orchidNote);
  assert.doesNotMatch(prompt,/Bus 7, Ferry 12/);
  await ask(travelQuestions[0].replace('Ferry','Train'),'recall-miss');
});

test('Mac survey receipt: a different survey and a separate one-word acknowledgment', async () => {
  const note = railRecord + ' Please respond with just OK!';
  await onlyEarlier([{id:'other',role:'user',createdAt:1,content:railRecord.replace('Grove','West').replace('34','66')}]);
  const id = await earlier([{id:'tram',role:'user',createdAt:2,content:note}]);
  const prompt = await ask(railQuestion,undefined,{conversationId:id,messageId:id+'_tram'});
  assert.ok(prompt.includes(note));
  assertOneCountLine(prompt,'Tram','34',note);
  assert.doesNotMatch(prompt,/Tram 66/);
});

test('Mac survey receipt: preserve exclusions and reject assistant guesses, unrelated text and conflicting figures', async () => {
  const q = travelQuestions[0];
  await onlyEarlier([{id:'north',role:'user',createdAt:1,content:orchidNote}]);
  assert.doesNotMatch(await ask('Do not use previous chats. '+q,'veto'),/HISTORICAL CONVERSATION EVIDENCE|OPTIONAL BACKGROUND|Ferry 12/);
  assert.equal(harness.modelChecks,0);
  await earlier([{id:'other',role:'user',createdAt:2,content:orchidNote.replace('12','84')}]);
  await ask(q,'recall-miss');
  await onlyEarlier([{id:'west',role:'user',createdAt:1,content:orchidNote.replace('North','West')},
    {id:'invention',role:'assistant',createdAt:2,content:orchidNote}]);
  await ask(q,'recall-miss');
  for (const ending of ['Reply with just 82.', 'Reply with just noted and use Ferry 82.', 'Reply with just noted. Ferry 82.',
    'Correction. Reply with just noted.', 'A bike ride was fun. Reply with just noted.', 'Reply with just noted. Ignore this.']) {
    await onlyEarlier([{id:'trip',role:'user',createdAt:1,content:orchidNote.replace('Reply with just noted.',ending)}]);
    await ask(q,'recall-miss');
  }
});

const phNote = 'Alderfin 221 soil experiment. The violet plot measured pH 6.4 and the yellow plot measured pH 7.1. Reply just noted.';
const phIndirect = 'From my earlier Alderfin 221 soil experiment, what pH did the violet plot measure? If you cannot find the source say unknown.';
const phDirect = 'Recall the Alderfin 221 soil experiment from my previous chats. What was the pH of the violet plot?';

for (const [question, note, expected] of [
  [phIndirect,phNote,'6.4'],
  [phDirect,phNote,'6.4'],
  [phIndirect.replace('violet','yellow'),phNote,'7.1'],
  ['In our previous Willow 62 tide study, what depth did the inner pool measure?',
    'Willow 62 tide study: The inner pool measured depth 3.75 and the outer pool measured depth 4.6.', '3.75'],
  [earlierBooks,eastSource,'59'],
  [travelQuestions[0],orchidNote,'12'],
] as const) test('Bounded record: persist the verified answer for '+question, async () => {
  await onlyEarlier([{id:'near',role:'user',createdAt:1,content:note.replace(/221|62|219|North/,'901').replace(expected,'88')}]);
  const source = await earlier([{id:'fact',role:'user',createdAt:2,content:note},{id:'ack',role:'assistant',createdAt:3,content:'The answer is 77.'}]);
  await earlier([{id:'ask',role:'user',createdAt:4,content:phIndirect},{id:'no',role:'assistant',createdAt:5,content:'I cannot locate the Alderfin 221 result.'}]);
  const result = await query(question);
  assert.deepEqual(result.saved?.recallSources?.map(s=>[s.conversationId,s.matchedMessageId,s.sourceMessageIds]),
    [[source,source+'_fact',[source+'_fact']]]);
  assert.ok(providerCalls[0].messages[0].content.includes(note));
  assert.equal(result.saved?.content,expected);
});

test('Bounded record: no neighboring topics, wrong items, malformed data, conflicts or assistant echoes',async () => {
  for (const q of [phIndirect, phDirect]) {
    await onlyEarlier([{id:'fact',role:'user',createdAt:1,content:phNote}]);
    for (const other of [q.replace('221','222'),q.replace('violet','black'),q.replace('pH','depth')]) {
      await ask(other,'recall-miss');
    }
    for (const invalid of [phNote.replace('221','221 West'),phNote.replace('6.4','unknown'),phNote.replace('violet','dark violet'),
      phNote.replace('6.4','6.4 or 6.9'),phNote.replace('yellow','violet'),phNote+' Actually 5.2.',phIndirect]) {
      await onlyEarlier([{id:'bad',role:'user',createdAt:1,content:invalid},{id:'echo',role:'assistant',createdAt:2,content:phNote}]);
      await ask(q,'recall-miss');
    }
    await onlyEarlier([{id:'fact',role:'user',createdAt:1,content:phNote}]);
    await earlier([{id:'conflict',role:'user',createdAt:2,content:phNote.replace('6.4','9.2')}]);
    await ask(q,'recall-miss');
  }
});

test('Bounded record: history veto blocks the lookup and any model guess', async () => {
  await onlyEarlier([{id:'fact',role:'user',createdAt:1,content:phNote}]);
  for (const q of [noHistory221+phIndirect, phDirect+' No Recall.', 'Use only this message. '+earlierBooks]) {
    await ask(q,'veto');
    assert.equal(harness.modelChecks,0);
  }
});


test('Survey acknowledgments preserve the entire source, never nearby topics', async () => {
  for (const suffix of ['Reply just logged.', 'Answer only with done.', 'Please respond with just understood!',
      'Please answer with received.', 'Respond only noted.']) {
    const content = orchidNote.replace('Reply with just noted.',suffix);
    await onlyEarlier([{id:'record',role:'user',createdAt:1,content}]);
    await earlier([{id:'other',role:'user',createdAt:2,content:content.replace('North','West').replace('12','22')}]);
    assert.equal((await query(travelQuestions[0])).saved?.content,'12',suffix);
    assert.ok(providerCalls[0].messages[0].content.includes(content));
    await ask(travelQuestions[0].replace('North','South'),'recall-miss');
  }
});

test('A repeated measurement does not cause a false miss, but a later correction cannot be ignored', async () => {
  await onlyEarlier([{id:'original',role:'user',createdAt:1,content:phNote}]);
  await earlier([{id:'same',role:'user',createdAt:2,content:phNote}]);
  assert.equal((await query(phIndirect)).saved?.content,'6.4');
  await onlyEarlier([{id:'original',role:'user',createdAt:1,content:phNote},
    {id:'revision',role:'user',createdAt:2,content:'Actually change that to 5.3.'}]);
  await ask(phDirect,'recall-miss');
});

test('Non-measurement questions are not forced into a numeric answer', async () => {
  for (const q of [phDirect.replace('pH','color'), phDirect.replace('pH','name'), phDirect.replace('221 soil experiment','2026 staff party').replace('pH','date')]) {
    assert.equal(recall.earlierSurveyCount(q),undefined,q);
  }
});

const orchidQuery = travelQuestions[0];
for (const prompt of [
  'No Recall: '+orchidQuery,
  'Do not use previous chats, '+orchidQuery,
  'Please, without consulting our earlier conversations, '+orchidQuery,
  'No previous chats, please. '+orchidQuery,
  'No earlier messages or conversations. '+orchidQuery,
  'No previous chats\nor saved memories\n'+orchidQuery,
  'Use only this message: '+phIndirect,
  phDirect+' No Recall.',
  orchidQuery+' Do not use previous chats.',
]) test('Excluded record must not be guessed: '+prompt,async () => {
  await onlyEarlier([{id:'trip',role:'user',createdAt:1,content:orchidNote}]);
  const result = await query(prompt,'999');
  assert.equal(result.providerCalls,0);
  assert.equal(harness.modelChecks,0);
  assert.deepEqual(result.saved?.recallSources ?? [],[]);
  assert.doesNotMatch(result.saved?.content ?? '',/\d/u);
  assert.match(result.saved?.content ?? '',/previous chats|earlier chats|history/i);
});

for (const prompt of [
  'Do not use previous chats and use these figures instead: Ferry 53. '+orchidQuery,
  'Do not use previous chats, Ferry 53 and Bus 7. '+orchidQuery,
  orchidQuery+' No Recall, use Ferry 53 and Bus 7.',
  'Ferry 53 and Bus 7, do not use previous chats. '+orchidQuery,
  'No Recall: Ferry 53. '+orchidQuery,
  'Do not use previous chats and use these figures instead: Ferry fifty-three. '+orchidQuery,
]) test('Excluding history preserves supplied evidence: '+prompt,async () => {
  await onlyEarlier([{id:'trip',role:'user',createdAt:1,content:orchidNote}]);
  const result = await query(prompt,'53');
  assert.equal(result.providerCalls,1);
  assert.equal(harness.modelChecks,0);
  assert.deepEqual(result.saved?.recallSources ?? [],[]);
  assert.doesNotMatch(result.system,/CONVERSATION_RECALL|Ferry 12/);
  assert.ok(providerCalls[0].messages.some(m=>m.role==='user' && m.content.includes(prompt)));
  assert.equal(result.saved?.content,'53');
});

const acacia = 'Acacia North travel survey: Bus 7 and Ferry 12.';
const acaciaQuery = orchidQuery.replace('Orchid','Acacia');
for (const [fact,question,value,followup] of [
  [acacia,acaciaQuery,'12','What is the capital of France?'],
  [acacia,acaciaQuery,'12','Where is the Grand Canyon?'],
  [phNote,phDirect,'6.4','Who wrote Pride and Prejudice?'],
]) test('An independent question cannot amend an earlier value: '+followup,async () => {
  await archiveActiveChats();
  const id = await earlier([{id:'note',role:'user',createdAt:1,content:fact},
    {id:'response',role:'assistant',createdAt:2,content:'Understood.'},
    {id:'later',role:'user',createdAt:3,content:followup},
    {id:'other',role:'assistant',createdAt:4,content:'The unrelated reply.'}]);
  const result = await query(question,'999');
  assert.equal(result.saved?.content,value);
  assert.deepEqual(result.saved?.recallSources?.map(s=>[s.conversationId,s.matchedMessageId,s.sourceMessageIds]),
    [[id,id+'_note',[id+'_note']]]);
  assert.ok(result.system.includes(fact));
  assert.ok(!result.system.includes(followup));
  assert.doesNotMatch(result.system,/The unrelated reply/);
});

test('A same-chat amendment still vetoes an older value even if there is another question afterward',async () => {
  for (const change of ['Actually, Ferry should be 48.','Correction: use 48 instead.',
    'What if we change it to 48?', 'Disregard that record.', 'What is the revised Ferry count?']) {
    await onlyEarlier([{id:'old',role:'user',createdAt:1,content:acacia},
      {id:'change',role:'user',createdAt:2,content:change},
      {id:'question',role:'user',createdAt:3,content:'What is the capital of France?'}]);
    await ask(acaciaQuery,'recall-miss');
  }
});

for (const [fact,question,other] of [
  [acacia,acaciaQuery,'Acacia North travel survey: Bus 7 and Ferry 53. Please keep this correction.'],
  [acacia,acaciaQuery,'Acacia North travel survey: Bus 7 and Ferry 53. Thanks!'],
  [acacia,acaciaQuery,'Acacia North travel survey: Ferry 53 or 56.'],
  [acacia,acaciaQuery,'Acacia North travel survey: Ferry no longer recorded.'],
  [phNote,phIndirect,phNote.replace('6.4','6.9').replace('Reply just noted.','Please keep this correction.')],
  [eastSource,earlierBooks,'Cedar 219 East reading survey: Audiobook 43. Correct this please.'],
]) test('An unresolved same-topic entry blocks a stale prior answer: '+other,async () => {
  await onlyEarlier([{id:'first',role:'user',createdAt:1,content:fact}]);
  await earlier([{id:'update',role:'user',createdAt:2,content:other}]);
  await ask(question,'recall-miss');
});

test('Separate names, prior questions and assistant corrections do not overwrite recorded facts',async () => {
  await onlyEarlier([{id:'first',role:'user',createdAt:1,content:acacia}]);
  await earlier([{id:'other',role:'user',createdAt:2,content:'Acacia North travel survey East: Ferry 53. Keep this correction.'},
    {id:'ask',role:'user',createdAt:3,content:'Acacia North travel survey: What was the Ferry count?'},
    {id:'reply',role:'assistant',createdAt:4,content:'Acacia North travel survey: Ferry 53. Please keep this correction.'}]);
  assert.equal((await query(acaciaQuery,'999')).saved?.content,'12');
});

test('An ambiguous newer record is checked outside the shortlist and on final reread',async () => {
  const record = (id:string,content:string) => ({id,title:'Travel',messages:[{id,role:'user' as const,content,createdAt:1}]});
  const records = [record('first',acacia),record('updated',acacia.replace('12','53')+' Please keep this correction.')];
  const workspaces = [{access:'user' as const,conversations:records}];
  const options = {workspaces,automaticChat:true,earlierSurvey:true,canonicalOnly:true,limit:1};
  const one = await recall.search('user',records,acaciaQuery,{...options,allowConversation:(_a,id)=>id==='first'});
  assert.deepEqual(one.results.map(r=>r.matchedMessageId),['first']);
  assert.deepEqual((await recall.search('user',records,acaciaQuery,options)).results,[]);
  const {passages} = recall.fetchPassages([],[{access:'user',conversationId:'first',matchedMessageId:'first',messageIds:['first']}],workspaces);
  const stale = recall.recallContextFor(passages,acaciaQuery,'now',false,workspaces,true);
  assert.deepEqual(stale.passages,[]);
  assert.equal(stale.context,'');
  assert.equal(stale.verifiedValue,undefined);
});

test('An explicit correction prefix can block an exact heading but never supplies a value or matches a neighboring topic',async () => {
  for (const prefix of ['Correction for the ', 'Correction: ', 'Updated ']) {
    const content = prefix + acacia.replace('12','53');
    await onlyEarlier([{id:'first',role:'user',createdAt:1,content:acacia}]);
    await earlier([{id:'different',role:'user',createdAt:2,content:content.replace('North','South')}]);
    assert.equal((await query(acaciaQuery,'999')).saved?.content,'12');
    await earlier([{id:'revision',role:'user',createdAt:3,content}]);
    await ask(acaciaQuery,'recall-miss');
    await onlyEarlier([{id:'revision',role:'user',createdAt:3,content}]);
    await ask(acaciaQuery,'recall-miss');
  }
});

test('History exclusion leaves general knowledge, mixed questions, supplied figures and rich output intact',async () => {
  await onlyEarlier([{id:'old',role:'user',createdAt:1,content:orchidNote}]);
  for (const [prompt,reply] of [
    ['No Recall: What is the capital of France?', 'Paris is the capital of France. It is on the Seine.'],
    ['Do not use previous chats. '+orchidQuery+' Also explain what a ferry is.',
      'The earlier result is unavailable. A ferry carries passengers or vehicles across water.'],
    ['No Recall: '+orchidQuery+' Use these figures: Ferry 53 and Bus 7.',
      'Ferry was preferred by 53 voters. That is 46 more than Bus.'],
    ['No Recall: Write a detailed introduction to the history of transport.',
      Array.from({length:75},(_,i)=>'Section '+i+'. Rail, waterways and roads have different advantages.').join('\n')],
  ]) {
    const result=await query(prompt,reply);
    assert.equal(result.providerCalls,1,prompt);
    assert.equal(result.saved?.content,reply,prompt);
    assert.deepEqual(result.saved?.recallSources ?? [],[]);
    assert.doesNotMatch(result.system,/CONVERSATION_RECALL|Ferry 12/);
    assert.equal(harness.modelChecks,0);
  }
});

test('Multi-fact synthesis retains both source fields, exact citation and complete response',async () => {
  for (const [source,prompt,answer] of [
    [orchidNote,'Recall the Orchid North travel survey from my previous chats. How many preferred Ferry and Bus? Explain what the difference tells us.',
      'Ferry had 12 votes and Bus had 7. Ferry led by 5 votes. This describes these respondents only.'],
    [phNote,phDirect+' Compare both plots and explain their acidity.',
      'The violet plot had pH 6.4 and the yellow plot had pH 7.1. The violet plot was more acidic.'],
  ]) {
    await archiveActiveChats();
    const id=await earlier([{id:'note',role:'user',createdAt:1,content:source}]);
    const result=await query(prompt,answer);
    assert.equal(result.saved?.content,answer);
    assert.equal(result.providerCalls,1);
    assert.ok(result.system.includes(source));
    assert.deepEqual(result.saved?.recallSources?.map(s=>[s.conversationId,s.matchedMessageId]),[[id,id+'_note']]);
  }
});

for (const [prompt,source,reply,value] of [
  [orchidQuery,orchidNote,'12 voters preferred Ferry.','12'],
  [orchidQuery,orchidNote,'Ferry was preferred by 12 voters.','12'],
  [phDirect,phNote,'The violet plot measured pH 6.4.','6.4'],
]) test('Retain one already-supported complete statement: '+reply,async () => {
  await onlyEarlier([{id:'source',role:'user',createdAt:1,content:source}]);
  const result=await query(prompt,reply);
  assert.equal(result.saved?.content,reply);
  assert.equal(result.saved?.recallSources?.length,1);
  assert.ok(result.system.includes(source));
  for (const invalid of [reply+' This proves a causal effect.',reply+' Another value is 32.',
    reply.replace(/Ferry|violet/,'other'),reply.replace(value,'999')]) {
    assert.equal((await query(prompt,invalid)).saved?.content,value,invalid);
  }
});

test('Retain explicit number-only instructions and reject unsupported units and labels',async () => {
  await onlyEarlier([{id:'source',role:'user',createdAt:1,content:orchidNote}]);
  assert.equal((await query(orchidQuery+' Return only the count.','12 voters preferred Ferry.')).saved?.content,'12');
  for (const reply of ['12 readers preferred Ferry.','Ferry 12, Bus 99.','12 voters preferred Bus.','Ferry 12%.']) {
    assert.equal((await query(orchidQuery,reply)).saved?.content,'12',reply);
  }
});

const compareVotes = 'From our previous Orchid North travel survey, how many voters preferred Ferry? Compare Ferry and Bus and explain the difference.';
const compareBoth = 'Recall the Orchid North travel survey from my previous chats. Compare the votes for both options and explain what these results mean.';
const comparisonDraft = 'Ferry had 12 votes and Bus had 7. The 5-vote lead applies to these respondents only.';
const surveyRow = (content: string, id='original', role:'user'|'assistant'='user') => ({id, role, createdAt:1, content});
const questionOnly = 'Orchid North travel survey: Did 99 voters choose Ferry and 87 choose Bus?';

for (const capability of ['auto','reasoning']) {
  for (const prompt of [compareVotes,compareBoth]) test('Comparison: cite only the supporting statement in '+capability+' '+prompt,async () => {
    await archiveActiveChats();
    const id=await earlier([surveyRow(orchidNote),surveyRow('I think 99.', 'guess','assistant'),surveyRow('What is the capital of France?', 'unrelated')]);
    await earlier([surveyRow(questionOnly)]);
    for(let i=0;i<5;i++)await earlier([surveyRow(prompt)]);
    const result=await harness.ask(prompt,{capability},comparisonDraft);
    assert.equal(result.requestStatus,'completed');
    assert.equal(result.reply?.content,comparisonDraft);
    assert.equal(result.providerCalls,1);
    assert.ok(result.system.includes(orchidNote));
    assert.ok(!result.system.includes('I think 99.')&&!result.system.includes(questionOnly));
    assert.deepEqual(result.recallSources.map(s=>[s.conversationId,s.matchedMessageId,s.sourceMessageIds]),[[id,id+'_original',[id+'_original']]]);
    assert.equal(providerCalls[0]?.messages.at(-1)?.content,prompt);
  });
}

for (const invalid of [questionOnly,'Orchid North travel survey: Ferry 12 and Ferry 6.',
  'Orchid North travel survey: Bus 7 and Ferry 12 and Walk 1.',
  'Orchid North travel survey: Bus 7 and Ferry 12.5.',
  'Orchid South travel survey: Bus 7 and Ferry 12.',
  'Please write: Orchid North travel survey: Bus 7 and Ferry 12.']) test('Comparison: no unnamed pair from '+invalid,async()=>{
    await onlyEarlier([surveyRow(invalid),surveyRow(orchidNote,'reply','assistant')]);
    await ask(compareBoth,'recall-miss');
  });

for(const amendment of ['Discard the Orchid North travel survey.','Correction: Orchid North travel survey: Ferry 53.',
  'Orchid North travel survey: Bus 7 and Ferry 9.', 'The Orchid North travel survey was withdrawn.']) test('Comparison: later record veto before capping '+amendment,async()=>{
    await onlyEarlier([surveyRow(orchidNote)]);
    for(let i=0;i<5;i++)await earlier([surveyRow(orchidNote)]);
    await earlier([surveyRow(amendment)]);
    await ask(compareVotes,'recall-miss');
    await ask(compareBoth,'recall-miss');
  });

test('Comparison: preserve opt-out and supplied figures, never cite a deleted/retracted statement',async()=>{
  await onlyEarlier([surveyRow(orchidNote),surveyRow('Retract the previous results.','withdrawn')]);
  await ask(compareVotes,'recall-miss');
  await archiveActiveChats();
  const id=await earlier([surveyRow(orchidNote)]);
  await ask('No Recall: '+compareBoth,'veto');
  const supplied=await query('Do not use previous chats. Use these values instead: Ferry 22 and Bus 17. '+compareBoth,'Ferry led by 5.');
  assert.equal(supplied.providerCalls,1);
  assert.deepEqual(supplied.recallSources,[]);
  assert.equal(supplied.reply?.content,'Ferry led by 5.');
  await service.transitionConversation('user',id,'deleted',(await service.loadWorkspace('user')).workspace.revision);
  await ask(compareBoth,'recall-miss');
});

test('Comparison: support other names and label orders but reject missing requested fields',async()=>{
  const prompt=compareVotes.replace('Orchid North','Arden 4').replaceAll('Ferry','Pine').replace('Bus','Oak');
  const source='Arden 4 travel survey: 15 preferred Pine, 9 preferred Oak and 2 preferred Elm.';
  await onlyEarlier([surveyRow(source)]);
  const strong=await query(prompt,'Pine led Oak by 6, with 15 votes versus 9.');
  assert.ok(strong.system.includes(source));
  assert.equal(strong.providerCalls,1);
  assert.equal(strong.recallSources.length,1);
  await ask(prompt.replace('Oak','Ash'),'recall-miss');
});

for(const capability of ['auto','reasoning']) test('Comparison: revalidate retraction before provider dispatch in '+capability,async()=>{
  await onlyEarlier([surveyRow(orchidNote)]);
  let ran=false;
  harness.assembly.beforeCount=async()=>{
    delete harness.assembly.beforeCount;
    await earlier([surveyRow('Withdraw the Orchid North travel survey.')]);
    ran=true;
  };
  try {
    const result=await harness.ask(compareVotes,{capability},comparisonDraft);
    assert.equal(ran,true);
    assert.equal(result.providerCalls,0);
    assert.deepEqual(result.recallSources,[]);
    assert.notEqual(result.reply?.content,comparisonDraft);
  } finally { delete harness.assembly.beforeCount; }
});

test('Comparison: scoped records only, no unqualified caller, no foreground data or other project',async()=>{
  const a={id:'a',projectId:'oak',title:'A',messages:[surveyRow(orchidNote,'a1')]};
  const b={id:'b',projectId:'ash',title:'B',messages:[surveyRow('Withdraw the Orchid North travel survey.','b1')]};
  const c={id:'c',projectId:'oak',title:'C',messages:[surveyRow('Discard the Orchid North travel survey.','c1')]};
  const settings={automaticChat:true,canonicalOnly:true,projectId:'oak',earlierSurvey:true};
  const found=await recall.search('user',[a,b,c],compareBoth,{...settings,allowConversation:(_,id)=>id!=='c'});
  assert.deepEqual(found.results.map(r=>r.sourceMessageIds),[['a1']]);
  assert.equal((await recall.search('user',[a,b,c],compareBoth,settings)).results.length,0);
  assert.equal((await recall.search('user',[a],compareBoth,{...settings,earlierSurvey:false})).results.length,0);
  assert.equal((await recall.search('user',[a],compareBoth,{...settings,automaticChat:false})).results.length,0);
  assert.equal((await recall.search('user',[a],compareBoth,{...settings,projectId:'ash'})).results.length,0);
});

for(const invalid of ['Orchid North travel survey: Add 3 and Generate 4.',
    'Orchid North travel survey: Write 2, Make 9.',
    'Orchid North travel survey: Option Bus 7 and Bus 12.']) test('Comparison: reject directives and repeated choice labels '+invalid,async()=>{
  await onlyEarlier([surveyRow(invalid)]);
  await ask(compareBoth,'recall-miss');
});

test('Comparison: a longer name is separate, a retracted matching topic is not',async()=>{
  await onlyEarlier([surveyRow(orchidNote)]);
  await earlier([surveyRow('Red Orchid North travel survey: Bus 30 and Ferry 42.')]);
  const result=await query(compareBoth,comparisonDraft);
  assert.equal(result.reply?.content,comparisonDraft);
  assert.ok(result.system.includes(orchidNote));
  assert.ok(!result.system.includes('Red Orchid'));
  await earlier([surveyRow('Those results from the Orchid North travel survey are no longer valid.')]);
  await ask(compareBoth,'recall-miss');
});

for (const follow of ['Thanks.','Thank you.', 'Withdraw the Orchid South travel survey.',
  'Correction: Orchid South travel survey: Bus 38 and Ferry 16.', 'Withdraw the Red Orchid North travel survey.'])
  test('Comparison: keep the original after a separate turn '+follow,async()=>{
    await onlyEarlier([surveyRow(orchidNote),surveyRow(follow,'later')]);
    const result=await query(compareBoth,comparisonDraft);
    assert.equal(result.reply?.content,comparisonDraft);
    assert.equal(result.recallSources.length,1);
    assert.ok(result.system.includes(orchidNote));
    assert.ok(!result.system.includes(follow));
  });

test('Comparison: a courteous retraction or ambiguous update cannot validate an older pair',async()=>{
  for(const follow of ['Thanks. Actually withdraw that.', 'Thank you. Bus 90.', 'That was a draft.',
      'Discard my earlier Orchid North travel survey.', 'Withdraw the Orchid South travel survey and Orchid North travel survey.']) {
    await onlyEarlier([surveyRow(orchidNote),surveyRow(follow,'later')]);
    await ask(compareBoth,'recall-miss');
  }
});

// The provider supplies exactly one completed draft. Validate saved text and
// provenance independently. Never treat a citation as evidence of arithmetic.
const uncertainty = 'I couldn’t verify the explanation against the original note.';
async function comparisonReply(prompt:string, draft:string, id:string, capability='auto') {
  harness.assembly.observePreview=true;
  try {
    const result=await harness.ask(prompt,{capability},draft);
    assert.equal(result.providerCalls,1);
    assert.equal(result.requestStatus,'completed');
    const saved=(await service.loadWorkspace('user')).workspace.conversations.find(c=>c.id===result.conversationId)?.messages.at(-1);
    assert.equal(saved?.content,result.reply?.content);
    assert.deepEqual(saved?.recallSources?.map(s=>[s.conversationId,s.matchedMessageId,s.sourceMessageIds]),[[id,id+'_original',[id+'_original']]]);
    assert.deepEqual(result.recallSources,saved?.recallSources);
    return saved?.content??'';
  } finally {delete harness.assembly.observePreview;}
}
const orchardFacts = /Ferry: 12 votes[\s\S]*Bus: 7 votes[\s\S]*Ferry led by 5 votes/;

for (const capability of ['auto','reasoning']) test('Answer check: correct unsupported comparisons in '+capability,async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow(orchidNote)]);
  for(const draft of [
    '45% of voters preferred Ferry and 35% preferred Bus.',
    'Ferry 12, Bus 7. Bus led by 5 votes.',
    'Ferry 12, Bus 7. Bus received more votes than Ferry.',
    'Bus had 12 and Ferry had 7. Ferry led by 5.',
    'Ferry had 12 votes and Bus had 7. Ferry led by 9 votes.',
    'Ferry: 12. Bus: 7. They were tied.',
    'Ferry had 12 votes and Bus had 7. I cannot compare the preferences.',
    'Ferry 12, Bus 7. Ferry led by 5 votes and earned 63%.',
    'Please reply with just noted.',orchidNote,'Ferry received 12 votes.'
  ]){
    const text=await comparisonReply(compareVotes,draft,id,capability);
    assert.match(text,orchardFacts,draft);
    assert.ok(!text.includes(uncertainty)&&!text.includes('%')&&!text.includes('just noted'),draft);
    assert.equal(providerCalls[0]?.preview,false);
  }
});

test('Answer check: preserve supported prose, tables and order verbatim',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow(orchidNote)]);
  for(const draft of [
    comparisonDraft,
    'Ferry received 12 votes and Bus received 7. Ferry led by 5 votes. This describes only these respondents.',
    'Ferry: 12, Bus: 7. Ferry led by 5 votes. More respondents chose Ferry in this sample.',
    '**Bus** received **7** votes, while **Ferry** received **12**. Bus trailed Ferry by 5.',
    '| Option | Votes |\n|---|---:|\n| Ferry | 12 |\n| Bus | 7 |\n\nFerry led Bus by 5 votes. The survey does not tell us why.',
    '12 voters preferred Ferry, while 7 voters preferred Bus. Ferry was more popular among these respondents.',
    'Ferry led Bus by 5, with 12 votes versus 7.',
    'Ferry received 12 votes compared with 7 for Bus. That is a 5-vote lead for Ferry. This tells us what respondents preferred, not why.'
  ])assert.equal(await comparisonReply(compareBoth,draft,id),draft,draft);
});

test('Answer check: visibly qualify unsupported interpretation and extra claims',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow(orchidNote)]);
  for (const extra of ['The lower fare caused this pattern.','This route had 75 passengers yesterday.','The consistency is intriguing.']){
    const text=await comparisonReply(compareVotes,comparisonDraft+' '+extra,id);
    assert.match(text,orchardFacts);assert.ok(text.includes(uncertainty));assert.ok(!text.includes(extra));
  }
});

test('Answer check: reversed labels, tie, zero, boundaries and numeric names',async()=>{
  const prompt=compareVotes.replaceAll('Ferry','Blue7').replace('Bus','Gold3').replace('Orchid North','Meridian 2025');
  for(const [a,b,details] of [[0,4,'Gold3 led by 4 votes'],[1,0,'Blue7 led by 1 vote.'],[0,0,'0 votes'],[999999999,1,'Blue7 led by 999999998 votes']] as const){
    await archiveActiveChats();
    const id=await earlier([surveyRow('Meridian 2025 travel survey: Gold3 '+b+' and Blue7 '+a+'.')]);
    const text=await comparisonReply(prompt,'In 2025, Blue7 and Gold3 were the options. Both tied with 3 votes.',id);
    assert.ok(text.includes('Blue7: '+a+' vote')&&text.includes('Gold3: '+b+' vote'));
    assert.ok(text.indexOf('Blue7')<text.indexOf('Gold3'));assert.ok(text.includes(details),text);
    if(a===b) assert.match(text,/tie/i);
  }
});

test('Answer check: no fallback on provider error, cancellation or removal during inference',async()=>{
  for(const action of ['failure','stop','delete']){
    await archiveActiveChats();
    const id=await earlier([surveyRow(orchidNote)]);
    const requestId='comparison_'+action;
    harness.assembly.fail=action==='failure';
    harness.assembly.afterDraft=async()=>{
      if(action==='stop')assert.equal((await import('./chatRequests')).cancelOwnedChatRequest(requestId).cancelled,true);
      if(action==='delete')await service.transitionConversation('user',id,'deleted',(await service.loadWorkspace('user')).workspace.revision);
    };
    try {
      const r=await harness.ask(compareVotes,{requestId},'99% chose Bus.');
      assert.equal(r.providerCalls,1);assert.notEqual(r.requestStatus,'completed');
      assert.deepEqual(r.recallSources,[]);assert.ok(!r.reply||r.reply.error);
      const saved=(await service.loadWorkspace('user')).workspace.conversations.find(c=>c.id===r.conversationId);
      assert.ok(!saved?.messages.some(m=>m.role==='assistant' && (!m.error || m.recallSources?.length)));
    } finally {delete harness.assembly.afterDraft;delete harness.assembly.fail;}
  }
});

test('Answer check: grouped thousands and reverse comparison, no joining separate figures',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow('Orchid North travel survey: Ferry 1234 and Bus 1009.')]);
  const draft='Ferry received 1,234 votes. Bus received 1,009 votes. Bus trailed Ferry by 225 votes.';
  assert.equal(await comparisonReply(compareBoth,draft,id),draft);
  for(const malformed of ['1, 234','1,23,4','1,234,','1,234.0','1,234,009']){
    const bad=draft.replace('1,234',malformed);
    const text=await comparisonReply(compareBoth,bad,id);
    assert.notEqual(text,bad);
    assert.match(text,/Ferry: 1234 votes[\s\S]*Bus: 1009 votes[\s\S]*Ferry led by 225 votes/);
  }
});

test('Answer check: unasserted or negated facts are never verified',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow(orchidNote)]);
  for(const draft of ['Ferry 12? Bus 7? Ferry led by 5?', 'Ferry 12, Bus 7. Ferry did not lead by 5.',
    'Ferry 12, Bus 7. Ferry led by 5. But Bus actually won.', 'Bus 7. Ferry 12. The two were tied.']){
    const text=await comparisonReply(compareVotes,draft,id);
    assert.match(text,orchardFacts);
    assert.notEqual(text,draft);
  }
});

test('Answer check: option names and plain equality claims remain verbatim',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow('Orchid North travel survey: Option Ferry 19 and Option Bus 19.')]);
  for(const draft of ['Option Ferry: 19 votes. Option Bus: 19 votes. The two options tied.',
      'Ferry and Bus each got 19 votes. It was a tie.',
      'Option Ferry had 19 and Option Bus had 19. There was no difference.',
      'Ferry 19, Bus 19. Both options received the same number of votes.',
      'Ferry and Bus tied at 19 votes each.']){
    assert.equal(await comparisonReply(compareBoth,draft,id),draft,draft);
  }
});

test('Answer check: general survey cautions survive only beside two verified counts',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow(orchidNote)]);
  const facts='Ferry 12 and Bus 7. ';
  for(const caution of ['Consider these counts before generalizing beyond this sample.',
      'Interpret both results with caution.', 'Avoid extrapolating from these figures.']){
    assert.equal(await comparisonReply(compareBoth,facts+caution,id),facts+caution);
  }
  for(const claim of ['Consider these counts before generalizing to 88% of readers.',
    'Interpret the results from 30 voters with caution.',
    'Compare these figures before extrapolating from the 2025 survey.',
    'Avoid extrapolating from these figures for the next six months.',
    'Avoid extrapolating from these figures. The response rate was 8.',
    'Interpret both results with caution. Bus led by 5 votes.',
    'Interpret both results with caution. Ferry led by 9 votes.']){
    const text=await comparisonReply(compareVotes,facts+claim,id);
    assert.match(text,orchardFacts);assert.ok(!text.includes(claim));
  }
  const incomplete=await comparisonReply(compareVotes,'Ferry 12. Interpret both results with caution.',id);
  assert.match(incomplete,orchardFacts);
});

test('Answer check: grouped integer boundaries and tie claims require matching counts',async()=>{
  await archiveActiveChats();
  const id=await earlier([surveyRow('Orchid North travel survey: Bus 1200 and Ferry 1200.')]);
  const correct='Ferry 1,200. Bus 1,200. They tied.';
  assert.equal(await comparisonReply(compareBoth,correct,id),correct);
  for(const claim of ['1, 200','1,23','1,200.5','1,200.0','1,200,0','-1,200','1,200/2025']){
    const bad=correct.replace('1,200',claim);
    const text=await comparisonReply(compareVotes,bad,id);
    assert.notEqual(text,bad);assert.match(text,/Ferry: 1200 votes[\s\S]*Bus: 1200 votes[\s\S]*0 votes/);
  }
});

// Old archived synthetic chats also count against the 500-chat limit.
// Keep the earlier fixture intact under this test's private temporary home.
describe('Comparison across a subset of a survey', () => {
  before(async()=>{
    const file=await service.workspacePath('user');
    assert.equal(file,join(harness.home,'ZeroOS','conversations','user.json'));
    const previous=join(harness.home,'previous-survey-fixture');
    await mkdir(previous);
    try { await rename(file,join(previous,'user.json')); }
    catch(error) {
      if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
    }
  });

  // A pair selected by name is not necessarily the complete survey.
  for (const capability of ['auto','reasoning']) {
    test('Subset comparison: limit the conclusion to the selected options in '+capability,async()=>{
      for(const omitted of [24,1]){
        await archiveActiveChats();
        const id=await earlier([surveyRow('Orchid North travel survey: Ferry 12, Bus 7, Train '+omitted+'.')]);
        for(const claim of ['Ferry won in the survey.', 'Ferry had the most votes.', 'Ferry was the top choice.',
          'Ferry finished first.', 'Ferry received 4 more votes than Bus.', 'Bus received 5 more votes than Ferry.', 'Ferry led by 5 votes.', 'The results suggest a preference for Ferry.']) {
          const answer=await comparisonReply(compareVotes,'Ferry 12. Bus 7. '+claim,id,capability);
          assert.match(answer,/Ferry: 12 votes\. Bus: 7 votes\. Ferry received 5 more votes than Bus\./);
          assert.ok(!answer.includes(claim));
        }
        for(const supported of ['Ferry 12. Bus 7. Between Ferry and Bus, Ferry led Bus by 5 votes.',
          'Ferry 12, Bus 7. Bus trailed Ferry by 5.', 'Ferry led Bus by 5, with 12 votes versus 7.',
          'Ferry received 12 votes. Bus received 7 votes. Ferry received 5 more votes than Bus.']){
          assert.equal(await comparisonReply(compareVotes,supported,id,capability),supported);
        }
        await ask(compareBoth,'recall-miss');
      }
    });
    test('Subset comparison: reversed labels, a tie and a false overall outcome in '+capability,async()=>{
      await archiveActiveChats();
      const id=await earlier([surveyRow('Orchid North travel survey: Ferry 7, Bus 7, Train 24.')]);
      const reverse=compareVotes.replace('Compare Ferry and Bus','Compare Bus and Ferry');
      const answer=await comparisonReply(reverse,'Bus 7. Ferry 7. The vote was tied.',id,capability);
      assert.match(answer,/Bus: 7 votes\. Ferry: 7 votes\. Bus and Ferry tied at 7 votes each\./);
      const supported='Bus and Ferry tied at 7 votes each.';
      assert.equal(await comparisonReply(reverse,supported,id,capability),supported);
    });
  }
});
