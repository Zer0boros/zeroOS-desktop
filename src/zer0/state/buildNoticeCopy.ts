/** B16 reload (CR LOW-2, R-SIMPLECOPY): the controller's generic action notices, plain and short.
 * Replaces "<action> request confirmed by Coding." and "Action outcome not confirmed. Reconcile backend status; this
 * action will not be resent automatically." Behaviour is unchanged: an unknown outcome is still never resent. */
export const BUILD_NOTICE_COPY={
 done:'Done.',
 unknown:(folder:string)=>`This may not have finished. Check ${folder} before trying again.`,
 /** B2: a background long-poll failed (dropped, timed out or refused). One fixed line, never server text; clears on the next good read. */
 updates:"Build updates aren't working. Contact your Admin.",
 /** B2 r2 (Design): the view may be behind the server; the long-poll keeps trying (no Refresh button). Replaced by `updates`, never shown with it. */
 staleBuild:'This may be out of date. Wait for it to update before acting.',
 staleDraft:'This draft may be out of date. Wait for it to update before using these controls.',
 staleLocation:'This draft may be out of date. Wait for it to update before changing location.',
} as const;
