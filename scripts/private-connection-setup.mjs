// Explicit one-time offline step, never imported by normal Start/Open.
//
// RB3 iPhone sign-in: saves the stored private connection profile, including
// associatedApps, for one of two release kinds (exactly one Personal kind per release):
//  - the RB3 preview (identity-build.json scope preview + personal-preview.json): the fresh
//    preview root ~/zeroos-p2-preview-20261031rb3, read back through loadPersonalPreview;
//  - the installed production build (schema-3 identity-build.json scope production +
//    personal-access.json): the data root comes from the install profile (bound home +
//    its identity.workspace, e.g. ~/zeroos-qualification; never ~/.zeroos, never a constant).
//    It also adds, one time, the empty phone sign-in section the U28 store lacks
//    (server/identityRemoteSection.ts, REMOTE-SECTION-INIT-CONTRACT), under the offline guard
//    (scripts/private_connection_offline.py: clean OFF, maintenance locks held), and reads back
//    through loadPersonalAccess. The personal data must already be at layout 2 (fresh data, no
//    migration); an older layout refuses. --remote-section-only does only the section step
//    (no Team ID; layout 1 or 2), for the contract order U28, install, section, provisioning.
// After a restart the server serves the app and /.well-known/apple-app-site-association on
// the one portless site (server/privateTransport.ts; server/privateAssociation.ts).
// Run from the INSTALLED release with zeroOS stopped, BEFORE the first enrollment, e.g.
//   read -rs TEAMID; printf '%s' "$TEAMID" | \
//   "$REL/runtime/node/bin/node" --import "$REL/node_modules/tsx/dist/loader.mjs" \
//     "$REL/scripts/private-connection-setup.mjs" --team-id-file - [--dry-run]
//   "$REL/runtime/node/bin/node" --import "$REL/node_modules/tsx/dist/loader.mjs" \
//     "$REL/scripts/private-connection-setup.mjs" --remote-section-only [--dry-run]
// Inputs: --team-id-file <file> or --team-id-file - (stdin); --team-id <ID> also
// works but is discouraged (it is visible in the process list while this runs);
// --bundle-id <id> (default local.zeroos.phone); --certificate-provider
// caddy-internal|external-pem (default caddy-internal); --dry-run; --remote-section-only
// (installed production build only).
// - The selection, the validators and the writers are the product's own:
//   selectRequiredIdentity (server/identitySelection.ts), parsePrivateConnection
//   and parseSelectedConfiguration (shared/contracts/privateConnection.ts),
//   qualifyExternalPem (server/privateCertificate.ts), publishPrivateConnection
//   (server/config.ts: one atomic write, mode 0600, read back) and, production only,
//   initializeRemoteSection (durable compare-and-swap Identity write, read back).
// - Refuses, changing nothing, when zeroOS seems to be running (listener socket or the
//   API port answering), when the store has any passkey, invitation or recorded authority,
//   when any profile already exists, when a production install profile does not bind its own
//   workspace (or resolves to ~/.zeroos), when the personal data is not at layout 2, or when a
//   value or the certificate does not pass the product checks.
// - The Team ID is never printed, logged or put in an error: output shows
//   <TEAM_ID> and the number of associated apps only.
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync,{readFileSync,lstatSync,constants as fsConstants} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
import net from 'node:net';
import {createHash} from 'node:crypto';

// ---- ServerEngineer profile values: isolated on purpose; change only here. ----
// Portless profile (SE, lead option A):
// origin https://zeroos.home.arpa (portless), Caddy listens on 127.0.0.1:8443 (global
// https_port, privateTransport.ts:61) and port 443 reaches it through the TCP passthrough
// forwarder zeroOS Start sets up on the Mac (launcher.py phone_link.up: tailscale serve
// --tcp 443 to 127.0.0.1:8443; undone at stop), not by this step. The parser
// allows listenPort only with bind 127.0.0.1 and a portless origin
// (shared/contracts/privateConnection.ts:89-94). A portless origin is itself the 443
// association site: the one site serves the app and the AASA (privateTransport.ts:58).
// Certificate: {provider:'caddy-internal'} (C1, SE a4d6ff3/ad0a6ab: internal TLS from
// <namespace>/private-ca); 'external-pem' stays the switchable alternative.
const SE_PROFILE=Object.freeze({
  origin:'https://zeroos.home.arpa',
  rpId:'zeroos.home.arpa',
  bindAddress:'127.0.0.1',
  listenPort:8443,
  certificateProvider:'caddy-internal',
  caddyInternal:Object.freeze({provider:'caddy-internal'}),
  certificate:'leaf.pem',
  privateKey:'key.pem',
});
// ------------------------------------------------------------------------------

const DEFAULT_BUNDLE='local.zeroos.phone';
const TEAM_ID=/^[A-Z0-9]{10}$/;
const BUNDLE_ID=/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const MASK='<TEAM_ID>';
class Refusal extends Error {}
const refuse=message=>{throw new Refusal(message);};
let secret=null;
let home=process.env.HOME&&path.isAbsolute(process.env.HOME)?path.resolve(process.env.HOME):null; // display only; the selection's home replaces it
const mask=text=>{let out=String(text);if(secret)out=out.split(secret).join(MASK);if(home)out=out.split(home+path.sep).join('~'+path.sep);return out;};
const say=line=>console.log(mask(line));
const show=p=>home&&p.startsWith(home+path.sep)?'~'+p.slice(home.length):p;
// Refusal detail: a raw file-system error (ENOENT, EACCES, ...) carries its errno text and the full path, which for the certificate
// folder includes the store ID. Every refusal detail goes through first(), so such errors become one neutral word, with no path.
const first=error=>{
  const code=typeof error?.code==='string'?error.code:null;
  if(code&&/^E[A-Z0-9]{2,}$/.test(code))return code==='ENOENT'||code==='ENOTDIR'?'missing':'unreadable';
  return String(error?.message??error).split('\n')[0].slice(0,200);
};

function parseArguments(argv){
  const options={dryRun:false,remoteOnly:false,teamIdFile:null,teamId:null,bundleId:null,provider:null};
  const value=(i,name)=>{const v=argv[i];if(v===undefined||(v.startsWith('--')&&v!=='-'))refuse(`${name} needs a value.`);return v;};
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    if(arg==='--dry-run')options.dryRun=true;
    else if(arg==='--remote-section-only')options.remoteOnly=true;
    else if(arg==='--team-id-file'){if(options.teamIdFile!==null)refuse('--team-id-file was given twice.');options.teamIdFile=value(++i,'--team-id-file');}
    else if(arg==='--team-id'){if(options.teamId!==null)refuse('--team-id was given twice.');options.teamId=value(++i,'--team-id');}
    else if(arg==='--bundle-id'){if(options.bundleId!==null)refuse('--bundle-id was given twice.');options.bundleId=value(++i,'--bundle-id');}
    else if(arg==='--certificate-provider'){if(options.provider!==null)refuse('--certificate-provider was given twice.');options.provider=value(++i,'--certificate-provider');}
    else refuse(`Unknown option ${JSON.stringify(arg.slice(0,40))}. Use --team-id-file <file|->, --bundle-id <id>, --certificate-provider caddy-internal|external-pem, --dry-run, --remote-section-only.`);
  }
  if(options.remoteOnly){
    if(options.teamId!==null||options.teamIdFile!==null||options.bundleId!==null||options.provider!==null)refuse('--remote-section-only takes no Team ID, bundle ID or certificate option (it saves no profile). Nothing changed.');
    return options;
  }
  if(options.teamId!==null&&options.teamId.trim().length>=4)secret=options.teamId.trim();
  if(options.teamId!==null&&options.teamIdFile!==null)refuse('Give the Team ID once: --team-id-file <file|-> (recommended) or --team-id, not both. Nothing changed.');
  if(options.teamId===null&&options.teamIdFile===null)refuse('The Team ID is missing. Use --team-id-file <file> or --team-id-file - (stdin). Nothing changed.');
  options.bundleId??=DEFAULT_BUNDLE;
  options.provider??=SE_PROFILE.certificateProvider;
  if(!['external-pem','caddy-internal'].includes(options.provider))refuse('--certificate-provider must be external-pem or caddy-internal. Nothing changed.');
  return options;
}

const LIMIT=64;
async function readStdin(){
  if(process.stdin.isTTY)refuse('--team-id-file - reads the Team ID from a pipe, not from the terminal (it would be shown). Use: read -rs TEAMID; printf \'%s\' "$TEAMID" | … --team-id-file -. Nothing changed.');
  const chunks=[];let bytes=0;
  for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>LIMIT)refuse(`The Team ID on stdin is longer than ${LIMIT} bytes. Nothing changed.`);chunks.push(chunk);}
  return Buffer.concat(chunks).toString('utf8');
}
// Same safety style as U28: no link, regular single-link file, ours, private, bounded.
async function readTeamIdFile(file){
  if(!path.isAbsolute(file))file=path.resolve(file);
  const shown=show(file);
  const info=await fs.lstat(file).catch(error=>error?.code==='ENOENT'?refuse(`The Team ID file ${shown} does not exist. Nothing changed.`):refuse(`The Team ID file ${shown} cannot be read. Nothing changed.`));
  if(info.isSymbolicLink())refuse(`The Team ID file ${shown} is a link; use the file itself. Nothing changed.`);
  let handle;
  try{handle=await fs.open(file,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW|fsConstants.O_NONBLOCK);}
  catch{refuse(`The Team ID file ${shown} cannot be opened. Nothing changed.`);}
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.nlink!==1)refuse(`The Team ID file ${shown} must be a plain file with a single link. Nothing changed.`);
    if(stat.uid!==process.getuid())refuse(`The Team ID file ${shown} is not owned by you. Nothing changed.`);
    if((stat.mode&0o077)!==0)refuse(`The Team ID file ${shown} can be read by others; run chmod 600 on it first. Nothing changed.`);
    if(stat.size>LIMIT)refuse(`The Team ID file ${shown} is larger than ${LIMIT} bytes. Nothing changed.`);
    const buffer=Buffer.alloc(LIMIT+1);const {bytesRead}=await handle.read(buffer,0,LIMIT+1,0);
    if(bytesRead>LIMIT)refuse(`The Team ID file ${shown} is larger than ${LIMIT} bytes. Nothing changed.`);
    return buffer.subarray(0,bytesRead).toString('utf8');
  }finally{await handle.close();}
}
async function teamId(options){
  const raw=options.teamId!==null?options.teamId:options.teamIdFile==='-'?await readStdin():await readTeamIdFile(options.teamIdFile);
  const value=raw.replace(/\r?\n$/,'').trim();
  if(value.length>=4)secret=value;
  if(!TEAM_ID.test(value))refuse('The Team ID must be exactly 10 upper-case letters or digits. Nothing changed.');
  return value;
}

// zeroOS running: the private listener socket (both kinds) or anything answering on the zeroOS API port (127.0.0.1,
// ZEROOS_API_PORT or 8787, server/index.ts:55-56). The installed build without a profile never opens the socket, so the
// API probe is what sees a running installed zeroOS. Loopback connect only; nothing is sent.
const API_HOST='127.0.0.1';
const apiPort=()=>{const v=Number(process.env.ZEROOS_API_PORT??8787);return Number.isInteger(v)&&v>0&&v<65536?v:8787;};
const answers=port=>new Promise(resolve=>{const socket=net.connect({host:API_HOST,port});const done=v=>{socket.destroy();resolve(v);};socket.setTimeout(1000,()=>done(false));socket.once('connect',()=>done(true));socket.once('error',()=>done(false));});

// Which release this is. Exactly one Personal kind (server/personalPreview.ts loadPersonalSelection):
//  preview:    schema-3 preview scope with personal-preview.json (the disposable RB3 preview namespace);
//  production: schema-3 production scope with personal-access.json (the installed build), its data root taken from the
//              install profile's bound home + its identity.workspace (server/identitySelection.ts productionWorkspace), never ~/.zeroos.
function releaseKind(selection){
  if(!selection||selection.mode!=='production-required')return null;
  if(selection.scope==='preview'&&selection.personalPreview&&selection.personalAccess===undefined)return 'preview';
  if(selection.scope==='production'&&selection.personalAccess&&selection.personalPreview===undefined)return 'production';
  return null;
}
const inside=(child,parent)=>child===parent||child.startsWith(parent+path.sep);
const real=p=>{try{return realpathSync(p);}catch{return null;}};
// Production data root from the install profile: home/<workspace>/{.zeroos,data...} with <workspace> = identity.workspace from the
// selection result (productionWorkspace); refuses ~/.zeroos in any form. Returns the workspace name for display.
function checkProductionRoot(selection,productionWorkspace){
  const name=selection.workspace;
  const shownWorkspace=typeof name==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)?'~/'+name:'its workspace';
  const canonical=[...new Set([selection.home,process.env.HOME&&path.isAbsolute(process.env.HOME)?path.resolve(process.env.HOME):null].filter(Boolean))].map(h=>path.join(h,'.zeroos'));
  const named=[selection.configurationDirectory,selection.root,selection.workspaceParent];
  for(const c of canonical){
    const rc=real(c);
    for(const p of named){const rp=real(p);if(typeof p==='string'&&(inside(p,c)||rc!==null&&rp!==null&&inside(rp,rc)))
      refuse(`The install profile resolves the data root or its configuration to ~/.zeroos. The installed build uses only its own workspace (identity.workspace), never ~/.zeroos. Nothing changed.`);}
  }
  let workspace;
  try{workspace=productionWorkspace(selection);}
  catch{refuse(`The install profile does not bind its workspace ${shownWorkspace} (identity.workspace; configuration ${shownWorkspace}/.zeroos, data root inside it). Nothing changed.`);}
  const info=lstatSync(workspace,{throwIfNoEntry:false});
  if(!info||!info.isDirectory()||info.isSymbolicLink()||real(workspace)!==workspace)
    refuse(`The workspace ${shownWorkspace} is missing or is a link. Run the U28 fresh setup first. Nothing changed.`);
  return shownWorkspace;
}

// Top-level data root entries with size and mtime (contract §5: nothing else in the data root changes). identity/ is the store's own folder.
function rootListing(root){
  return fsSync.readdirSync(root).sort().map(name=>{const s=lstatSync(path.join(root,name));return name==='identity'?[name,s.isDirectory()]:[name,s.isDirectory(),s.size,s.mtimeMs,s.mode];});
}

// Mirror of server/personalPreview.ts loadPersonalAccess assertCurrent (package part), so a drifted package refuses BEFORE any
// write; the real loader runs again at the read-back. Regular, non-link files only.
function checkAccessPackage(p,inventoryDigest){
  const release=p.release;
  const regular=file=>{const s=lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||realpathSync(file)!==file)throw Error('Personal package file changed.');return readFileSync(file);};
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  if(typeof release!=='string'||!path.isAbsolute(release))throw Error('Personal package selection differs.');
  if(lstatSync(path.join(release,'personal-preview.json'),{throwIfNoEntry:false})!==undefined)throw Error('Conflicting Personal package selections.');
  const bytes=regular(path.join(release,'personal-access.json'));
  if(hash(bytes)!==p.markerSha256)throw Error('Personal package selection changed.');
  const marker=JSON.parse(bytes.toString());
  const keys=['schema','address','productCommit','productTree','productInventorySha256','assets',...(p.personalReplies===true?['personalReplies']:[])].sort().join(',');
  if(Object.keys(marker).sort().join(',')!==keys||marker.personalReplies!==p.personalReplies||marker.schema!==1||marker.address!==p.address||marker.productCommit!==p.productCommit||marker.productTree!==p.productTree||marker.productInventorySha256!==p.productInventorySha256||JSON.stringify(marker.assets)!==JSON.stringify(p.assets))throw Error('Personal selection binding changed.');
  if(inventoryDigest(JSON.parse(regular(path.join(release,'product-source-inventory.json')).toString()))!==p.productInventorySha256)throw Error('Personal source inventory changed.');
  for(const name of ['index.html','personal.js','personal.css'])if(hash(regular(path.join(release,'personal-dist',name)))!==p.assets[name])throw Error('Personal asset binding changed.');
}

// Port 443: zeroOS Start (native entry, both kinds) runs scripts/phone_link.py up after the browser handoff (launcher.py): tailscale serve
// --bg --tcp 443 tcp://127.0.0.1:8443 when the Mac's phone connection is set up and the tailnet is ready; Shut down removes it.
const SITE=`served on ${SE_PROFILE.bindAddress}:${SE_PROFILE.listenPort}; zeroOS Start forwards port 443 to it on the Mac (tailscale serve, TCP passthrough).`;
// Contract §7 lines (stdout); a refusal is "Setup refused: Remote section: refused: <reason>. Nothing changed." on stderr.
const sectionLine=r=>r.changed?`Remote section: added (store revision ${r.from}→${r.to})`:'Remote section: already present';

async function main(){
  const options=parseArguments(process.argv.slice(2));
  const team=options.remoteOnly?null:await teamId(options);
  if(!options.remoteOnly&&(!BUNDLE_ID.test(options.bundleId)||options.bundleId.length>149))refuse('--bundle-id must look like local.zeroos.phone (letters, digits, - and at least one dot). Nothing changed.');
  const appId=options.remoteOnly?null:`${team}.${options.bundleId}`;
  say(`zeroOS private connection setup${options.remoteOnly?' (phone sign-in section only)':''}${options.dryRun?': DRY RUN (nothing will be changed)':''}`);

  // Selection FIRST (FIX-B1): in an installed release qualificationConfigurationDirectory() (server/config.ts at import, and
  // server/personalPreview.ts through it) refuses until the release was selected, so nothing that imports them loads before this.
  const {selectRequiredIdentity,productionWorkspace}=await import('../server/identitySelection.ts');
  let binding;
  try{binding=selectRequiredIdentity();}catch(error){refuse(`The release has no usable selection (${first(error)}). Nothing changed.`);}
  const selection=binding?.selection;
  const kind=releaseKind(selection);
  if(kind===null)
    refuse('This release is neither the RB3 preview with Personal (identity-build.json and personal-preview.json) nor the installed production build with phone access (identity-build.json and personal-access.json). Nothing changed.');
  const production=kind==='production';
  if(options.remoteOnly&&!production)refuse('--remote-section-only is for the installed production build only (the preview store gets its section when it is created). Nothing changed.');
  home=selection.home;
  const shownWorkspace=production?checkProductionRoot(selection,productionWorkspace):null;
  const rootName=production?'data root':'preview root';
  const config=path.join(selection.configurationDirectory,'config.json');
  // zeroOS stopped: the private listener socket exists only while it runs.
  const socket=path.join(selection.workspaceParent,'private-control','listener.sock');
  const running=()=>lstatSync(socket,{throwIfNoEntry:false})!==undefined;
  if(running())refuse(`zeroOS seems to be running (${show(socket)} exists). Quit zeroOS first. If it is not running, move that file aside (mv -n) and run this again. Nothing changed.`);
  const port=apiPort();
  if(await answers(port))refuse(`zeroOS seems to be running (something answers on ${API_HOST}:${port}). Quit zeroOS first. Nothing changed.`);
  // Production: the offline guard selects on the release side too, requires a clean OFF and holds the maintenance, launcher and
  // installation locks for the whole step (contract §3.1-3.3). Released when this process ends.
  let guard=null;
  if(production){
    const {holdOfflineGuard}=await import('./privateConnectionGuard.mjs');
    guard=await holdOfflineGuard(selection.personalAccess.release,{dryRun:options.dryRun});
    if(!guard.ok)refuse(`zeroOS is not safely stopped (${guard.reason}). Nothing changed.`);
    if(guard.workspace!==selection.workspace)refuse('The release-side selection names another workspace. Nothing changed.');
    say(`Release: installed production build with phone access; workspace ${shownWorkspace}, data root ${show(selection.root)} (from the install profile).`);
  }
  try{await steps({options,binding,selection,production,rootName,config,running,port,appId,selectRequiredIdentity});}
  finally{await guard?.release?.();}
}

async function steps({options,binding,selection,production,rootName,config,running,port,appId,selectRequiredIdentity}){
  const {parseSelectedConfiguration,parsePrivateConnection,profileAuthority}=await import('../shared/contracts/privateConnection.ts');
  const {readRegularStore,enrollmentEvidence,enrolledAuthority}=await import('../server/enrolledAuthority.ts');
  // Enrollment first: a store with any passkey or invitation gets the clear message, not a binding error.
  const identityDirectory=path.join(selection.root,'identity');
  const storeFile=path.join(identityDirectory,'store.json');
  let store,enrolled;
  try{store=readRegularStore(storeFile);enrolled=store?enrollmentEvidence(store)||enrolledAuthority(store)!==null:false;}
  catch(error){refuse(`The Identity store of the ${rootName} cannot be checked (${first(error)}). Nothing changed.`);}
  if(!store||typeof store.storeId!=='string')refuse(production
    ?'The data root has no Identity store yet. Run the U28 fresh setup first (it creates the store), then run this again. Nothing changed.'
    :'The preview root has no Identity store yet. Start zeroOS once so the native setup creates the fresh root, quit it, then run this again. Nothing changed.');
  if(enrolled)
    refuse(`The ${rootName} already has an enrolled passkey or an invitation. This step runs only before the first enrollment; start from a fresh ${rootName}. Nothing changed.`);

  let raw;try{raw=readFileSync(config,'utf8');}catch(error){refuse(`The ${production?'':'preview '}configuration ${show(config)} cannot be read (${first(error)}). Nothing changed.`);}
  try{binding.assertConfigurationFile(config,raw);}catch(error){refuse(`The ${production?'':'preview '}configuration ${show(config)} does not pass the product check (${first(error)}). Nothing changed.`);}
  const current=parseSelectedConfiguration(JSON.parse(raw));
  if(current.dataRoot!==selection.root)refuse('The configuration names another data root than the selected one. Nothing changed.');
  // Contract §3.6: the section step runs only while the configuration has no profile.
  if(Object.hasOwn(current,'privateConnection'))
    refuse(`${show(config)} already has a private connection profile. This step never changes an existing profile; start from a fresh ${production?'U28 setup':'preview root (native setup)'}. Nothing changed.`);
  // Production, profile run: the personal data must already be at layout 2 (FIX-B1; fresh data every build, no migration; the installed
  // build opens the phone listener only on a layout-2 root: personalPreview.ts assertProvisioned, index.ts Start). Never migrated here.
  if(production&&!options.remoteOnly&&current.layoutVersion!==2)
    refuse(`The personal data in ${show(selection.root)} is at an older layout (layout ${current.layoutVersion}); phone access needs layout 2 before first use. This step never migrates data (fresh data every build): set up a fresh workspace at layout 2, then run this again. Nothing changed.`);

  // Production: the one-time phone sign-in section (create only if absent; contract §4). Read-only here.
  let remote=null,RemoteSectionRefusal=null,initializeRemoteSection=null;
  if(production){
    let planRemoteSection;({planRemoteSection,initializeRemoteSection,RemoteSectionRefusal}=await import('../server/identityRemoteSection.ts'));
    try{remote=await planRemoteSection(identityDirectory,{uid:process.getuid()});}
    catch(error){refuse(`Remote section: refused: ${first(error).replace(/\.$/,'')}. Nothing changed.`);}
    if(remote.storeId!==store.storeId)refuse('Remote section: refused: the Identity store changed while it was checked. Nothing changed.');
  }
  // Contract §5: the configuration bytes and the rest of the data root stay as they are.
  const section=async()=>{
    if(remote.state==='present')return {changed:false};
    if(running()||await answers(port))refuse('Remote section: refused: zeroOS started meanwhile. Nothing changed.');
    const listing=JSON.stringify(rootListing(selection.root));
    let result;
    try{result=await initializeRemoteSection(identityDirectory,remote.bytes,{uid:process.getuid(),frontier:()=>{if(running())throw Error('zeroOS started meanwhile.');}});}
    catch(error){
      let after=null;try{after=readFileSync(storeFile,'utf8');}catch{}
      // A RemoteSectionRefusal is raised only before the write or by the compare-and-swap (target untouched).
      if(error instanceof RemoteSectionRefusal||after===remote.bytes)refuse(`Remote section: refused: ${first(error).replace(/\.$/,'')}. Nothing changed.`);
      refuse(`Adding the phone sign-in section did not complete (${first(error)}). Do not start zeroOS; report this.`);
    }
    let same=false;try{same=readFileSync(config,'utf8')===raw&&JSON.stringify(rootListing(selection.root))===listing;}catch{}
    if(!same)refuse('The phone sign-in section was added but the configuration or the data root changed meanwhile. Do not start zeroOS; report this.');
    return result;
  };
  if(options.remoteOnly){
    if(options.dryRun){say(remote.state==='absent'?`Remote section: would be added (store revision ${remote.revision}→${remote.revision+1})`:'Remote section: already present');say('Dry run complete: nothing was changed.');return;}
    say(sectionLine(await section()));
    say('Next: provision Personal to layout 2 if not done, then run this step with --team-id-file. Nothing else was changed.');
    return;
  }

  const pem=options.provider==='external-pem';
  const profile={version:1,origin:SE_PROFILE.origin,rpId:SE_PROFILE.rpId,bindAddress:SE_PROFILE.bindAddress,listenPort:SE_PROFILE.listenPort,serviceMode:'personal-text-projects',
    certificate:pem?{provider:'external-pem',certificate:SE_PROFILE.certificate,privateKey:SE_PROFILE.privateKey}:{...SE_PROFILE.caddyInternal},
    storeId:store.storeId,associatedApps:{webcredentials:[appId]}};
  const check=v=>{parsePrivateConnection(v,true);parseSelectedConfiguration({...current,privateConnection:v});};
  try{check(profile);}
  catch(error){
    // A release without the C1 parser: the same profile with external PEM passes, caddy-internal does not.
    const passes=v=>{try{check(v);return true;}catch{return false;}};
    if(!pem&&passes({...profile,certificate:{provider:'external-pem',certificate:SE_PROFILE.certificate,privateKey:SE_PROFILE.privateKey}}))
      refuse('This release\'s server does not accept certificate provider caddy-internal (built before the ServerEngineer C1 parser). Nothing changed.');
    refuse(`The profile does not pass the product check (${first(error)}). Nothing changed.`);
  }
  let loadPersonalAccess=null;
  if(production){
    // The installed loader's own rules (server/personalPreview.ts loadPersonalAccess, frozen schema-3 doc "Host configuration"):
    // portless stored-profile authority, port 443, bindAddress equal to personalAccess.address, listenPort present.
    const authority=profileAuthority(profile);
    if(authority.mode!=='stored-profile'||authority.origin!==SE_PROFILE.origin||authority.rpId!==SE_PROFILE.rpId||authority.port!==443||profile.bindAddress!==selection.personalAccess.address||profile.listenPort===undefined)
      refuse('The profile is not the portless loopback profile the installed build requires. Nothing changed.');
    let inventoryDigest;({loadPersonalAccess,inventoryDigest}=await import('../server/personalPreview.ts'));
    // Before any change, the package pins the installed loader re-checks on every request (loadPersonalAccess assertCurrent, which
    // runs only once a profile exists): marker bytes and fields, no preview marker, source inventory, assets.
    try{checkAccessPackage(selection.personalAccess,inventoryDigest);}catch(error){refuse(`The installed release does not pass the product check (${first(error)}). Nothing changed.`);}
    // Before any change: the installed loader accepts this binding and finds no profile yet (closed phone).
    let before;try{before=loadPersonalAccess(binding,selection.personalAccess.release);}catch(error){refuse(`The installed release does not pass the product check (${first(error)}). Nothing changed.`);}
    if(before!==null)refuse(`${show(config)} already has a private connection profile. Nothing changed.`);
  }
  say(`Profile: origin ${profile.origin}, RP ${profile.rpId}, listen ${profile.bindAddress}:${profile.listenPort}, certificate ${profile.certificate.provider}, associated apps: 1 (${MASK}.${options.bundleId}).`);
  if(pem){
    const {privateConnectionCertificatePaths}=await import('../server/config.ts');
    const {qualifyExternalPem}=await import('../server/privateCertificate.ts');
    let paths;
    try{paths=privateConnectionCertificatePaths(binding,profile);}catch(error){refuse(`The certificate folder is not safe (${first(error)}). Nothing changed.`);}
    try{await qualifyExternalPem(paths,profileAuthority(profile));}
    catch(error){refuse(`The certificate in this install's private connection folder was refused (${first(error)}). Put ${SE_PROFILE.certificate} (the certificate for ${profile.rpId}, then its chain) and ${SE_PROFILE.privateKey} (its private key) in that folder (inside .zeroos-private-connection next to the zeroOS folder; the subfolder for this install is the only one there), owned by you: folder 0700, key 0600, certificate not writable by others. Nothing changed.`);}
    say(`Certificate: ${SE_PROFILE.certificate} in this install's private connection folder passes the product check for ${profile.rpId}.`);
  }
  say(`Site after restart: ${profile.origin} (app and apple-app-site-association), ${SITE}`);
  if(options.dryRun){
    if(production)say(remote.state==='absent'?`Remote section: would be added (store revision ${remote.revision}→${remote.revision+1})`:'Remote section: already present');
    say(`Would save the profile into ${show(config)}.`);say('Dry run complete: nothing was changed.');return;
  }

  if(production){
    const result=await section();
    say(sectionLine(result));
  }

  const {publishPrivateConnection}=await import('../server/config.ts');
  try{publishPrivateConnection(binding,raw,profile,()=>{if(running())throw Error('zeroOS started meanwhile.');});}
  catch(error){
    let after=null;try{after=readFileSync(config,'utf8');}catch{}
    if(after===raw)refuse(`The profile was not saved (${first(error)}). The configuration is unchanged.${production&&remote.state==='absent'?' The Identity store keeps its new (empty) phone sign-in section; running this again is safe.':''}`);
    refuse(`Saving the profile did not complete (${first(error)}). Do not start zeroOS; report this.`);
  }
  // Read back the product way: a fresh selection and the loader of this release kind.
  try{
    const info=lstatSync(config);if(!info.isFile()||(info.mode&0o777)!==0o600)throw Error('configuration is not a private file');
    const fresh=selectRequiredIdentity();
    if(releaseKind(fresh?.selection)!==(production?'production':'preview'))throw Error('the release kind changed');
    let loaded;
    if(production){
      loaded=loadPersonalAccess(fresh,fresh.selection.personalAccess.release);
      if(!loaded||loaded.kind!=='access'||loaded.authority.port!==443||loaded.transport.internalTls!==(pem?undefined:true))throw Error('the installed loader did not select the saved profile');
      try{loaded.assertProvisioned();}catch{throw Error('the installed loader does not see a provisioned root');}
      const after=readRegularStore(storeFile);
      if(!after?.remote||after.schemaVersion<3||after.storeId!==profile.storeId||enrollmentEvidence(after))throw Error('the Identity store has no phone sign-in section');
    }else{
      const {loadPersonalPreview}=await import('../server/personalPreview.ts');
      loaded=loadPersonalPreview(fresh,fresh.selection.personalPreview.release);
    }
    const apps=loaded?.associatedApps?.webcredentials;
    if(!loaded||loaded.transport.authority.mode!=='stored-profile'||loaded.transport.authority.origin!==profile.origin||loaded.transport.association!==true
      ||!apps||apps.length!==1||apps[0]!==appId||loaded.transport.address!==profile.bindAddress||loaded.transport.listenPort!==profile.listenPort)throw Error('the saved profile is not the one selected');
  }catch(error){refuse(`The profile was saved but the read-back failed (${first(error)}). Do not start zeroOS; report this.`);}
  say(`Saved: ${show(config)} (mode 0600), read back through the ${production?'installed production loader':'product selection'}.`);
  say('Next: start zeroOS, then enroll. Nothing else was changed.');
}

// Canonical paths, as in qualification-setup.mjs (F9).
const canonical=file=>{try{return realpathSync(file);}catch{return null;}};
const cli=Boolean(process.argv[1])&&canonical(process.argv[1])!==null&&canonical(process.argv[1])===canonical(fileURLToPath(import.meta.url));
try{await main();}
catch(error){
  if(!cli){if(error instanceof Error)error.message=mask(error.message);throw error;}
  const text=error instanceof Refusal?error.message:'unexpected error ('+first(error)+')';
  console.error(mask('Setup refused: '+text));
  process.exitCode=1;
}
