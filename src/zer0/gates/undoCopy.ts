/**
 * B16 Undo Apply on-screen strings. Final copy per Design Reviewer r2 (ACCEPT of 5988c0c0 with tweaks), with the
 * refusal line per CR MED-1 / R-SIMPLECOPY (r3): a fixed line, never server text;
 * not in gatesCopy.ts (that module stays the WDE-FINAL set). No device names, never "Studio". Errors stay one short line.
 */
export const UNDO_COPY={
 undo:'Undo',                                             // Codex pass (fix b69188): one on-screen name, same word as CODEX_COPY.card.undo
 confirmUndo:(folder:string)=>`Undo this Apply in ${folder}?`,
 confirmUndoBody:'Files go back to how they were before it. If the folder has changed since, nothing is undone.',
 confirmCancel:'Cancel',
 confirmGo:'Undo',                                        // confirm action (primary/danger)
 undoing:'Undoing\u2026',
 undone:'Apply undone',                                   // replaces "✓ Applied" on the status row
 /** Every server refusal after a confirmed click (4xx, incl. 403 and 409 already undone). R-SIMPLECOPY: no server text; same words as the server's UNDO_FAILED_COPY. Not used for a not-enabled press. */
 refused:"Undo isn't working. Contact your Admin.",
 /** A press while disconnected (!online, or stale after going offline). Approved Nov 16 wording. */
 offline:'Connect to zeroOS before undoing.',
 /** A press while busy, uncertain, loading, or another action is running (advisory or security pending). Approved Nov 16 wording. */
 busy:'You can undo when the current action is done.',
 unknown:(folder:string)=>`Undo may not have finished. Check ${folder} before trying again.`,
 stale:'This Apply has changed, so nothing was undone.',
 // B16 reload: a half-finished Undo (server undo.state 'undo-incomplete'); Resume/Abandon show only then.
 incomplete:(folder:string)=>`Undo didn't finish in ${folder}.`,  // replaces "✓ Applied" on the status row
 resume:'Resume undo',                                    // status-row control (secondary)
 abandon:'Abandon undo',                                  // status-row control (secondary)
 confirmResume:(folder:string)=>`Finish undoing this Apply in ${folder}?`,
 confirmResumeBody:'Files go back to how they were before it. If the folder has changed since, nothing is touched.',
 confirmResumeGo:'Resume undo',
 resuming:'Resuming…',
 confirmAbandon:(folder:string)=>`Abandon this Undo in ${folder}?`,
 confirmAbandonBody:"Files stay as they are now, and this Apply can't be undone again.",
 confirmAbandonGo:'Abandon',
 abandoning:'Abandoning…',
 abandoned:'Undo abandoned. Files stay as they are now.',  // replaces "✓ Applied" on the status row
} as const;
