// Explicit one-time setup, never imported by normal Start/Open.
//
// U28 (Ruling 19, fresh data every build). Moving the models and the MLX runtime
// back (step 2) is the R22 exception to R19 (R22: reuse the downloaded models and
// keep the Recall approval, pinned bytes only).
// Run from the INSTALLED release, e.g.
//   "$REL/runtime/node/bin/node" --import "$REL/node_modules/tsx/dist/loader.mjs" \
//     "$REL/scripts/qualification-setup.mjs" [--dry-run] [--from <aside folder>]
// 1. Creates a NEW parent ~/zeroos-qualification with a fresh data root (data/)
//    and fresh configuration (.zeroos/) through the packaged qualification owner
//    (prepare -> dataRoot.create -> service folders -> Identity -> finish).
//    Refuses, changing nothing, if ~/zeroos-qualification already exists.
// 2. Then moves back, by same-volume rename only, exactly two machine-local,
//    non-person items from the single ~/zeroos-qualification.pre-rb3-YYYYMMDD-HHMM
//    folder (or --from) to the identical relative paths in the new data root:
//      data/runtime/mlx                          (MLX Python venv; not relocatable)
//      data/models/recall/<model>-<rev>      (pinned Recall embedding model; name from the pin)
//    Nothing else is moved: no people, sessions, conversations, Identity, keys or
//    configuration. Nothing is deleted.
// 3. Verifies each moved item (same inode, identical tree inventory digest; the
//    model against its factory pin; the runtime through the product runtime
//    preflight) and prints a short summary.
// 4. Recall approval (Rulings 22 and 23: reuse the downloaded model, Recall on by
//    default). Never overwrites; mode 0600; canonical manifest format.
//    - Old approval valid and equal to the moved model's execution identity (model
//      id, revision, per-file sha256): carried (re-serialised, never moved).
//    - No usable old approval, or a valid old approval that differs from the moved
//      files (R23): written for the moved model, as the product's
//      admission would, because its weights match the factory pin. The old
//      approval stays untouched in the aside folder.
//    - Weights that do not match the pin are never moved or approved: the setup
//      refuses before anything changes and Recall stays off.
// 5. Schema-3 production release (identity-build.json scope production, no
//    qualification-build.json; RB3 phone, FIX-B1): the same steps, but the packaged
//    owner creates the personal data FRESH at layout 2 in its create step
//    (content-layout.json, .zeroos-root.json and config.json, all bound to the new
//    Identity store). No transition, no migration (R19). The workspace comes from the
//    profile's identity.workspace and must be zeroos-qualification here. Any existing
//    workspace, and any data root that is not the empty one this step just made, is
//    refused before anything changes; the layout is read back through the product
//    readers (contentLayout.ts and identity_selection.py). Never ~/.zeroos.
// Output never contains file contents, keys or tokens; home paths print as "~".
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream, realpathSync, constants as fsConstants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const release=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const python=path.join(release,'runtime/python/bin/zeroos-python');
const invoke=action=>JSON.parse(execFileSync(python,['-E','-s','-B',path.join(release,'scripts/qualification.py'),action],{encoding:'utf8'}));
// FIX-B1: the packaged owners' own refusal line (stderr) is shown as is; nothing else from Python is printed.
const owned=(script,action,prefix)=>{
  try{return JSON.parse(execFileSync(python,['-E','-s','-B',path.join(release,'scripts',script),...action],{encoding:'utf8'}));}
  catch(error){const line=String(error?.stderr??'').split('\n').find(text=>text.startsWith(prefix));throw new Refusal(line?line.slice(prefix.length):'the packaged '+script+' failed ('+String(error?.message??error).split('\n')[0].slice(0,200)+')');}
};

class Refusal extends Error {}
const refuse=message=>{throw new Refusal(message);};
const home=os.homedir();
// 206 fix 8 (gate 2026-12-08-206-data-folder-name): only the Finder installer's fresh-only production Setup may instead
// create the profile's ~/ZeroOS (productionPlan); every other run keeps exactly ~/zeroos-qualification.
let parent=path.join(home,'zeroos-qualification');
let dataRoot=path.join(parent,'data');
const shown=()=>'~/'+path.basename(parent);
const ASIDE=/^zeroos-qualification\.pre-rb3-([A-Za-z0-9._-]+)$/;
const STAMP=/^\d{8}-\d{4}$/;
const show=p=>p===home?'~':p.startsWith(home+path.sep)?'~'+p.slice(home.length):p;
const say=line=>console.log(line);
const lexists=async p=>{try{await fs.lstat(p);return true;}catch(error){if(error?.code==='ENOENT')return false;throw error;}};

function parseArguments(argv){
  const options={dryRun:false,from:null,freshOnly:false};
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    if(arg==='--dry-run')options.dryRun=true;
    else if(arg==='--fresh-only')options.freshOnly=true;
    else if(arg==='--from'){
      const value=argv[++i];
      if(!value||value.startsWith('--'))refuse('--from needs a folder path.');
      options.from=value;
    }else if(arg.startsWith('--from='))options.from=arg.slice(7);
    else refuse(`Unknown option ${JSON.stringify(arg.slice(0,40))}. Use --dry-run, --fresh-only or --from <folder>.`);
  }
  if(options.freshOnly&&options.from!==null)refuse('--fresh-only cannot import an aside folder. Nothing changed.');
  if(options.from!==null){
    const value=options.from==='~'?home:options.from.startsWith('~/')?path.join(home,options.from.slice(2)):options.from;
    if(!path.isAbsolute(value)||value.includes('\0'))refuse('--from must be an absolute path or start with ~/.');
    options.from=path.resolve(value);
  }
  return options;
}

// Same rows and digest as scripts/restore_promotion.py tree_inventory():
// [rel,'symlink',target] | [rel,'directory',mode] | [rel,'file',mode,size,sha256].
async function fileSha256(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function treeInventory(root){
  const rows=[];let bytes=0;
  async function walk(relative){
    const names=(await fs.readdir(relative?path.join(root,relative):root)).sort();
    for(const name of names){
      const rel=relative?relative+'/'+name:name,full=path.join(root,rel),item=await fs.lstat(full);
      if(item.isSymbolicLink())rows.push([rel,'symlink',await fs.readlink(full)]);
      else if(item.isDirectory()){rows.push([rel,'directory',item.mode&0o7777]);await walk(rel);}
      else if(item.isFile()){rows.push([rel,'file',item.mode&0o7777,item.size,await fileSha256(full)]);bytes+=item.size;}
      else refuse(`Special filesystem entry is not supported inside a moved item (${rel.split('/')[0]}/…).`);
    }
  }
  await walk('');
  rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const encoded=JSON.stringify(rows).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  return {entries:rows.length,files:rows.filter(r=>r[1]==='file').length,bytes,digest:createHash('sha256').update(encoded).digest('hex')};
}
const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' KB':bytes<1073741824?(bytes/1048576).toFixed(1)+' MB':(bytes/1073741824).toFixed(2)+' GB';

async function findAside(from){
  if(from){
    if(from===parent||from.startsWith(parent+path.sep))refuse('--from must not be ~/zeroos-qualification or inside it.');
    // F5: the same shape 6.3d creates, directly in home (no other parent, no
    // linked parent component), with a valid stamp; the folder itself not a link.
    const match=ASIDE.exec(path.basename(from));
    const shape='--from must be a real ~/zeroos-qualification.pre-rb3-YYYYMMDD-HHMM folder directly in your home folder. Nothing changed.';
    if(path.dirname(from)!==home||!match||!STAMP.test(match[1]))refuse(shape);
    const info=await fs.lstat(from).catch(()=>null);
    if(!info)refuse(`--from folder ${show(from)} does not exist. Nothing changed.`);
    if(info.isSymbolicLink()||!info.isDirectory())refuse(shape);
    return {aside:from,ignored:[]};
  }
  // F4: only stamps written by RB3-MAC-STEPS 6.3d (date +%Y%m%d-%H%M) are candidates.
  // Never auto-pick between several: more than one candidate needs --from.
  const found=[],ignored=[];
  for(const name of await fs.readdir(home)){
    const match=ASIDE.exec(name);if(!match)continue;
    const info=await fs.lstat(path.join(home,name));
    if(!info.isDirectory()||info.isSymbolicLink())continue;
    (STAMP.test(match[1])?found:ignored).push(name);
  }
  found.sort();
  if(found.length>1)refuse(`More than one aside folder (${found.map(name=>'~/'+name).join(', ')}). Choose one with --from; nothing changed.`);
  return {aside:found.length?path.join(home,found[0]):null,ignored};
}

async function realDirectoryChain(base,relative){
  // Every component from the aside folder down must be a real directory.
  let current=base;
  for(const part of ['data',...relative.split('/')]){
    current=path.join(current,part);
    const info=await fs.lstat(current).catch(error=>{if(error?.code==='ENOENT')return null;throw error;});
    if(!info)return null;
    if(info.isSymbolicLink()||!info.isDirectory())refuse(`${show(current)} is a link or not a folder; it is not moved. Nothing changed.`);
  }
  return current;
}

const APPROVAL='semantic-recall-approval.json';
const SHOWN_APPROVAL='~/zeroos-qualification/.zeroos/'+APPROVAL;
const LEXICAL='Recall falls back to lexical search until it is admitted.';
const DIFFERS='model files differ from the old approval';
async function readApproval(aside){
  // Read-only: the old approval stays in the aside folder; at most it is copied.
  // 0003 hardening: the aside .zeroos must be a real folder, and the file is opened
  // with O_NOFOLLOW (and O_NONBLOCK, so a FIFO never hangs the open) and checked
  // on the open handle (no lstat->read window).
  const folder=path.join(aside,'.zeroos'),file=path.join(folder,APPROVAL);
  const folderInfo=await fs.lstat(folder).catch(()=>null);
  if(!folderInfo)return {skip:'no old approval file'};
  if(folderInfo.isSymbolicLink()||!folderInfo.isDirectory())return {skip:'old approval folder is a link or not a folder'};
  let handle;
  try{handle=await fs.open(file,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW|fsConstants.O_NONBLOCK);}
  catch(error){return {skip:error?.code==='ENOENT'?'no old approval file':'old approval is not a small regular file owned by you'};}
  let bytes;
  try{
    const info=await handle.stat();
    if(!info.isFile()||info.size>65536||info.uid!==process.getuid())return {skip:'old approval is not a small regular file owned by you'};
    bytes=await handle.readFile();
  }finally{await handle.close();}
  try{return {bytes,value:JSON.parse(bytes.toString('utf8'))};}catch{return {skip:'old approval is not valid JSON'};}
}
// null when the approval's execution identity equals the captured model's; else the reason.
function approvalMismatch(approval,captured,semantic){
  if(approval.skip)return approval.skip;
  let approved;
  try{approved=semantic.parseExecutionManifest(approval.value);}catch{return 'old approval is invalid or for another model';}
  if(semantic.executionIdentity(approved)!==semantic.executionIdentity(captured))return DIFFERS;
  approval.parsed=approved;
  return null;
}

async function checkModel(directory,semantic){
  try{return await semantic.captureExecutionManifest(directory);}
  catch{refuse(`The Recall model in the aside folder (${show(directory)}) is not the expected factory version: its model.safetensors does not match the factory checksum, or the folder holds unexpected files. Nothing was changed: nothing was created, moved or approved. Report this. To continue without it, rename that model folder inside the aside folder so setup no longer finds it; the model is then downloaded again and Recall stays off until it is approved.`);}
}

async function copyApproval(aside,model,semantic){
  // Only after prepare/finish and the verified move; Recall is the only safe skip.
  if(!aside||!model){say(`Recall approval: not copied (${aside?'Recall model was not moved back':'no aside folder'}). ${LEXICAL}`);return;}
  const approval=await readApproval(aside);
  const reason=approvalMismatch(approval,model.capturedAfter,semantic);
  if(reason){
    // R23 (Recall on by default, even after wipes) with R22 (only
    // pinned bytes): no usable old approval, or a valid one for other files, so
    // approve the moved model exactly as the product's
    // admission does (canonical captured manifest), only because the weights match
    // the factory pin and the model was captured identically before and after the move.
    if(semantic.executionIdentity(model.capturedBefore)!==semantic.executionIdentity(model.capturedAfter)){
      say(`Recall approval: not written (model files changed during the move). ${LEXICAL}`);return;}
    await writeApproval(JSON.stringify(model.capturedAfter,null,2)+'\n');
    say(`Recall approval: written for the moved model (Recall on by default; ${reason}; model.safetensors matches the factory pin; ${Object.keys(model.capturedAfter.files).length} file checksums) to ${SHOWN_APPROVAL} (mode 0600).`);
    await verifyApproval(model,semantic);
    return;
  }
  // 0003 hardening: write the canonical re-serialisation of the PARSED manifest
  // (the product's own format), never the old raw bytes.
  await writeApproval(JSON.stringify(approval.parsed,null,2)+'\n');
  say(`Recall approval: copied to ${SHOWN_APPROVAL} (mode 0600; ${Object.keys(model.capturedAfter.files).length} file checksums, model id and revision match the moved model).`);
  await verifyApproval(model,semantic);
}
// The same comparison the product's verifyExecutionAssets makes at every use:
// parse the written approval, capture the model at its final path, compare.
async function verifyApproval(model,semantic){
  let ok=false;
  try{
    const approved=semantic.parseExecutionManifest(JSON.parse(await fs.readFile(path.join(parent,'.zeroos',APPROVAL),'utf8')));
    ok=semantic.executionIdentity(approved)===semantic.executionIdentity(await semantic.captureExecutionManifest(model.target));
  }catch{ok=false;}
  if(!ok)refuse(`${SHOWN_APPROVAL} does not verify against the moved Recall model. Nothing is deleted; report this. Everything else completed.`);
  say('Recall check: the approval verifies against the moved model (Recall is on after Start).');
}

async function writeApproval(text){
  const folder=path.join(parent,'.zeroos'),target=path.join(folder,APPROVAL),shown=SHOWN_APPROVAL;
  const bytes=Buffer.from(text,'utf8');
  // The new .zeroos (made by the packaged prepare) must still be private and ours.
  const folderInfo=await fs.lstat(folder).catch(()=>null);
  if(!folderInfo||folderInfo.isSymbolicLink()||!folderInfo.isDirectory()||folderInfo.uid!==process.getuid()||(folderInfo.mode&0o077)!==0)
    refuse('~/zeroos-qualification/.zeroos is not a private folder owned by you (mode 0700); the Recall approval was not written. Everything else completed.');
  if(await lexists(target))refuse(`${shown} already exists and is never overwritten; the Recall approval was not copied. Everything else completed.`);
  let handle;
  try{handle=await fs.open(target,'wx',0o600);}
  catch{refuse(`${shown} could not be created (it is never overwritten); the Recall approval was not copied. Everything else completed.`);}
  try{await handle.writeFile(bytes);await handle.chmod(0o600);await handle.sync();}
  catch{refuse(`${shown} could not be written completely. Nothing is deleted: move that file aside (mv -n) before running admission. Everything else completed.`);}
  finally{await handle.close();}
  // Make the new directory entry durable.
  const directory=await fs.open(folder,'r');
  try{await directory.sync();}finally{await directory.close();}
  const info=await fs.lstat(target),back=await fs.readFile(target);
  if(!info.isFile()||(info.mode&0o777)!==0o600||!back.equals(bytes))refuse(`${shown} could not be verified after the write. Everything else completed.`);
}

async function checkVenv(directory,targetDirectory){
  // A venv is not relocatable: it may only return to the path it was created for,
  // and its base Python (pyvenv.cfg home) must still exist.
  let text;
  try{const info=await fs.lstat(path.join(directory,'pyvenv.cfg'));if(!info.isFile()||info.size>4096)throw new Error();text=await fs.readFile(path.join(directory,'pyvenv.cfg'),'utf8');}
  catch{refuse('The MLX runtime has no readable pyvenv.cfg; it is not a virtual environment this command can move. Nothing changed.');}
  const {parsePyvenv}=await import('../server/runtimePreflight.ts');
  const cfg=parsePyvenv(text);
  if(!cfg.home||!path.isAbsolute(cfg.home)||!(await fs.stat(cfg.home).catch(()=>null))?.isDirectory())
    refuse('The base Python that the MLX runtime points to (pyvenv.cfg home) is missing. The runtime must be re-provisioned; nothing changed.');
  // F6: Python >= 3.11 always records `command`. If it is present it must name
  // exactly the target path (which may contain spaces); anything else refuses.
  if(cfg.command===undefined)return 'creation path not recorded (warning: older Python); base Python present';
  if(venvDestination(cfg.command)!==path.resolve(targetDirectory))
    refuse('The MLX runtime was created for a different path than ~/zeroos-qualification/data/runtime/mlx, or its recorded creation command is not understood; it cannot be moved there. Nothing changed.');
  return 'created for this exact path';
}
// The destination of `<python> -m venv [options] <dir>` as written by CPython venv
// (unquoted, so it may contain spaces). null when it cannot be read unambiguously.
const VENV_FLAGS=new Set(['--system-site-packages','--symlinks','--copies','--clear','--upgrade','--without-pip','--upgrade-deps','--without-scm-ignore-files']);
function venvDestination(command){
  const match=/(?:^|\s)-m\s+venv\s+(.+)$/.exec(command);
  if(!match)return null;
  const words=match[1].split(' ');
  while(words.length&&VENV_FLAGS.has(words[0]))words.shift();
  const destination=words.join(' ');
  if(!destination||destination.startsWith('-')||!path.isAbsolute(destination)||destination!==destination.trim())return null;
  return path.resolve(destination);
}

async function preflight(pythonPath,probe){
  const {runRuntimePreflight}=await import('../server/runtimePreflight.ts');
  return runRuntimePreflight({pythonPath,workerPath:path.join(release,'server','mlxRuntimeWorker.py'),rootAuthority:'selected',probe});
}

// Rename one item into the new root. Returns null on success, else why it was not moved.
async function moveItem(item,root){
  let directory=root;
  for(const part of path.dirname(item.relative).split('/')){
    directory=path.join(directory,part);
    if(!(await lexists(directory)))await fs.mkdir(directory,{mode:0o700});
    const info=await fs.lstat(directory);
    if(info.isSymbolicLink()||!info.isDirectory())return {text:`${show(directory)} is not a real folder`,short:`${show(directory)} is not a real folder`};
  }
  if((await fs.stat(path.dirname(item.target))).dev!==item.identity[0])
    return {text:'The new root is on a different volume than the aside folder (this command never copies)',short:'new root is on a different volume; never copied'};
  // F3: the existence check is the last step before rename (Node has no
  // RENAME_NOREPLACE; rename(2) would silently replace an empty folder). Only this
  // process writes in the new 0700 root, so the remaining window is a few
  // syscalls; a replaced folder could only be empty (no data can be lost).
  if(await lexists(item.target))return {text:`${show(item.target)} already exists in the new root`,short:`${show(item.target)} already exists in the new root`};
  try{await fs.rename(item.source,item.target);}
  catch(error){
    if(error?.code==='EXDEV')return {text:`${item.label} is on a different volume; rename refused and nothing was copied. It is still in the aside folder`,short:'different volume; rename refused, nothing copied'};
    const code=typeof error?.code==='string'?error.code:'error';
    return {text:`${item.label} could not be moved (${code}); it is still in the aside folder`,short:`rename failed: ${code}`};
  }
  return null;
}

async function main(){
  const options=parseArguments(process.argv.slice(2));
  if(!path.isAbsolute(home))refuse('HOME is not an absolute path.');
  // F8: Node reads HOME; the packaged Python also requires HOME == pw_dir. Check it
  // here too so a dry run never reports a plan for another home.
  let accountHome=null;try{accountHome=os.userInfo().homedir;}catch{accountHome=null;}
  if(typeof accountHome!=='string'||!path.isAbsolute(accountHome)||path.resolve(accountHome)!==path.resolve(home))
    refuse("HOME is not this account's home folder (account database). Run as your normal user without changing HOME. Nothing was changed.");
  say(options.dryRun?'zeroOS fresh setup: DRY RUN (nothing will be created, moved or changed)':'zeroOS fresh setup');
  const production=await productionPlan(options.freshOnly);
  // (1) Target must be absent; qualification prepare refuses any existing parent or config.
  const existing=await fs.lstat(parent).catch(()=>null);
  // Refused whether empty or not (Coordinator ruling on U28 Q4).
  if(existing&&production)refuse(shown()+' already exists. A fresh layout-2 setup never reuses or converts an existing workspace or data root (no migration). Move it aside first (mv -n). Nothing was changed.');
  if(existing)refuse(shown()+' already exists. Move it aside first (mv -n). Nothing was changed.');
  say(`New root:   ${shown()} (data ${shown()}/data, config ${shown()}/.zeroos)`);
  if(production)say('Layout:     2, created fresh for the schema-3 production profile (workspace from identity.workspace; no transition, no migration)');
  // (2) Aside folder and what may come back from it.
  // Finder's first-time Setup must never search for or reuse historical assets.
  // The existing explicit assisted-reuse path retains its original behavior.
  const {aside,ignored}=options.freshOnly?{aside:null,ignored:[]}:await findAside(options.from);
  const semantic=await import('../server/semanticExecution.ts');
  const modelRelative='models/recall/'+semantic.SEMANTIC_MODEL_DIRECTORY;
  const items=[
    {key:'runtime',label:'MLX runtime',relative:'runtime/mlx'},
    {key:'model',label:'Recall model',relative:modelRelative},
  ];
  if(!aside){
    say(options.freshOnly
      ?'Aside:      not inspected (fresh-only Setup). The MLX runtime and models must be provisioned separately.'
      :'Aside:      none found (~/zeroos-qualification.pre-rb3-*). A fresh root is created; the MLX runtime and models must be provisioned and downloaded again.');
  }else{
    say(`Aside:      ${show(aside)}`+(ignored.length?` (${ignored.length} folder(s) named zeroos-qualification.pre-rb3-* ignored: stamp is not YYYYMMDD-HHMM)`:''));
    const homeDevice=(await fs.stat(home)).dev;
    for(const item of items){
      item.source=await realDirectoryChain(aside,item.relative);
      item.target=path.join(dataRoot,...item.relative.split('/'));
      if(!item.source){say(`${item.label}: not in the aside folder; it must be provisioned/downloaded again.`);continue;}
      const info=await fs.lstat(item.source);
      if(info.dev!==homeDevice)refuse(`${item.label} in ${show(aside)} is on a different volume than ~. This command never copies; nothing changed.`);
      item.identity=[info.dev,info.ino];
      item.before=await treeInventory(item.source);
      if(item.key==='model'){
        const captured=await checkModel(item.source,semantic);
        const reason=approvalMismatch(await readApproval(aside),captured,semantic);
        item.capturedBefore=captured;
        item.check={pin:'model.safetensors sha256 matches the factory pin'};
        item.approvalPlan=!reason?`all ${Object.keys(captured.files).length} approved file checksums match; will be copied to ${SHOWN_APPROVAL} (mode 0600)`
          :`will be written for the moved model (Recall on by default; ${reason}; model.safetensors matches the factory pin) to ${SHOWN_APPROVAL} (mode 0600)`;
      }
      else{
        item.check={venv:await checkVenv(item.source,item.target)};
        // Filesystem checks only here: the probe runs after the move, at the final path.
        const result=await preflight(path.join(item.source,'bin','python'),false);
        if(!result.ok)refuse(`MLX runtime preflight failed before the move (${result.code}). It was not moved; nothing changed.`);
      }
      say(`${item.label}: ${show(item.source)} -> ${show(item.target)}  [${item.before.files} files, ${size(item.before.bytes)}, inventory ${item.before.digest.slice(0,16)}]`);
    }
  }
  say('Not moved:  everything else in the aside folder stays there (people, Identity, sessions, conversations, keys, configuration).');
  if(options.dryRun){
    for(const item of items)if(item.check)say(`Check ${item.label}: `+Object.values(item.check).join('; '));
    const model=items.find(item=>item.key==='model');
    say('Recall approval: '+(model?.approvalPlan??`not copied (${aside?'Recall model not in the aside folder':'no aside folder'}). ${LEXICAL}`));
    const binding=await fs.lstat(path.join(release,'qualification-build.json')).catch(()=>null);
    if(!binding?.isFile()&&!production)refuse('This release is not a bound qualification package (qualification-build.json missing); the real run would refuse. Nothing changed.');
    say('Dry run complete: nothing was created, moved or changed.');
    return;
  }
  // Fresh root first: the product owns its layout; moves come only after finish.
  const root=production?owned('qualification.py',['prepare'],'Qualification refused: '):invoke('prepare');
  // F7: check the selected root before anything is created inside it.
  if(root!==dataRoot)refuse('The packaged qualification setup selected an unexpected data root; nothing was created in it and nothing was moved back.');
  // Use the normal root owner while the exclusive synthetic root is still empty.
  // Identity initialization would otherwise make create() correctly refuse it.
  const {create}=await import('../server/dataRoot.ts');
  const created=await create(root);
  if(!created.ok)throw new Error(created.error.message);
  // These service directories are lazy in ordinary startup but required by the
  // existing complete-backup layout. No service records or grants are fabricated.
  for(const name of ['coding','continuity','deployment','knowledge','permissions'])
    await fs.mkdir(path.join(root,name),{mode:0o700});
  const {initializeIdentityStore}=await import('../server/identity.ts');
  // 205 S8-a D1 (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8): a production release that carries the
  // Personal package marker (a regular file; the packaged owner checked its binding) gets the store WITH the remote section, as
  // personalPreview.ts initializeSelectedIdentity does on the native path. The profile is never written here: it turns
  // services on at every Start, so the Supervisor publishes it in-app. The remote section alone turns nothing on.
  const personalAccess=production&&(await fs.lstat(path.join(release,'personal-access.json')).catch(()=>null))?.isFile()===true;
  await initializeIdentityStore(path.join(root,'identity'),{remotePreview:personalAccess});
  if(production){
    const record=owned('qualification.py',['finish'],'Qualification refused: ');
    if(record.schema!==3||record.layoutVersion!==2||record.root!==dataRoot)refuse('The packaged setup did not report a fresh layout-2 root. Nothing was moved back.');
    await readBackLayout2(root);
  }else invoke('finish');
  console.log('Synthetic Identity initialized. No service or app started.');
  const moved=items.filter(item=>item.source);
  if(!moved.length){await copyApproval(aside,null,semantic);say('Fresh setup complete. Nothing to move back; the MLX runtime and models will need to be provisioned/downloaded.');return;}
  // (2) Same-volume renames to the identical relative paths. No copy fallback.
  // F2: once one item has been renamed, a later refusal must not hide that: stop
  // moving, then report exactly what moved and what did not (exit 1, no deletion).
  const failures=[],done=[];
  for(const item of moved){
    const reason=await moveItem(item,root);
    if(reason){
      if(!done.length)refuse(`${reason.text}; ${item.label} was not moved. Nothing was moved.`);
      throw new Refusal(`Partial move. Moved: ${done.join(', ')}. Not moved: ${moved.slice(moved.indexOf(item)).map(rest=>`${rest.label} (${rest===item?reason.short:'not attempted'})`).join(', ')}; it is still in the aside folder.${failures.length?' Verification failed: '+failures.join('; ')+'.':''} Nothing was deleted. Report this; each moved item can be moved back by hand.`);
    }
    done.push(item.label);
    // (3) Verify at the final path.
    const info=await fs.lstat(item.target);
    if(info.dev!==item.identity[0]||info.ino!==item.identity[1]){failures.push(`${item.label}: folder identity changed`);continue;}
    item.after=await treeInventory(item.target);
    if(item.after.digest!==item.before.digest){failures.push(`${item.label}: inventory digest differs after the move`);continue;}
    if(item.key==='model'){
      try{item.capturedAfter=await checkModel(item.target,semantic);}catch{failures.push(`${item.label}: factory pin check failed after the move`);continue;}
    }else{
      const result=await preflight(path.join(item.target,'bin','python'),true);
      if(!result.ok){failures.push(`${item.label}: runtime preflight ${result.code}`);continue;}
      if(result.warnings.includes('MLX_RUNTIME_RELOCATED')){failures.push(`${item.label}: runtime preflight MLX_RUNTIME_RELOCATED`);continue;}
      item.check.preflight=`runtime preflight OK (Python ${result.pythonVersion}, mlx/mlx_lm/transformers present)`;
    }
    say(`Moved ${item.label}: ${item.after.files} files, ${size(item.after.bytes)}, same folder (rename), inventory ${item.after.digest.slice(0,16)} unchanged; `+Object.values(item.check).join('; '));
  }
  if(failures.length)throw new Refusal('Moved, but verification failed: '+failures.join('; ')+'. Nothing was deleted. Report this; each moved item can be moved back by hand.');
  await copyApproval(aside,moved.find(item=>item.key==='model'),semantic);
  say('Not touched: the shared model download cache (~/.cache/huggingface by default) with the chat, vision and image models.');
  say('Fresh setup complete.');
}

// FIX-B1: schema-3 production only. Read-only: the packaged owner's plan (identity.workspace, layout 2). Null otherwise,
// so a qualification (schema 1/2) package keeps exactly its earlier steps and output.
async function productionPlan(freshOnly){
  if(await lexists(path.join(release,'qualification-build.json')))return null;
  const marker=await fs.lstat(path.join(release,'identity-build.json')).catch(()=>null);
  if(!marker?.isFile())return null;
  const plan=owned('qualification.py',['plan'],'Qualification refused: ');
  if(plan.schema!==3||plan.layoutVersion!==2)return null;
  const zero=path.join(home,'ZeroOS');
  if(freshOnly&&plan.workspace==='ZeroOS'&&plan.parent===zero&&plan.root===path.join(zero,'data')){parent=zero;dataRoot=plan.root;}
  if(plan.parent!==parent||plan.root!==dataRoot)refuse(`The installed profile names ~/${plan.workspace} as its workspace (identity.workspace); this setup creates ~/zeroos-qualification only. Nothing was changed.`);
  return plan;
}

// FIX-B1: the fresh root must read back as layout 2 through both product readers, bound to the new Identity store.
async function readBackLayout2(root){
  const {readContentLayout,assertSelectedContentLayout}=await import('../server/contentLayout.ts');
  const layout=readContentLayout(root,2);assertSelectedContentLayout(root,2);
  const store=JSON.parse(await fs.readFile(path.join(root,'identity','store.json'),'utf8'));
  if(layout.layoutVersion!==2||layout.storeId!==store.storeId||layout.epoch!==store.epoch||layout.partitions?.length!==0)refuse('The fresh layout-2 root does not read back bound to the new Identity store. Nothing was moved back.');
  const selected=owned('identity_selection.py',['check'],'Identity selection refused: ');
  if(selected.root!==root||selected.scope!=='production')refuse('Identity selection did not select the fresh layout-2 root. Nothing was moved back.');
  say('Layout 2:   content-layout.json, .zeroos-root.json and config.json created fresh and bound to the new Identity store (read back: contentLayout.ts and identity_selection.py).');
}

// F9: compare canonical paths, so a release reached through a link still runs as the CLI.
const canonical=file=>{try{return realpathSync(file);}catch{return null;}};
const cli=Boolean(process.argv[1])&&canonical(process.argv[1])!==null&&canonical(process.argv[1])===canonical(fileURLToPath(import.meta.url));
try{await main();}
catch(error){
  if(!cli)throw error;
  const text=error instanceof Refusal?error.message:'unexpected error ('+String(error?.message??error).split('\n')[0].slice(0,300)+')';
  console.error('Setup refused: '+text.split(home+path.sep).join('~'+path.sep));
  process.exitCode=1;
}
