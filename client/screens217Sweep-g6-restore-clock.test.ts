// 217 Mac/device copy sweep, group g6-restore-clock. Pins the new plain copy and checks it has no Mac/macOS/device words.
// Source copy is read from the real files; exported copy is also checked through the real modules where it is exported.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read=(p:string)=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const BANNED=/\bMac\b|\bmacOS\b|\b[Dd]evices?\b/;
const EDITS: [string,string,string][] = [
  ["src/components/zeroos/PurgeClockNotice.tsx","'Confirm the Mac clock before","'Confirm the clock on this computer before"],
  ["src/components/zeroos/PurgeClockNotice.tsx","Review current Mac time</Button>","Review current time</Button>"],
  ["src/components/zeroos/PurgeClockNotice.tsx","<DialogTitle>Review the Mac clock</DialogTitle>","<DialogTitle>Review the clock</DialogTitle>"],
  ["src/lib/zeroos/restoreGuidance.ts","'Confirm the Mac clock in Recently Deleted","'Confirm the computer clock in Recently Deleted"],
  ["src/lib/zeroos/restoreGuidance.ts","because the Mac clock hasn’t","because the clock on this computer hasn’t"],
  ["src/lib/zeroos/restoreGuidance.ts","choose Review current Mac time and confirm it on the Mac,","choose Review current time and confirm it on this computer,"],
  ["src/lib/zeroos/restoreGuidance.ts","Only the Mac admin can confirm it","Only the Admin can confirm it"],
  ["src/lib/zeroos/restoreGuidance.ts","The Mac admin can confirm it","The Admin can confirm it"],
  ["src/lib/zeroos/restoreGuidance.ts","Review current Mac time, while","Review current time, while"],
];
test('g6-restore-clock: new copy is present', () => {
  const missing = EDITS.filter(([f,_o,nw]) => !read(f).includes(nw)).map(([f,_o,nw]) => f+': '+nw);
  assert.deepEqual(missing, [], 'new copy missing');
});
test('g6-restore-clock: old Mac/device copy is gone', () => {
  const left = EDITS.filter(([f,o]) => read(f).includes(o)).map(([f,o]) => f+': '+o);
  assert.deepEqual(left, [], 'old copy still present');
});
test('g6-restore-clock: new copy has no Mac, macOS or device words', () => {
  for (const [f,_o,nw] of EDITS) assert.doesNotMatch(nw, BANNED, f+': '+nw);
});

// Restore-clock pair: RESTORE_CLOCK_REFUSAL must be byte-identical to the server refusal in server/purgeClock.ts requireTime.
// DE tip f634ddc changed purgeClock.ts:87 to the string below. Our branch does not include DE's change, so the
// server-file check only passes once DE f634ddc is merged.
const DE_PURGE_CLOCK_87 = 'Confirm the computer clock in Recently Deleted before deciding recovery expiry.';
test('restore clock pair: RESTORE_CLOCK_REFUSAL equals the DE f634ddc purgeClock.ts:87 string', async () => {
  const { RESTORE_CLOCK_REFUSAL } = await import('../src/lib/zeroos/restoreGuidance.js');
  assert.equal(RESTORE_CLOCK_REFUSAL, DE_PURGE_CLOCK_87);
  assert.doesNotMatch(RESTORE_CLOCK_REFUSAL, /\bMac\b/);
});
test('restore clock pair: server purgeClock.ts requireTime refusal equals RESTORE_CLOCK_REFUSAL', async () => {
  const { RESTORE_CLOCK_REFUSAL } = await import('../src/lib/zeroos/restoreGuidance.js');
  const src = read('server/purgeClock.ts');
  const line = src.split('\n').find(l => l.includes('async requireTime('));
  assert.ok(line, 'requireTime not found');
  const m = /throw new Error\('([^']*)'\)/.exec(line!);
  assert.ok(m, 'requireTime refusal not found');
  assert.equal(m![1], RESTORE_CLOCK_REFUSAL);
});
test('restore clock pair: clients compare the server refusal to the constant', () => {
  assert.ok(read('src/lib/zeroos/restoreGuidance.ts').includes('message === RESTORE_CLOCK_REFUSAL'));
  assert.ok(read('src/components/zeroos/workspace.tsx').includes('refused === RESTORE_CLOCK_REFUSAL'));
  assert.ok(read('src/components/zeroos/RecentlyDeletedView.tsx').includes('refused === RESTORE_CLOCK_REFUSAL'));
});

