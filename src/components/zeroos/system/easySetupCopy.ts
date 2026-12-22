/** 205 S8 (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8, §10; Owner L251): the Network page's two setup
 *  sections, "Your iPhone" and "Other computers (browser)". These are the gate's exact strings; they name the iPhone and the
 *  Mac on purpose. Every other line of the Network page keeps the older no-"Mac"/"iPhone" copy rule
 *  (client/networkA51SimpleCopyGuard.test.ts exempts exactly the strings in S8_COPY). Lines marked "implementer decision"
 *  are not gate strings: they fill a gap the gate left (S8-b, and 206 route 2 step 4). */

import {PRIVATE_CA_UNAVAILABLE} from '../../../../shared/contracts/privateCa';
import {P3_CONNECT_COPY,P3_REOPEN} from '../../../../shared/contracts/p3Setup';

/** Exact Tailscale pages (§10 rule 5). /start and /acls are unverified until the clean-VM run; download is an implementer decision. */
export const TAILSCALE_LINKS={
 signUp:'https://login.tailscale.com/start',
 keys:'https://login.tailscale.com/admin/settings/keys',
 general:'https://login.tailscale.com/admin/settings/general',
 machines:'https://console.tailscale.com/admin/machines',
 trustCredentials:'https://console.tailscale.com/admin/settings/trust-credentials',
 deleteNetwork:'https://console.tailscale.com/admin/settings/general',
 dns:'https://login.tailscale.com/admin/dns',
 download:'https://tailscale.com/download',
} as const;

// ---- Your iPhone ----
export const YOUR_IPHONE='Your iPhone';
/** §5.8 per-state texts (they replace the old Tailscale hint at P3NetworkSetup.tsx:15 and :63). */
export const NO_PACKAGE="This copy of zeroOS doesn't include iPhone access. Install the zeroOS version that does.";
export const OLD_DATA="This version can’t connect an iPhone to data from this older setup. Keep your existing ZeroOS folder. See the zeroOS FAQ on GitHub for options before installing again.";
export const UNREADABLE=`zeroOS can't read its iPhone setup files. Nothing was deleted. ${P3_REOPEN} If this message stays, keep this screen and ask for help.`;
export const LOAD_FAILED="zeroOS couldn't load this page's status. Press Check again.";
export const CHECK_AGAIN='Check again';
/** §10 I-0, I-1, I-4. */
export const I0="iPhone access isn't set up yet. Shut down zeroOS. In the Mac app, click Start and wait for Ready to open. In the zeroOS menu, choose Open without starting, then open Network.";
export const I1_STATUS='Step 1 of 3';
export const I1_STEP1_TITLE='Step 1, make a Tailscale account for zeroOS.';
export const I1_STEP1="Open Tailscale's sign-up page and create a new account. Use it only for zeroOS. Why: your iPhones reach this Mac through this private network, kept apart from everything else.";
export const I1_SIGN_UP='Open Tailscale sign-up';
/** I-1's [I've done this] after step 1 (one step at a time). */
export const DONE_THIS="I've done this";
export const I1_STEP2_TITLE='Step 2, make a setup key.';
export const I1_STEP2='In Tailscale, open Settings → Keys, press "Generate access token…" (Tailscale calls it that), set it to expire after 1 day, and copy it. zeroOS uses it once, now, and never saves it.';
export const KEYS_LINK='Open the Keys page';
export const SETUP_KEY='Setup key';
export const SETUP_KEY_HINT='starts with tskey-api-';
export const I1_STEP3_TITLE="Step 3, copy your network's number.";
export const I1_STEP3='On Tailscale\'s General settings page, copy the value Tailscale calls "Tailnet ID". It tells zeroOS which network to use.';
export const GENERAL_LINK='Open General settings';
export const NETWORK_ID='Network ID';
export const CONNECT='Connect iPhone access';
export const TOUCH_ID='Your Mac will ask for your password or Touch ID.';
/** Implementer decision (S8-b): the live status after step 1 (§10 rule 3); the gate gives only "Step 1 of 3". */
export const I1_STEP2_STATUS='Step 2 of 3';
export const I1_STEP3_STATUS='Step 3 of 3';
export const CONNECT_READY='Next: press Connect iPhone access.';
/** §10 I-2. Connect is one request to this Mac, so the lines are shown together while it works (no ticks: implementer decision). */
export const I2_LINES=['Checking the network is empty…','Setting the iPhone rules…','Connecting this Mac (up to a minute)…','Creating the invite key…','Saving…'] as const;
/** §10 I-3 (also after Finish: the last setup key should still be deleted). */
export const I3=`Done. ${P3_REOPEN} Press Start to finish. Then delete the setup key on Tailscale's Keys page. It also stops working by itself after 1 day.`;
/** §10 E9, the finish-only variant, and the two buttons for an unfinished setup. */
export const E9_FINISH="One last step wasn't saved. Press Finish (no key needed).";
export const START_AGAIN_READY='The last setup did not finish. Choose Start again to move its files aside on this Mac.';
export const START_AGAIN_MOVING='Moving the unfinished setup aside on this Mac…';
export const START_AGAIN_DONE='The unfinished setup was moved aside on this Mac.';
export const START_AGAIN_CONNECT=`${P3_REOPEN} When zeroOS shows Off, return to Your iPhone in Network and press Connect iPhone access again.`;
export const START_AGAIN_NAMES='These items may still be listed in Tailscale. If present, remove or revoke them there.';
export const START_AGAIN_UNKNOWN='zeroOS couldn’t name the old items. Check the old network, or delete it if you used it only for zeroOS.';
export const CLEANUP_ALTERNATIVE='If you used this network only for zeroOS, you can delete the network in General settings and make a new one.';
export const START_AGAIN='Start again';
export const FINISH='Finish';
/** Implementer decision (S8-b): after E8/E9 from a press, the Supervisor needs a fresh start before Start again (never "Saved."). */
export const UNFINISHED_RESTART=`${P3_REOPEN} When zeroOS shows Off, return to Your iPhone in Network.`;
export const I4="Ready for iPhones. To invite someone to the phone app, open Users & Access → Invite to phone app. To add an iPhone for someone who already has an account: Users & Access → their name → Add iPhone.";
/** Implementer decision (S8-a): custody made by hand (a saved profile, Prepare, Join or the invite key) continues by hand. */
export const BY_HAND="In this build, iPhone access is set up by hand: turn on Advanced at the top, then open Set up by hand.";
export const BY_HAND_NEEDS_PROFILE="Setting up by hand needs zeroOS's connection settings first. In this build they are saved by Other computers (browser) → Set up.";
export const SET_UP_OFF='iPhone access is set up. Turn zeroOS on to use it.';
export const PROVIDER_UNREADABLE=`New invitations are unavailable. Existing pairings are unchanged. zeroOS couldn’t verify the saved invite key. ${P3_REOPEN} If this continues, see the zeroOS FAQ on GitHub.`;
export const SET_UP_BY_HAND='Set up by hand';
/** The manual path and the easy path require the same restart after configuration changes. */
export const P3_RESTART_LINE=`Saved. ${P3_REOPEN} Then return to Your iPhone in Network.`;
export const P3_UNCERTAIN_LINE=`The setup result could not be confirmed. A network entry may remain. ${P3_REOPEN} Then check again.`;

// ---- Other computers (browser) ----
export const OTHER_COMPUTERS='Other computers (browser)';
export const O0='Use zeroOS in Chrome or Edge on your other computers (Windows or Mac) through your own Tailscale. First turn zeroOS off.';
export const O1_STEPS=[
 'Install the Tailscale app on this Mac and sign in to your own Tailscale account.',
 "Press Set up. zeroOS uses this Mac's Tailscale connection.",
 'Turn zeroOS on.',
 'On Tailscale\'s DNS page, add a nameserver: choose Custom, enter the address shown here, turn on "Restrict to domain" and type home.arpa. Why: so your other computers find zeroos.home.arpa.',
 'If Tailscale asks you to turn on HTTPS certificates, turn it on.',
 'On each other computer: install Tailscale, sign in to the same account, keep "Use Tailscale DNS settings" on.',
 'Save the certificate below and install it on each other computer (steps next to the button).',
 'Invite the person (Users & Access), open the link on that computer, and approve under Requests.',
] as const;
export const O1_DOWNLOAD='Open Tailscale download';
/** 206 route 2 (S8-d, Owner L305/L306; gate docs/architecture-gates/2026-12-08-206-route2-name-service.md): step 4 shows the
 *  address to enter, the gate's two controls ([Open the DNS page] [Copy the address], §10 O-1) and a live status line.
 *  E_R3 is the gate's exact string (§10); the other lines are implementer decisions for the Owner's preview. */
export const DNS_ADDRESS_LATER='The address appears here after Set up (step 2).';
export const DNS_ADDRESS='Address to enter:';
export const DNS_OPEN='Open the DNS page';
export const DNS_COPY='Copy the address';
export const DNS_COPIED='Copied.';
export const DNS_COPY_FAILED="Couldn't copy. Select the address above and copy it by hand.";
export const DNS_STATUS_OFF='Not yet: turn zeroOS on (step 3). Then this line shows whether your other computers can find zeroOS.';
export const DNS_STATUS_CHECKING='Checking…';
export const DNS_STATUS_WAITING="zeroOS is ready on this Mac. Not yet: no other computer has looked for zeroOS. Add the address on Tailscale's DNS page, then open https://zeroos.home.arpa on the other computer. This line updates by itself.";
// Lead decision on L306 (review of 8c0f68b): after a restart, when another computer found zeroOS before.
export const DNS_STATUS_READY_AGAIN='Ready: your other computers connect to zeroOS as before.';
export const DNS_STATUS_WORKING=(time:string)=>`Working: another computer found zeroOS (last at ${time}).`;
export const E_R3="zeroOS couldn't start its name service because another program uses it (for example Internet Sharing). Turn that off, then turn zeroOS off and on. Other computers can't find zeroOS until then.";
export const DNS_STATUS_NOT_RUNNING="Not working: zeroOS couldn't start its name service. Check that the Tailscale app on this Mac is open and signed in, then turn zeroOS off and on.";
export const DNS_STATUS_UNKNOWN="zeroOS couldn't check this just now. It checks again by itself. If this stays, turn zeroOS off and on.";
/** 205 S8-e, §10 O-cert (D6, Owner L252): step 7's button, the strong warning (§9.4 is not proven) and the Windows steps. */
export const SAVE_CERTIFICATE='Save certificate';
export const CERT_WARNING="Installing this certificate tells that computer to trust this Mac for secure pages. Anyone who gets this Mac's private certificate key could then fake secure websites on that computer. Install it only on computers you own, and remove it if you stop using zeroOS there.";
/** Gate text kept for the record; never shown in 205 (only if §9.4 becomes proven). */
export const CERT_MILDER='This certificate is limited to zeroos.home.arpa. That computer will trust this Mac only for zeroOS.';
/** Windows steps 1-5 (the list numbers them); step 6 is the "compare these" check (205 S8-b item 4, lead's exact form). */
export const CERT_WINDOWS_STEPS=['Open the saved file.','Press Install Certificate.','Choose Current User.','Choose "Place all certificates in the following store", then Browse → Trusted Root Certification Authorities.','Finish, and answer Yes to the warning.'] as const;
/** Step 6: the SHA-1 thumbprint the way the Windows certificate window shows it (Details tab → Thumbprint, lowercase pairs
 *  with spaces), computed in the page from the same bytes it saves. Newer Windows may show it without spaces, so the line says
 *  spaces don't matter. No PowerShell. The SHA-256 fingerprint shows only in Advanced. */
export const CERT_THUMBPRINT=(thumbprint:string)=>`Compare these: in the certificate window, open the Details tab and click Thumbprint. Check it matches (spaces don't matter): ${thumbprint}`;
export const CERT_SHA256=(sha256:string)=>`SHA-256 fingerprint: ${sha256}`;
/** Implementer decisions (S8-e): before the first save there is no thumbprint to show; the saved line; a failure that is not the CA refusal. */
export const CERT_THUMBPRINT_LATER='Compare these: in the certificate window, open the Details tab and click Thumbprint. The thumbprint to check appears here after you press Save certificate.';
export const CERT_SAVED='Saved as zeroOS-certificate.crt in your browser\'s downloads. Copy it to the other computer, then follow the steps below.';
export const CERT_SAVE_FAILED="zeroOS couldn't get the certificate. Reload this page, then press Save certificate again.";
/** Live status in words (§10 rule 3; O-status without the parts this build can't check). */
export const O_STATUS_NOT_SET='Not set up yet. Next: steps 1 and 2.';
export const O_STATUS_SET_OFF='Done: Set up ✓. Next: turn zeroOS on.';
export const O_STATUS_SET_ON='Done: Set up ✓. Next: steps 4 to 8.';

/** Every string above that a screen can show (the copy guard's exact exemption list). */
export const S8_COPY:readonly string[]=[YOUR_IPHONE,NO_PACKAGE,OLD_DATA,UNREADABLE,LOAD_FAILED,CHECK_AGAIN,I0,I1_STATUS,I1_STEP1_TITLE,I1_STEP1,I1_SIGN_UP,I1_STEP2_TITLE,I1_STEP3_TITLE,CONNECT,I4,
 DONE_THIS,I1_STEP2,KEYS_LINK,SETUP_KEY,SETUP_KEY_HINT,I1_STEP3,GENERAL_LINK,NETWORK_ID,TOUCH_ID,I1_STEP2_STATUS,I1_STEP3_STATUS,CONNECT_READY,...I2_LINES,I3,E9_FINISH,START_AGAIN,FINISH,UNFINISHED_RESTART,
 START_AGAIN_READY,START_AGAIN_MOVING,START_AGAIN_DONE,START_AGAIN_CONNECT,START_AGAIN_NAMES,START_AGAIN_UNKNOWN,CLEANUP_ALTERNATIVE,
 ...Object.values(P3_CONNECT_COPY),BY_HAND,BY_HAND_NEEDS_PROFILE,SET_UP_OFF,PROVIDER_UNREADABLE,SET_UP_BY_HAND,P3_RESTART_LINE,P3_UNCERTAIN_LINE,
 OTHER_COMPUTERS,O0,...O1_STEPS,O1_DOWNLOAD,DNS_ADDRESS_LATER,DNS_ADDRESS,DNS_OPEN,DNS_COPY,DNS_COPIED,DNS_COPY_FAILED,DNS_STATUS_OFF,DNS_STATUS_CHECKING,DNS_STATUS_WAITING,DNS_STATUS_READY_AGAIN,
 E_R3,DNS_STATUS_NOT_RUNNING,DNS_STATUS_UNKNOWN,O_STATUS_NOT_SET,O_STATUS_SET_OFF,O_STATUS_SET_ON,
 SAVE_CERTIFICATE,CERT_WARNING,...CERT_WINDOWS_STEPS,CERT_THUMBPRINT_LATER,CERT_SAVED,CERT_SAVE_FAILED,PRIVATE_CA_UNAVAILABLE];
/** The error and refusal lines of these sections; each must say what to do next (§10 rule 6). */
export const S8_ERRORS:readonly string[]=[NO_PACKAGE,OLD_DATA,UNREADABLE,LOAD_FAILED,PROVIDER_UNREADABLE,P3_UNCERTAIN_LINE,DNS_COPY_FAILED,E_R3,DNS_STATUS_NOT_RUNNING,DNS_STATUS_UNKNOWN,BY_HAND_NEEDS_PROFILE,PRIVATE_CA_UNAVAILABLE,CERT_SAVE_FAILED,
 E9_FINISH,UNFINISHED_RESTART,...Object.values(P3_CONNECT_COPY)];
