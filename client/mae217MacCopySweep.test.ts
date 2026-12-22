// MAE-217 Mac/device copy sweep, red step. Design Reviewer ruling 17 Dec: "this Mac" becomes "this computer";
// "Mac admin" becomes "Admin"; "macOS" only when naming the OS itself. This test reads the Swift sources and asserts
// that every class-A string no longer contains "Mac" or "device". It is RED on 4ab0784 by design. Class-B strings
// (unclear wording, sent to Design Reviewer) are not asserted here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const BAD=/mac|device/i; // catches Mac, macOS and device
const classA:[string,RegExp][]=[
 ['native/zeroos/ControllerApp.swift',/Start, open and shut down zeroOS on this [^.]*\./],
 ['native/zeroos/ControllerPresentation.swift',/guidance = "Checking [^"]*"/],
 ['native/zeroos/ControllerWindow.swift',/Authenticate on [^.]*\. Authentication alone/],
 ['native/zeroos/ControllerWindow.swift',/Temporary unencrypted backup data remains in a private folder on [^.]*\./],
 ['native/zeroos/HostEntryClient.swift',/"Release [^"]*recovery hold" : "Release person recovery hold"/],
 ['native/zeroos/HostEntryClient.swift',/"Not approved on [^.]*\. Nothing changed\."/],
 ['native/zeroos/HostEntryClient.swift',/"Could not confirm on [^.]*\. Nothing changed\."/],
 ['native/zeroos/IdentitySetup.swift',/unencrypted backup data may remain in a private folder on [^.]*\./],
 ['native/zeroos/IdentitySetup.swift',/Temporary unencrypted backup data remains in a private folder on [^.]*\./],
 ['native/zer0/DictationPolicy.swift',/Review ZER0 permissions in [^.]*\./],
 ['native/zer0/DictationPolicy.swift',/Click microphone for [^.]*?;/],
 ['native/zer0/LocalDictation.swift',/"A [^.]*permission response is pending\./],
 ['native/zer0/QualificationGuard.swift',/"This zeroOS is older than the setup on [^.]*\./],
];
test('MAE-217 sweep: class-A native strings contain no Mac or device',()=>{
 const bad:string[]=[];
 for(const [file,re] of classA){const m=src(file).match(re);assert.ok(m,file+' '+re);if(BAD.test(m![0]))bad.push(file+': '+m![0]);}
 assert.deepEqual(bad,[],'class-A strings still naming Mac or device');
});
test('MAE-217 sweep: already-merged r4 copy (630d3bc) stays free of Mac',()=>{
 for(const [file,keep] of [['native/zeroos/ControllerApp.swift','Disconnect all browsers on this computer…'],['native/zer0/WindowHost.swift','ZER0 was still cleared on this computer'],['native/zer0/ConnectionDiagnostics.swift','unlock zeroOS on this computer']] as const)
  assert.ok(src(file).includes(keep),file+' keeps '+keep);
});

test('MAE-217 sweep: connection.ts API strings pin the merged Admin wording and contain no Mac or device',()=>{
 const lines=src('src/zer0/api/connection.ts').split('\n');
 assert.equal(lines[41],"      if (result.response.status === 401) throw new CallerRefusal(true, 'An Admin session is required. Reconnect first.');",'connection.ts:42 is not the merged Admin wording');
 const pending=[...lines[20].matchAll(/qualification pending — this [^']*/g)];
 assert.equal(pending.length,2,'connection.ts:21 qualification pending strings');
 for(const m of pending){assert.ok(m[0].endsWith('this computer'),'connection.ts:21 '+m[0]);assert.ok(!BAD.test(m[0]),'connection.ts:21 names Mac or device: '+m[0]);}
 assert.ok(!BAD.test(lines[41]),'connection.ts:42 names Mac or device');
});

test('MAE-217 sweep: class-B strings (Design Reviewer rulings) carry the exact new texts',()=>{
 const want:[string,string,string][]=[
  ['native/zeroos/HostEntryClient.swift','give Super access to a new sign-in (always asked)','give Super access to a new device (always asked)'],
  ['native/zeroos/IdentitySetup.swift','each sign-in approval is separate. No service starts now.\\nOperation','each device approval'],
  ['native/zeroos/IdentitySetup.swift','the phone connection setup and each sign-in approval is separate','each device approval'],
  ['native/zer0/LocalDictation.swift','Dictation didn\'t work. Try again.','Offline recognition failed.'],
  ['native/zer0/QualificationGuard.swift','zeroOS on this computer is set up for another computer account. zeroOS changed nothing.','another Mac login'],
  ['native/zer0/QualificationGuard.swift',"zeroOS can't confirm that it belongs to this computer account, so it won't open. zeroOS changed nothing.",'this Mac login'],
  ['native/zeroos/ComponentTest.swift','"Approve on this computer"','"Approve on this Mac"'],
  ['native/zer0/build-release.py','Audio is processed on this computer and is not saved.','Audio is processed on this Mac'],
  ['native/zer0/build-dev.py','Audio is processed on this computer and is not saved.','Audio is processed on this Mac'],
 ];
 const bad:string[]=[];
 for(const [file,now,old] of want){const s=src(file);if(!s.includes(now))bad.push(file+' lacks: '+now);if(s.includes(old))bad.push(file+' still has: '+old);}
 assert.deepEqual(bad,[],'class-B strings not yet at the ruled texts');
});

test('MAE-217 sweep: controller checking guidance matches the DR-approved installer progress label exactly',()=>{
 const s=src('native/zeroos/ControllerPresentation.swift');
 assert.ok(s.includes('guidance = "Checking this computer and its installation destinations."'),'ControllerPresentation.swift lacks the DR-approved checking guidance');
 assert.ok(!s.includes('guidance = "Checking this computer."'),'ControllerPresentation.swift still has the shorter checking guidance');
});

test('MAE-217 sweep: speech-permission text in the ZER0 build scripts says speech recognition runs on this computer',()=>{
 const want='ZER0 converts microphone input into editable draft text using installed English speech recognition that runs on this computer. No cloud fallback or automatic Send.';
 for(const file of ['native/zer0/build-release.py','native/zer0/build-dev.py']){
  const s=src(file);
  assert.ok(s.includes(want),file+' lacks the plain speech-permission text');
  assert.ok(!s.includes('on-device English speech recognition'),file+' still says on-device');
 }
});
