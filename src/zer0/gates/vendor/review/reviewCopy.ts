// VENDORED verbatim from /workspace/zer0a-review (branch zer0a-review) src/zer0/review/reviewCopy.ts @ 913d438. Do not edit; deleted at the swap (see ../../reviewAdapter.ts).
/**
 * Every visible string of the zer0a-review lane (A4 diff, A5 ending card) lives
 * here, so WordingDocsEngineer can replace the copy in one place. Placeholder
 * wording follows plan v3 §2 (A4, A5) and §3a row 5.
 */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const REVIEW_COPY = {
  status: {
    A: {letter: 'A', word: 'Added'},
    M: {letter: 'M', word: 'Modified'},
    D: {letter: 'D', word: 'Deleted'},
  },
  counts: (added: number, removed: number) => `${plural(added, 'line')} added, ${plural(removed, 'line')} removed`,
  wholeFile: (oldLines: number, newLines: number) => `Whole file · ${plural(oldLines, 'line')} before, ${plural(newLines, 'line')} after`,
  line: {added: 'added', removed: 'removed', context: 'unchanged'},
  lineLabel: (kind: 'added' | 'removed' | 'unchanged', text: string) => `${kind}: ${text.trim() ? text : 'blank line'}`,
  noNewline: 'No newline at end of file',
  skipped: (n: number) => `${plural(n, 'unchanged line')}`,
  rewritten: 'Rewritten',
  rewrittenDetail: 'Most of this file changed. Show the changes',
  binary: 'Binary file · not shown',
  tooLarge: 'Too large to show',
  tooLargeDetail: {chars: 'This file is over the size limit for showing changes.', lines: 'This file has too many lines to show changes.', edits: 'This file has too many separate changes to show.'},
  identical: 'Contents unchanged',
  modeChanged: (oldMode: string, newMode: string) => `File mode ${oldMode} → ${newMode}`,
  lineEndings: (from: string, to: string) => `Line endings ${from} → ${to}`,
  deletedCollapsed: 'Show deleted lines',
  moreLines: (n: number) => `Show ${plural(n, 'more line')}`,
  emptyFile: 'Empty file',
  notAvailable: 'Content not available',
  notAvailableDetail: 'The changes for this file could not be read here. Nothing was retried automatically.',
  loadingFile: 'Loading the changes for this file',
  diffRegion: (path: string) => `Changes in ${path}`,

  ending: {
    region: 'Result',
    state: {
      review_ready: (files: number | null) => files === null ? 'Ready to review' : `Ready to review · ${plural(files, 'file')}`,
      approved: (files: number | null) => files === null ? 'Approved · ready to apply' : `Approved · ${plural(files, 'file')} ready to apply`,
      merged: (files: number | null) => files === null ? 'Applied' : `Applied · ${plural(files, 'file')}`,
      saved: (files: number | null) => files === null ? 'Saved' : `Saved · ${plural(files, 'file')}`,
      failed: () => 'Didn’t finish',
      cancelled: () => 'Stopped',
      discarded: () => 'Discarded',
      rejected: () => 'Not applied',
      saveUnknown: () => 'Save unconfirmed',
      saveFailed: () => 'Save failed',
    },
    /** One-line reasons from the recorded stop reason (server/codingBuild.ts REASONS). */
    stopReasons: {
      cancelled: 'You stopped this run before it finished.',
      protocol_invalid: 'The model returned an action ZER0 could not use.',
      step_budget: 'It reached the step limit.',
      time_budget: 'It reached the time limit.',
      token_budget: 'It reached the token limit.',
      context_limit: 'The work grew past what the model can read at once.',
      provider_unconfirmed: 'The model’s result could not be confirmed.',
      execution_failed: 'A step could not be run.',
    } as Record<string, string>,
    stoppedFallback: 'This run was stopped before it finished.',
    verify: {
      pending: 'Checking the result files',
      unconfirmed: 'Result files unconfirmed',
      timedOut: 'Couldn’t confirm the result files',
      timedOutDetail: 'Nothing was retried automatically.',
      /** Set on state.resultTimedOut when a result read timed out (BuildController.loadResult). */
      resultReadTimedOut: 'Couldn’t confirm the result files · Nothing was retried automatically.',
    },
    summaryLabel: 'ZER0 said',
    summaryNote: 'In ZER0’s words; the checks below are recorded facts.',
    filesLabel: 'Changed files',
    rowsRegion: 'Checks, tests and trying it',
    deletes: (n: number) => `deletes ${plural(n, 'file')}`,
    openFile: (path: string) => `Show changes in ${path}`,
    countsPending: 'counts after Review',
    rows: {
      checks: 'Checks',
      tests: 'Tests',
      triedIt: 'Tried it',
      checksNone: 'none recorded',
      checksPassed: (n: number) => `${n} passed`,
      checksFailed: (failed: number, total: number) => `${failed} of ${total} failed`,
      testsNone: 'none run',
      testsFailed: (n: number) => `${n} failed`,
      testsFinished: 'finished, no results',
      testsPartial: 'some receipts not loaded',
      triedItNotRun: 'not run',
    },
    symbols: {unconfirmed: {mark: '?', word: 'Unconfirmed'}, passed: {mark: '✓', word: 'Passed'}, failed: {mark: '✕', word: 'Failed'}, finished: {mark: '–', word: 'Finished'}, none: {mark: '○', word: 'Not run'}},
    review: 'Review and apply',
    apply: (n: number) => `Apply ${plural(n, 'file')}`,
    askForChange: 'Ask for a change',
    showInFinder: 'Show in Finder',
    copyPath: 'Copy path',
  },
} as const;
