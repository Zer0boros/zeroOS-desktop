/**
 * ZER0 Coding Phase A (A1/A3/A8/A10) user-visible words, in ONE place.
 * Placeholders use the plan v3 vocabulary; WordingDocsEngineer owns the final copy
 * and may change any string here without touching component logic.
 */
export type EvidenceKind='done'|'failed'|'blocked'|'unconfirmed'|'working'|'notRun'|'noResults';

/** A3: every symbol ships with its word, a tooltip and a spoken label. */
export const EVIDENCE_COPY:Record<EvidenceKind,{glyph:string;word:string;tooltip:string}>={
 done:{glyph:'✓',word:'Done',tooltip:'Done · confirmed by ZER0'},
 failed:{glyph:'✕',word:'Failed',tooltip:'Failed · this step didn’t work'},
 blocked:{glyph:'⊘',word:'Blocked',tooltip:'Blocked · refused, nothing changed'},
 unconfirmed:{glyph:'?',word:'Unconfirmed',tooltip:'Unconfirmed · the result couldn’t be checked'},
 working:{glyph:'',word:'Working',tooltip:'Working · in progress'},
 notRun:{glyph:'○',word:'Not run',tooltip:'Not run'},
 noResults:{glyph:'–',word:'Finished, no results',tooltip:'Finished, no results · it ran, but nothing was checked'},
};
export const LEGEND_ORDER:EvidenceKind[]=['done','failed','blocked','unconfirmed','working','notRun','noResults'];

/** A8: the seven task states. */
export type TaskStateKey='queued'|'working'|'needsYou'|'ready'|'applied'|'stopped'|'failed';
export const TASK_STATE_COPY:Record<TaskStateKey,string>={queued:'Queued',working:'Working',needsYou:'Needs you',ready:'Ready to review',applied:'Applied',stopped:'Stopped',failed:'Failed'};

/** A8: fixed step verbs [done, in progress]. WRITE reads as "Rewriting". */
export const STEP_VERBS:Record<string,[string,string]>={LIST:['Listed','Listing'],READ:['Read','Reading'],CREATE:['Created','Creating'],WRITE:['Rewrote','Rewriting'],EDIT:['Edited','Editing'],RUN:['Ran a command','Running a command'],FINAL:['Final checks','Running final checks'],INVALID:['Unusable step','Unusable step']};
export const STEP_FALLBACK_VERB='Step';
export const blockedAttempt=(action:string)=>`Tried to ${({LIST:'list',READ:'read',CREATE:'create',WRITE:'rewrite',EDIT:'edit',RUN:'run a command',FINAL:'run final checks'} as Record<string,string>)[action]??'take a step'}`;

const plural=(n:number,one:string,many:string)=>`${n} ${n===1?one:many}`;
export const TIMELINE_COPY={
 timelineLabel:'Steps',
 readFiles:(files:number,folders:number)=>[files?`Read ${plural(files,'file','files')}`:'',folders?`${files?'listed':'Listed'} ${plural(folders,'folder','folders')}`:''].filter(Boolean).join(', '),
 readingFiles:'Reading files',
 blockedMerged:(n:number)=>`${plural(n,'attempt','attempts')} blocked`,
 noteMore:'more',noteLess:'less',
 noStepYet:'Starting…',
 notLoaded:'Earlier steps aren’t shown here.',
 showingSome:(shown:number,total:number)=>`Showing ${shown} of ${total} steps.`,
 loadMore:'Load more steps',
 checkFailed:(index:number)=>`Check ${index} failed`,
 outputTail:(n:number)=>`Last ${plural(n,'line','lines')}`,
 stoppedBeforeActing:'Stopped before acting',
 unconfirmedBanner:'Some steps couldn’t be confirmed, so none of them count as done.',
 budgetChip:(percent:number,what:string)=>`${percent}% of ${what} used`,
 budgetSteps:'step budget',budgetTokens:'token budget',budgetTime:'time budget',
 stopHint:'Stop · ⌘.',
 /* WDE FINAL (WDE-ZER0A-COPY-FINAL.md, sha256 a4de0c71…, 16 Nov 19:58 CET; no further sign-off needed) */
 stepNumber:(n:number)=>`Step ${n}`,
 waitingForStep:'Working on the next step…',
 /** Status-line time: "12 s", "1 min 20 s", "23 min" (seconds dropped from 10 min). No countdown. */
 elapsedTime:(ms:number)=>{const s=Math.max(0,Math.floor(ms/1000)),m=Math.floor(s/60);return m<1?`${s} s`:m>=10||s%60===0?`${m} min`:`${m} min ${s%60} s`;},
 statusSeparator:' · ',
 /** Loop line; only for n ≥ 2 (a single edit keeps its plain label). */
 repeatedEdits:(label:string,count:number)=>`${label} ${count} times after checks failed`,
 dismissDictationError:'Dismiss',
 composerWhileRunning:'Add a steer…',
 waitingModelBusy:'Waiting for the model · busy in another chat',
};


/** One Details drawer: legend, model label, budgets, IDs, digest, argv, raw journal. */
export const DETAILS_COPY={
 summary:'Details',
 legend:'Symbols',
 model:'Model',modelSlot:'Coder',
 task:'Task',draft:'Draft',status:'Status',digest:'Draft version',
 budget:'Budget',
 steps:(n:number,max:number)=>`${n} of ${max} steps`,
 tokens:(n:number,max:number)=>`${n.toLocaleString()} of ${max.toLocaleString()} tokens`,
 time:(ms:number,max:number)=>`${Math.round(ms/1000)} of ${Math.round(max/1000)} s`,
 journal:'Step journal',
 receipts:'Commands',
 receipt:(index:number)=>`Command ${index}`,
 /** Exit line; the raw settlement value never shows. */
 exit:(code:number|null,confirmed:boolean,ms:number)=>confirmed&&code!==null?`Exit code ${code} · ${(ms/1000).toFixed(1)} s`:'Exit code unknown · not confirmed',
 output:'Output',noStdout:'No output recorded.',noStderr:'No error output recorded.',
 outputCapped:(shown:number,total:number)=>`Showing the last ${shown} of ${total} lines.`,
 copyOutput:'Copy full output',
 receiptsIncomplete:'Some commands aren’t shown here.',
 stopReason:'Why it stopped',
 summaryQuote:'ZER0’s summary',
 retire:'Review and close this command',
};

/** A8: empty coding chat (project, two grey lines, recent tasks). */
export const EMPTY_CODING_COPY={
 title:(project:string)=>project,
 lines:['ZER0 works on a draft copy of this project.','Nothing changes in your folder until you apply it.'] as const,
 recent:'Recent tasks',
};

/** A10: the route could not tell an explanation from a build. */
/** Also the controller's notice; W swaps it for the Explain / Build this chips. */
export const ROUTE_ASK_NOTICE='Do you want an explanation, or changes to a code project?';
export const AMBIGUITY_COPY={
 label:'Explain or build?',
 explain:'Explain',build:'Build this',
 explainPrefill:(request:string)=>`Explain, without changing any files: ${request}`,
 buildPrefill:(request:string)=>`Build this: ${request}`,
};

/**
 * WDE batch 3 (WDE-ZER0A-WORKSPACE-COPY-3.md, sha256 f770331f…, FINAL 17 Nov): hard-coded
 * ConversationWorkspace.tsx wording, byte-exact. No internal words on screen.
 */
/** Bytes as GB (the same 1024³ unit the Space limit field uses): "2 GB", "1.5 GB", "<0.1 GB". */
export const gb=(bytes:number)=>{if(typeof bytes!=='number'||!Number.isFinite(bytes)||bytes<0)return '–';const v=bytes/1024**3,r=Math.round(v*10)/10;return v>0&&r===0?'<0.1 GB':`${Number.isInteger(r)?r:r.toFixed(1)} GB`;};
export const WORKSPACE_COPY={
 /* :36 */ outcomeUnconfirmed:'ZER0 couldn’t confirm what happened. Refreshing won’t send anything again. Send a new message to try again.',
 startOver:'Start over · keep what’s here',
 /* :41 */ notAnswered:'No answer yet. Your message wasn’t sent again. Send it again to get an answer.',
 noCodingReply:'No reply was saved for this message.',
 responseStopped:'Response stopped.',
 /* :43 */ replyNotSaved:'This reply wasn’t saved · copy it before you leave',copyReply:'Copy reply',dismissReply:'Dismiss',
 /* :45 */ whichSource:'Which source should ZER0 use?',
 /* :46 */ whereWork:'Where should this chat work?',suggested:'Suggested · ',useIt:'Use it',notAllowed:'Not allowed',useZer0Folder:'Use the ZER0 folder',cancel:'Cancel',
 /* :65 */ useProject:'Use a project',chooseProject:'Choose a project…',
 /* :71/:78 */ draftStatusNA:'Draft status not available',
 /* :73 */ phases:{queued:'Preparing changes',preparing:'Preparing changes',generating:'Writing changes',applying:'Applying changes',testing:'Checking changes',needs_you:'Needs you',review_ready:'Draft ready',approved:'Ready to apply',merged:'Applied to your folder',failed:'Draft didn’t finish',cancelled:'Stopped',discarded:'Draft discarded',rejected:'Not applied'} as Record<string,string>,
 /* :77 */ savedToFolder:'Saved to your folder',saveFailed:'Save failed',saveUnconfirmed:'Save unconfirmed',draftReadyNotSaved:'Draft ready · not saved yet',
 /* :83 */ stepsUnavailable:'Steps for this message aren’t available. Refresh the chat to see what was saved.',
 /* :90 */ interrupted:'The task was interrupted. Its work is kept. Continue checks it again first.',
 /* :127 */ reviewNotes:'Review notes',notesOnDraft:'Notes on this draft',risk:(level:string)=>`Risk: ${level}.`,
 /* :128 */ noNotes:'No notes',
 /* :133 */ securityCheck:'Security check',
 /* :134 */ noProblems:'No problems found',sideBefore:'before',sideAfter:'after',atPointer:(pointer:string)=>`at ${pointer}`,
 /* :135 */ checkedFiles:(n:number)=>`Checked ${n} ${n===1?'file':'files'}.`,whatWasChecked:'What was checked',ruleRow:(rule:string,checked:number,skipped:number)=>`${rule}: ${checked} checked, ${skipped} skipped`,
 /* :147-:150 */ stopReview:'Stop review',review:'Review',reviewing:'Reviewing this draft…',reviewFailed:(error:string)=>`Review didn’t work: ${error}`,stopSecurity:'Stop security check',checkingSecurity:'Checking security…',stopping:'Stopping…',
 /* :157 */ result:'Result',
 /* :162 */ savedVersion:'Saved version',
 /* :181 */ attachFailed:'This file couldn’t be attached.',
 /* :194 */ folderSpace:'ZER0 folder space',folderFull:'The ZER0 folder is full',noFilesDeleted:'No files were deleted. Free up space or raise the limit, then send your message again.',
 using:(bytes:number)=>`Using ${gb(bytes)}.`,locationRow:(path:string,bytes:number)=>`${path} · ${gb(bytes)}`,unfinishedKept:'Unfinished folders kept:',spaceLimit:'Space limit (GB)',raiseLimit:'Raise limit',chooseFolder:'Choose a folder for this chat',reviewCurrentDraft:'Review current draft',
 /* :201 */ somethingWrong:'Something went wrong.',details:'Details',
 /* :203 */ savedWork:'Saved work',
 /* :206 (WDE 3b) */ restoredWork:'Restored work',restoredReadOnly:'Read only. Saved versions are restored. Changes that were never saved may be missing. Opening restored work starts a new chat in a new folder.',showRestored:'Show restored work',
 /* :207 (WDE 3b) */ restoredCounts:(restored:number,failed:number)=>`${restored} unfinished drafts restored · ${failed} couldn’t be restored.`,nothingRestored:'Nothing was restored.',
 externalNotRestored:(folders:readonly string[])=>`Folders outside ZER0 weren’t restored: ${folders.join(', ')}`,someNotRestored:'Some files weren’t restored. They can’t be opened from here.',
 allowFoldersIn:(parent:string,budgetBytes:number,maxFolders:number,floorBytes:number)=>`Allow ZER0 folders in ${parent} · up to ${gb(budgetBytes)} and ${maxFolders} folders · keeps at least ${gb(floorBytes)} free.`,allow:'Allow',
 restoredRow:(name:string)=>`${name} · restored · read only`,opensIn:(parent:string)=>`Opens in a new folder in ${parent}. You’ll review it before anything is applied.`,allowFoldersFirst:'Allow ZER0 folders first.',
 showFiles:'Show files',openInNewChat:'Open in a new chat',
 /* :209 (WDE 3c) */ restoredFiles:'Restored files',notCheckedHere:(label:string)=>`${label} · Not checked here. Earlier test results and approvals don’t carry over.`,checkWhatHappened:'Check what happened',
 /* :205-206 (WDE 3d) */ saveElsewhere:'Save elsewhere…',saveCopyTitle:'Save a new copy',saveCopyBody:'Creates a new chat and folder. The original files and approvals stay as they are. Review the copy before you apply it.',
};
