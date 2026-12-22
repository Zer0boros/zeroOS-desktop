// Source guards for the native pairing contract. The headless Swift fixtures use injected
// HTTP and authentication decisions in PairingTests.swift and PairingRecoveryTests.swift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const swift = read('native/zeroos/HostEntryClient.swift');
const pairOnce = swift.slice(swift.indexOf('private func pairOnce('), swift.indexOf('private func refuse('));

test('fix 10: one named renew margin tied to the browser 20 s minimum, below the 60 s server window', () => {
  const minimum = Number(/static let browserPairingMinimumMs:Double=([0-9_]+)/.exec(swift)?.[1].replace(/_/g, ''));
  assert.match(swift, /static let contentPairingRenewMarginMs:Double=browserPairingMinimumMs\+5_000/);
  const browser = /Math\.min\(prepared\.intentExpiresAt,prepared\.expiresAt\)-Date\.now\(\)<(\d+)\)/.exec(read('src/lib/zeroos/browserProof.ts'));
  assert.equal(minimum, Number(browser?.[1]), 'Swift minimum equals the browser check (browserProof.ts)');
  const window = Number(/this\.contentIntent=\{nonce:secret\(\),expiresAt:this\.now\(\)\+(\d+)/.exec(read('server/hostEntry.ts'))?.[1]);
  assert.ok(minimum + 5000 >= 25000 && minimum + 5000 < window, `${minimum + 5000} < ${window}`);
  const keep = swift.slice(swift.indexOf('func keepContentPairingOpen()'), swift.indexOf('func cancelPairing()'));
  assert.match(keep, /now\(\)<\$0\.expires-Self\.contentPairingRenewMarginMs/);
  assert.doesNotMatch(keep, /5_000/);
});

test('fix 9: a remembered admin key asks once while locked and only then unlocks (one Touch ID per controller run)', () => {
  const branch = pairOnce.slice(pairOnce.indexOf('if known && pair.binding.ceiling=="admin" && !sessionUnlocked {'), pairOnce.indexOf('else if knownResume {decision="approve"}'));
  assert.ok(branch.length > 0);
  assert.match(branch, /authenticate\(reason:Self\.unlockReason/);
  assert.doesNotMatch(branch,/unlockSession\(/);
  assert.match(branch, /if decision=="approve" && !live \{decision="cancel"\}/);
  function checkReceipt(body:string) {
    const submit=body.indexOf('let receipt=try await request("confirmation","POST"');
    const unlock=body.indexOf('unlockSession(');
    assert.ok(submit>0 && submit<unlock);
    assert.equal((body.match(/unlockSession\(/g)??[]).length,1);
    assert.ok(body.slice(0,submit).includes('let admin = decision=="approve" && pair.binding.ceiling=="admin"'));
    const checks=body.slice(submit,unlock);
    for(const value of [
      '!ended,current==generation,pairing==pairingGeneration,consequenceEnvironment.sessionAvailable',
      'now()<approvalDeadline,!Task.isCancelled','if admin {','lockAtStart==lockRevision,wasUnlocked==sessionUnlocked',
      'Set(receipt.keys)==["ok","ceiling","id","digest","decision","issued"]',
      'receipt["ceiling"] as? String=="admin"', 'receipt["id"] as? String==pair.id',
      'receipt["digest"] as? String==pair.digest', 'receipt["decision"] as? String==responseDecision',
      'let ok=receipt["ok"] as? NSNumber,CFGetTypeID(ok)==CFBooleanGetTypeID(),ok.boolValue',
      'let issued=receipt["issued"] as? NSNumber,CFGetTypeID(issued)==CFBooleanGetTypeID(),issued.boolValue',
      'else {pairingStatus=Self.deniedUnlockText;return}', 'if !wasUnlocked {'
    ])assert.ok(checks.includes(value),value);
  }
  checkReceipt(pairOnce);
  assert.throws(()=>checkReceipt('unlockSession()'+pairOnce));
  assert.throws(()=>checkReceipt(pairOnce.replace('issued.boolValue','true')));
  assert.throws(()=>checkReceipt(pairOnce.replace('pair.digest,receipt["decision"]','other,receipt["decision"]')));
});

test('fix 11: every deliberate refusal in pairOnce shows a reason; every refusal is logged', () => {
  const refusals = pairOnce.split('\n').filter(l => l.includes('try await refuse(pair'));
  assert.equal(refusals.length, 7);
  assert.equal(refusals.filter(l=>l.includes('pairing denied: interrupted sign-in')).length,1);
  assert.equal(refusals.filter(l=>!l.includes('pairing denied: interrupted sign-in')).length,6);
  assert.ok(pairOnce.includes('pairingStatus="Sign-in was interrupted. Open zeroOS to try again."'));
  assert.ok(pairOnce.includes('pairingStatus="ZER0 connection cancelled or expired. Reconnect to try again."'));
  for (const line of refusals) assert.match(line, /eventLog\.notice\("pairing denied: /, line.trim());
  assert.match(pairOnce, /if rememberingFailed \{if statusText==nil \{pairingStatus=Self\.pairingPausedText\}/);
  assert.match(pairOnce, /if decision != "approve" \{pairingStatus=pair\.binding\.ceiling=="admin" \? Self\.deniedUnlockText:Self\.deniedConfirmText/);
  assert.match(pairOnce, /else \{pairingStatus=Self\.deniedUnlockText;/);
});

test('fix 12: the event log carries no keys, tokens, ids, nonces, digests or secrets', () => {
  assert.match(swift, /private static let eventLog=Logger\(subsystem:"arpa\.home\.zeroos\.controller",category:"pairing"\)/);
  const calls = [...swift.matchAll(/eventLog\.(?:notice|info|debug|error|fault|log)\(([^\n]*?)\)(?:;|\n|\})/g)].map(m => m[1]);
  assert.ok(calls.length >= 8, String(calls.length));
  for (const call of calls) {
    const interpolations = [...call.matchAll(/\\\(([^)]*\)?[^)]*)\)/g)].map(m => m[1]);
    for (const value of interpolations) {
      assert.doesNotMatch(value, /publicKey|token|nonce|digest|secret|sessionId|entryHash|\.id\b|key\b|tag\b/i, value);
      assert.match(value, /privacy:\.public/, value);
    }
  }
  assert.doesNotMatch(swift, /\bNSLog\(|\bprint\(/, 'no unstructured logging');
});

// 4a (the lead's call (AppArchitect) 10:25 CET): after the automatic renew a new ZER0 may carry the current or the ONE
// immediately previous Pair ZER0 nonce, each only before its own server expiry. Behaviour: PairingTests.swift (Mac round).
const body = (start: string, end: string) => { const a = swift.indexOf(start), b = swift.indexOf(end, a + start.length); assert.ok(a >= 0 && b > a, start); return swift.slice(a, b); };

test('4a: exactly one previous-nonce slot, matched only before its own expiry; deliberate uses it', () => {
  assert.equal((swift.match(/previousContentIntent:/g) ?? []).length, 1, 'one declaration');
  assert.match(swift, /private var previousContentIntent:\(nonce:String,expires:Double\)\?\n/, 'a single optional tuple, not a collection');
  assert.doesNotMatch(swift, /previousContentIntents|\[\(nonce:String,expires:Double\)\]/);
  const accepts = body('private func matchingContentIntent(', '\n    }\n');
  assert.match(accepts, /if let previous=previousContentIntent,now\(\)>=previous\.expires \{previousContentIntent=nil\}/, 'expired previous is cleared');
  assert.match(accepts, /return \[contentIntent,previousContentIntent\]\.compactMap\{\$0\}\.first\{\$0\.nonce==nonce && now\(\)<\$0\.expires\}/, 'each intent only before its own expiry');
  assert.match(accepts, /guard let nonce else\{return nil\}/);
  assert.match(pairOnce, /let intent=matchingContentIntent\(pair\.intent\)\n\s*let deliberate=pair\.binding\.ceiling=="admin" \|\| intent != nil/);
});

test('4a: the previous slot is cleared on cancel, deny (one-shot), lock, session loss, Identity OFF and close', () => {
  assert.match(swift, /private func clearContentIntent\(\) \{contentIntent=nil;previousContentIntent=nil;interruptedComparison=nil\}/);
  const lock = body('func lockSession()', '\n    }');
  assert.match(lock, /clearContentIntent\(\)/, 'lock');
  assert.match(lock, /adminSubmission\?\.task\.cancel\(\)\s+guard sessionUnlocked else/, 'cancel first login before the unlocked-only cleanup');
  assert.match(body('func cancelPairing()', '\n    }'), /clearContentIntent\(\)/, 'cancel (and forget, which calls cancelPairing)');
  assert.match(body('func close()', '\n'), /clearContentIntent\(\)/, 'close');
  assert.match(body('if !environment.sessionAvailable {', '\n        }'), /pairingGeneration\+=1;clearContentIntent\(\)/, 'session loss');
  assert.match(swift, /row\["state"\] as\? String=="disabled" \{pairingEnabled=false;clearContentIntent\(\)\}/, 'Identity OFF');
  assert.match(pairOnce, /guard deliberate else\{[^\n]*\}\n\s*if resumedDeadline==nil \{clearContentIntent\(\)\}/, 'consumed before the prompt, so a deny or cancel leaves neither nonce');
  assert.equal((swift.match(/(?<![A-Za-z])contentIntent=nil/g) ?? []).length, 2, 'bare clears only in clearContentIntent and the renew hand-over');
});

test('4a: a renew moves only a live current intent into the slot and never extends any expiry', () => {
  const begin = body('func beginContentPairing(', 'func keepContentPairingOpen()');
  assert.match(begin, /if let live=contentIntent,now\(\)<live\.expires \{previousContentIntent=live\}\n\s*contentIntent=nil\n\s*let pairing=pairingGeneration\n\s*let row=try await request\("pair-content"/);
  const writes = [...swift.matchAll(/previousContentIntent=([^;}\n]*)/g)].map(m => m[1].trim());
  assert.deepEqual(writes.sort(), ['live', 'nil', 'nil'].sort(), writes.join(' | '));
  const intents = [...swift.matchAll(/(?<![A-Za-z])contentIntent=([^;}\n]*)/g)].map(m => m[1].trim());
  assert.deepEqual(intents.sort(), ['(nonce,expires)', 'nil', 'nil'].sort(), intents.join(' | '));
  assert.doesNotMatch(swift, /expires(?:At)?\s*[+]=|\.expires\+|expires:now\(\)/, 'no client-side extension');
  assert.match(begin, /let expires=row\["expiresAt"\] as\? Double,expires>now\(\),expires<=now\(\)\+60_000/, 'server expiry only, bounded');
});

test('Forget distinguishes a saved server sign-out from unconfirmed local removal',()=>{
 const forget = body('func forget() async throws', '\n    }');
 assert.match(swift, /savedForgetText="zeroOS saved the sign-out for paired browsers and ZER0\."/);
 assert.match(forget, /revoked \? Self.savedForgetText/);
 assert.match(forget, /if removed && \(revoked \|\| disabled\)/);
 assert.match(forget, /Forget incomplete.*Retry Forget/);
});

test('native capacity replacement requires the automatic intent, confirmed issuance and exact saved key',()=>{
 const automatic=body('func keepContentPairingOpen()', 'func cancelPairing()');
 assert.match(automatic,/sessionUnlocked.*\n\s*try\? await beginContentPairing\(\)/);
 assert.match(pairOnce,/replacement = !pair\.reauthorize && !known && intent != nil \? oldest:nil/);
 assert.ok(pairOnce.includes('if decision=="approve" && pair.reauthorize {responseDecision="approve-bound"}'));
 assert.ok(pairOnce.includes('let waitsForIssuance=responseDecision=="approve-fresh-replace" || responseDecision=="approve-bound"'));
 const capacity=pairOnce.indexOf('guard known || occupied.count<4 || replacement != nil');
 assert.ok(capacity>=0 && capacity<pairOnce.indexOf('alert.beginSheetModal(') && capacity<pairOnce.indexOf('await compare('));
 assert.match(pairOnce,/receipt\["ok"\].*decision=="approve".*pairing==pairingGeneration.*now\(\)<approvalDeadline/);
 assert.match(pairOnce,/guard Set\(receipt.keys\)==\["ok","issued"\],receipt\["issued"\] as\? Bool==true else\{pairingStatus=Self\.replacementUnfinishedText;return\}/);
 assert.match(pairOnce,/remembered\.remember\(pair\.binding,replacing:replacement\)/);
 // 206 fix 6: the replace decision carries the exact oldest key the prompt named, so zeroOS removes that one.
 assert.match(pairOnce,/if waitsForIssuance,let replacement \{body\["replaces"\]=replacement\.publicKey\}/);
 assert.match(pairOnce,/request\("confirmation","POST",body:body,timeout:waitsForIssuance \? timeout\+5:timeout\)/);
 assert.match(pairOnce,/consequenceEnvironment\.sessionAvailable,waitsForIssuance \|\| now\(\)<approvalDeadline,!Task\.isCancelled/);
 assert.match(swift,/static let replacementUnfinishedText="The new ZER0 pairing did not finish\. Follow the message in ZER0, then approve again here\."/);
 const keys=read('native/zeroos/RememberedKeys.swift');
 assert.match(keys,/occupied\.allSatisfy\(\{\$0\.ceiling=="content" && \$0\.storeId==binding\.storeId && \$0\.epoch==binding\.epoch/);
 assert.match(keys,/oldestCurrentContentKey\(for:binding,in:occupied\)==expectedOldest/);
});

// 206 fix 6: ZER0 "Clear client pairing" asks zeroOS to end this pairing (freeing its place) before it clears the
// key, says plainly when zeroOS did not confirm, and still clears locally.
test('ZER0 Clear client pairing ends the pairing on zeroOS first, then clears the key',()=>{
 const host=read('native/zer0/WindowHost.swift');
 const clear=host.slice(host.indexOf('@objc private func clearClientPairing()'),host.indexOf('private var lastPairingNotice'));
 assert.ok(clear.length>0);
 const ended=clear.indexOf('await self.endServerPairing()'),cleared=clear.indexOf('pairingKey.clear()');
 assert.ok(ended>0&&cleared>ended,'the server step runs before the key is cleared');
 assert.match(clear,/if ended=="failed"/);
 assert.match(host,/callAsyncJavaScript\("return await \(typeof window\.zer0EndPairing==='function' \? window\.zer0EndPairing\(\) : 'not-connected'\);"/);
 assert.match(host,/in:nil,contentWorld:\.page/);
 assert.doesNotMatch(clear,/For server revocation use Forget/);
});

test('a ZER0 comparison can end without a click while controller polling waits', () => {
  const start = pairOnce.indexOf('if pair.reauthorize && pairConfirmation == nil');
  const end = pairOnce.indexOf('let reason=pair.binding.ceiling', start);
  assert.ok(start >= 0 && end > start);
  const comparison = pairOnce.slice(start, end);
  assert.doesNotMatch(comparison, /\.runModal\(/, 'a synchronous alert cannot follow cancellation or expiry');
  assert.match(comparison, /\.beginSheetModal\(/);
});
