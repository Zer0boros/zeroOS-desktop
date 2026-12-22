/**
 * SWAP POINT for HealthSyncExpert's zer0a-review lane (A4 diff, A5 ending card).
 * Every gates file imports diff code ONLY from here. Names and types are HSE's exactly.
 *
 * At integration (zer0a-review merged), change the two './vendor/review/' paths below to
 * '../review/' and delete ./vendor/review/ (verbatim copies of HSE's lineDiff.ts,
 * FileDiffCard.tsx, reviewCopy.ts and review.css @ 913d438), plus the vendored @import in
 * styles.css. Nothing else changes.
 */
// B13 (L16): the swap. Both paths point at the merged review lane (src/zer0/review), whose
// lineDiff.ts is byte-identical to the vendored copy apart from the header line. The
// vendored folder and its styles.css @import are left in place for Coord to delete.
export * from '../review/lineDiff';
export {FileDiffCard,FileChangeView,DiffStatusBadge,DiffCounts,type FileDiffCardProps,type DiffCommentsControl} from '../review/FileDiffCard';
import {diffCandidateReview,type CandidateFileDiff} from '../review/lineDiff';
import type {BuildState} from '../state/buildController';
/** Same as HSE's EndingCard `OpenReviewTarget`. */
export type OpenReviewTarget={path?:string};
/**
 * The `diffs` prop for HSE's EndingCard: diffCandidateReview(state.diff) only once every
 * page is loaded and parses cleanly (same rule as HSE's endingDiffs); otherwise null.
 */
export function reviewCardDiffs(state:Pick<BuildState,'diff'|'diffCursor'|'diffLoading'|'stale'>):readonly CandidateFileDiff[]|null{
 if(!state.diff||state.diffCursor||state.diffLoading||state.stale)return null;
 const parsed=diffCandidateReview(state.diff);
 return parsed.complete?parsed.files:null;
}
