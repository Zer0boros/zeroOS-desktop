/** Host-local setup only; not a phone deletion, enrollment or network API. */
export const P3_SETUP_ENDPOINT='/identity/p3-setup';
export type P3SetupNode={tailnetId:string;selfStableId:string;selfKey:string;hostname:string;controlUrl:'https://controlplane.tailscale.com'};
export type P3SetupProposal={expectedRevision:number;configurationSha256:string;recordSha256:string|null}&({operation:'prepare'}|{operation:'configure';node:P3SetupNode}|{operation:'provider';providerFingerprint:string|null;clientId:string;clientSecret:string;networkRequirementsConfirmed:true}
  /** 69169 N5: replace the saved invite client key; providerFingerprint is the one in use now (never null). */
  |{operation:'replace-provider';providerFingerprint:string;clientId:string;clientSecret:string;networkRequirementsConfirmed:true});

/** Supplied-key host bootstrap only; never a phone or OAuth endpoint. */
export const P3_ENROLL_ENDPOINT='/identity/p3-enroll';
export type P3EnrollmentProposal={expectedRevision:number;configurationSha256:string;recordSha256:string;expectedTailnetId:string;authKey:string};

/** Existing readable host snapshot. Ready means metadata was read, never that a restart or live connection succeeded. */
/** 205 S8-a (gate 2026-12-07-205-easy-phone-setup §5.8): 'not-set-up' = installed Personal package, store with the remote
 *  section, no stored profile; 'old-data' = a schema-2 store (no remote section, D3: refused, never converted); 'no-package' =
 *  this copy has no Personal package. 'unavailable' stays a true read failure. */
/** 205 S8-b (§6): 'incomplete' = an unfinished Connect (a slot without its record, a record without the profile, or saved invite
 *  key files without their record). finish:true only when the record and the invite key are complete and only the profile was
 *  not saved (Finish, no key needed); otherwise the next step is Start again. */
export type P3SetupCustody={state:'absent'|'unavailable'|'not-set-up'|'old-data'|'no-package'}|{state:'incomplete';finish:boolean}|{state:'prepared'|'configured';recordSha256:string;serverId:string;generation:string;origin:'https://zeroos.home.arpa';caPin:string;expiresAt:string;node?:P3SetupNode;enrollment?:'attempted'};
export type P3SetupProvider={state:'absent'|'unavailable'}|{state:'configured';fingerprint:string};
/** Display names only. These rows carry no credential or deletion authority. */
export type P3CleanupItem={kind:'device'|'key'|'client';name:string};
export type P3Cleanup={dedicated:boolean;items:readonly P3CleanupItem[]};
export const P3_CLEANUP_MAX_ITEMS=512;
export const validP3CleanupDeviceName=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(v)&&!/^tskey-/i.test(v);
export type P3SetupView={status:'ready'|'restart-required';storeId:string;epoch:number;revision:number;configurationSha256:string;custody:P3SetupCustody;provider?:P3SetupProvider;cleanup?:P3Cleanup};

/** Only Connect takes a Tailscale token and the selected network ID. Start again and Finish are local-only. */
export type P3ConnectProposal={expectedRevision:number;configurationSha256:string}&({operation:'connect';setupKey:string;networkId:string}|{operation:'start-over'|'finish'});
export const validSetupKey=(v:unknown):v is string=>typeof v==='string'&&/^tskey-api-[!-~]{1,500}$/.test(v);
/** Tailscale's "Tailnet ID" (General settings). Bounded and printable; whether it names the key's network is checked by Tailscale. */
export const validNetworkId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(v);
export const P3_REOPEN='Quit and reopen the zeroOS app.';
/** §10 errors, each with its next step. EV and EP are implementer decisions (no gate string). */
export const P3_CONNECT_COPY=Object.freeze({
 E1:'That isn\'t a setup key. On Tailscale\'s Keys page choose "Generate access token…" (not "auth key"), then paste the key that starts with tskey-api-.',
 E2:'Tailscale didn\'t accept this setup key. It may have expired or been deleted. Make a new one on the Keys page and paste it here.',
 E3:'This Tailscale network is already used for other things (other computers, people or rules). zeroOS only sets up a network it has to itself, so nothing of yours changes. Make a new Tailscale account just for zeroOS, or use Advanced → Set up by hand.',
 E4:'The network ID doesn\'t belong to this setup key\'s network. Copy "Tailnet ID" from the General settings page of the same Tailscale account.',
 E5:'This network\'s rules are managed outside Tailscale\'s website, so zeroOS can\'t set them. Use a new Tailscale account just for zeroOS.',
 E6:`Tailscale did not let zeroOS save its rules. Check that this is a network just for zeroOS. ${P3_REOPEN} When zeroOS shows Off, return to Your iPhone and choose Start again.`,
 E7:'zeroOS couldn\'t reach Tailscale. Check this computer\'s internet connection, then press Connect again. Nothing was changed.',
 E8:`This computer could not join the network. If "Tailnet Lock" is on for this zeroOS network, turn it off. ${P3_REOPEN} When zeroOS shows Off, return to Your iPhone and choose Start again.`,
 E9:`The last setup did not finish. ${P3_REOPEN} When zeroOS shows Off, return to Your iPhone in Network and follow the step shown.`,
 EL:'An earlier setup left items on this Tailscale network. Use the list below. Paste the setup key for the network you want to use, then press Connect again.',
 E11:'This computer did not confirm this change. Confirm it in zeroOS on this computer and try again.',
 EV:'Tailscale didn\'t accept zeroOS\'s iPhone rules, so nothing was changed. Use Advanced → Set up by hand.',
 EP:'This zeroOS already has its own connection settings, so its iPhone access is set up by hand: turn on Advanced at the top, then open Set up by hand.',
} as const);
export type P3ConnectCode=keyof typeof P3_CONNECT_COPY;
/** Refusals that happen before anything is saved on this Mac: the same button can be pressed again without a restart. */
export const P3_CONNECT_RETRYABLE:readonly P3ConnectCode[]=['E1','E2','E3','E4','E5','E7','EL','E11','EV','EP'];
export const P3_CONNECT_ERROR_PREFIX='ZEROOS-P3-';
