/**
 * B20 "Check my folder" (after an Apply whose outcome is unknown).
 * Design ACCEPTed (8e6f1103 + r2): every string is FINAL and pinned. Plain words; no server text is ever shown.
 */
export const FOLDER_CHECK_COPY={
 check:'Check my folder',                                                                  // FINAL (button)
 checking:'Checking your folder…',                                                         // FINAL (button while it runs)
 checkHelp:'Compares your folder with the approved changes. It doesn’t change anything.',  // FINAL
 appliedConfirmed:'Applied. Your folder has all the approved changes.',                    // FINAL (applied-confirmed)
 notApplied:'Not applied. Your folder has none of the approved changes.',                  // FINAL (not-applied)
 partlyApplied:'Partly applied. Only some of the approved changes are in your folder.',    // FINAL (partly-applied)
 changedOutside:'Your folder was changed outside this task.',                              // FINAL (changed-outside)
 fileApplied:'applied',                                                                    // FINAL (per file: approved)
 fileNotApplied:'not applied',                                                             // FINAL (per file: base)
 fileOther:'changed outside this task',                                                    // FINAL (per file: reason content)
 fileUnchecked:"couldn't be checked",                                                      // FINAL (per file: symlink, not-a-file, too-large, unreadable, any other reason)
 filesLabel:'Files in this draft',                                                         // FINAL (list label)
 outsideChanged:'Other files that changed',                                                // FINAL (outside paths heading)
 more:(n:number)=>`and ${n} more`,                                                         // FINAL (capped lists)
 outsideNotChecked:{
  headMoved:'Your folder is on a different version, so only the files in this draft were checked.', // FINAL (muted)
  rest:'The rest of your folder couldn’t be compared, so only the files in this draft were checked.', // FINAL (muted)
  generic:'Only the files in this draft were checked.',                                    // FINAL (muted; any other reason)
 },
 failed:"Folder check isn't working. Contact your Admin.",                                 // FINAL (R-SIMPLECOPY; any failure)
} as const;
