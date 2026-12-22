/**
 * zer0a-gates on-screen strings (A6 failure card, A7 Review panel + "Approve for me",
 * A9 where-it's-working line, Save elsewhere source line). ONE module; tests read from here.
 *
 * Status per key:
 *  - FINAL: WordingDocsEngineer, /workspace/zeroos-g9/WDE-ZER0A-COPY-FINAL.md (sha256 a4de0c71…),
 *    section "A9 / A7 / A6", final per the Owner t835u (19:58 CET). Applied exactly.
 *  - FINAL batch 2: /workspace/zeroos-g9/WDE-ZER0A-GATES-COPY-2.md (sha256 914b3cf4…), 17 Nov 05:30 CET.
 *  Every key is FINAL now (PLACEHOLDER_KEYS is empty). New stop codes go to WDE batch 3. No device names, never "Studio".
 */
const plural=(n:number,one:string,many:string)=>`${n} ${n===1?one:many}`;
export const GATES_COPY={
 // ---- A7 Review panel ----
 panelLabel:'Review',                                   // FINAL
 tabChanges:'Changes',                                  // existing tab word
 tabTests:'Tests',                                      // existing tab word
 closePanel:'Close Review',                             // FINAL
 loadingChanges:'Loading changes…',                     // FINAL
 changesUnavailable:'Changes couldn\u2019t be loaded.',       // FINAL
 readChangesAgain:'Try again',                 // FINAL
 noChanges:'No files were changed.',            // FINAL
 notReadyYet:'Changes show here when the draft is ready.', // FINAL
 reviewFirst:'Review each file below to continue.',    // FINAL
 reviewedAll:'You\u2019ve seen every changed file.',                // FINAL
 approve:'Approve changes',                             // FINAL (visible Review step, switch off)
 includeFile:(path:string)=>`Include ${path} in Apply`,
 approveSelected:(count:number)=>`Approve ${count} selected ${count===1?'file':'files'}`,
 selectAtLeastOne:'Select at least one file to approve.',
 wholeCandidateReview:'Approve all changed files together.',
 reactCheckScope:(changes:readonly string[]|undefined)=>[
  changes?.length ? `This draft changes check inputs (${changes.join(', ')}). The results depend on those edits.` : '',
  'Passing checks cover only the TypeScript compilation and the cases in the project test. Compare the behavior with your request.',
 ].filter(Boolean).join(' '),
 checksBeforeSelection:'Checks ran on the full draft before file selection.',
 selectionStale:'The draft changed. Open View changes and select the files again.',
 selectionUnconfirmed:'ZER0 could not confirm which files were approved.',
 reviewUnconfirmed:'Approval not confirmed',
 /** FINAL: one word for one wait; shown while approve AND while merge are in flight. */
 applying:'Applying…',
 applyFiles:(n:number)=>`Apply ${plural(n,'file','files')}`,                     // FINAL (confirm table)
 confirmApply:(n:number,folder:string)=>`Apply ${plural(n,'file','files')} to ${folder}?`, // FINAL
 confirmDeletions:(n:number)=>`${plural(n,'file','files')} will be deleted.`,  // FINAL
 confirmCancel:'Cancel',                                // FINAL
 confirmGo:'Apply',                                     // FINAL
 approvedState:'Approved · ready to apply',             // FINAL
 applied:'Applied',                                     // FINAL ("Applied · Show in Finder")
 showInFinder:'Show in Finder',                         // FINAL
 appliedSummary:(n:number,folder:string,deleted:number)=>`Wrote ${plural(n,'file','files')} to ${folder}${deleted?` · ${plural(deleted,'file','files')} deleted`:''}.`, // FINAL
 filesUnconfirmed:'Applied. ZER0 couldn\u2019t check the files afterward.', // FINAL (result read failed or timed out; apply outcome unchanged)
 unconfirmedTitle:'Apply not confirmed',                // FINAL
 unconfirmedBody:(folder:string)=>`ZER0 couldn\u2019t confirm the files were written, and it won\u2019t try again by itself. Check ${folder} to see what changed.`, // FINAL
 refused:(reason:string)=>`Not applied: ${reason}`,     // FINAL
 digestChanged:'The draft changed while it was being applied, so ZER0 stopped. Review the new changes.', // FINAL
 autoWaiting:'Approve for me is on. ZER0 will apply this draft when it\u2019s ready.', // FINAL
 readOnly:'Read-only · this draft can\u2019t be applied.',  // FINAL
 openFileInReview:(path:string)=>`Show changes to ${path}`, // FINAL (VoiceOver label)
 fileNotInDraft:(path:string)=>`${path} wasn\u2019t changed in this draft.`, // FINAL
 details:'Details',                                     // existing word
 digestLabel:'Draft version',                             // FINAL
 folderFallback:'your folder',                          // FINAL
 // ---- A7 "Approve for me" switch (panel header + Settings) ----
 approveForMe:'Approve for me',                         // FINAL
 approveForMeHelp:'ZER0 applies finished changes to your folder without asking. You can still review them.', // FINAL
 switchOn:'On',switchOff:'Off',                         // FINAL (state words for the switch)
 // ---- A6 failure card ----
 failureLabel:'Why it stopped',                         // FINAL
 tryAgainWithError:'Ask ZER0 to fix it',
 reviewDraftAnyway:'Review the draft anyway',           // FINAL
 discard:'Discard draft',                               // FINAL
 continueTask:'Continue',                               // FINAL
 /** B11 Design ACCEPT: button uses server defaultSteps (never hard-coded 20). */
 continueWithMoreSteps:(n:number)=>`Continue with ${n} more steps`,
 /** B11 Design ACCEPT: one in-app confirm question. */
 continueWithMoreStepsConfirm:(n:number)=>`Continue with ${n} more steps?`,
 /** B11 Design ACCEPT / R-SIMPLECOPY Admin one-liner. */
 continueWithMoreStepsError:"Continue isn't working. Contact your Admin.",
 repairPrompt:(reason:string)=>`Repair the current draft. ${reason} Keep the original requirements and rerun the supported checks after making changes.`,
 /** memory and unknown are not here: they keep the pinned buildFailureSummary sentences (failureModel EXISTING_SENTENCE). */
 reasons:{
  final_checks:'The final checks failed.',
  cancelled:'The task was stopped.',
  protocol_invalid:'The model replied in a way ZER0 couldn\u2019t use.',
  step_budget:'The task reached its step limit.',
  time_budget:'The task reached its time limit.',
  token_budget:'The task reached its token limit.',
  context_limit:'The task grew too large for the model to read.',
  provider_unconfirmed:'ZER0 couldn\u2019t confirm the model\u2019s answer.',
  execution_failed:'A step failed, so the task stopped.',
  inference_timeout:'The model step reached its time limit.',
  interrupted:'The task was interrupted before it finished.',
  repeated_refusal:'Test commands were refused several times, so the task stopped.',
  tests_no_progress:'The tests kept failing without progress, so the task stopped.',
  file_limit:'The task tried to change more files than allowed.',            // FINAL batch 3
  instructions_too_large:'Project instructions aren\u2019t working. Contact your Admin.',
  run_failed:'A command failed, so the task stopped.',                       // FINAL batch 3
 } as Record<string,string>,
 // ---- A9 where-it's-working ----
 consentLabel:'Where ZER0 is working',                  // FINAL (region label)
 workingIn:(path:string)=>`Working in ${path}`,         // FINAL (full path in the tooltip)
 change:'Change',                                       // FINAL
 // WDE WORKSPACE-COPY-3 (f770331f): our base has no timelineCopy.WORKSPACE_COPY; same wording here.
 chooseFolderForChat:'Choose a folder for this chat',
 chooseFolder:'Choose a folder…',                       // FINAL
 limit:(gb:string)=>`Limit: ${gb} GB`,                  // FINAL
 limitChangeLabel:'Change the space limit',             // FINAL (VoiceOver label)
 changeFolderLabel:'Change where ZER0 works',           // FINAL (VoiceOver label)
 cancel:'Cancel',                                       // existing word
 startingIn:'Starting…',                                // FINAL
 start:'Start',                                         // FINAL (only when the parent is a home/volume root, or after Change)
 // LightFolderConsent hidden limits panel (WDE batch 2). Values are the existing 1024^3 units, labelled GB like "Limit: 2 GB".
 spaceLimitField:'Space limit (GB)',
 keepsFree:(gb:string,folders:number)=>`Keeps at least ${gb} GB free · up to ${folders} folders.`,
 backupNote:'Backups include checked projects and drafts that can be saved. Some failed drafts and folders outside ZER0 aren\u2019t backed up.',
 keepFreeField:'Keep this much free (GB)',
 folderLimitField:'Folder limit',
 otherPlaceNote:'To use another place, enter a folder that already exists. Check location reads its space limits and creates nothing.',
 folderField:'Folder',
 folderPlaceholder:'Full folder path',
 checkLocation:'Check location',
 checkFailed:'Couldn\u2019t check this folder.',
 // Composer Permissions popover (replaces the removed automatic-saving paragraphs). FINAL batch 3.
 permissionsReviewTitle:'How ZER0 applies changes',
 permissionsReviewBody:'ZER0 waits for you to review and apply changes, unless Approve for me is on. New folders in your usual location are created without asking. Approve for me never gives ZER0 more access or approves unsafe commands.',
 // ---- Save elsewhere ----
 saveSource:(name:string)=>`Saved from ${name}`,          // FINAL
 saveSourceTask:'Source task',                          // FINAL (Details only)
} as const;
/** Keys still waiting for WDE. Batch 2 emptied it; these are new since (batch 3). */
export const PLACEHOLDER_KEYS:readonly string[]=[];
