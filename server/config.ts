import {discardOwnedStage} from './lifecycleStoreIO.js';
import {assertSelectedContentLayout} from './contentLayout.js';
import {requiredIdentityBinding} from './identitySelection.js';
import { qualificationConfigurationDirectory } from './qualification.js';
import { assertQualificationRoot } from './qualification.js';
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

import {parseExternalDataRoot,parsePrivateConnection,type PrivateConnectionProfile,type ExternalDataRoot} from '../shared/contracts/privateConnection.js';
import sync from 'node:fs';
import type {RequiredRootBinding} from './identitySelection.js';
export type ZeroOSConfig = { dataRoot: string; layoutVersion: number;privateConnection?:PrivateConnectionProfile;externalRoot?:ExternalDataRoot };
import { ConfigurationError } from "./configErrors.js";
export { ConfigurationError } from "./configErrors.js";
// Resolved at first use, never at module load (install order, 69120): the U28 setup imports this module (through
// semanticExecution.ts and dataRoot.ts) before any workspace exists or is selected. The first successful resolution is
// kept for the life of the process, exactly as the former load-time constant was. An unselected installed Identity
// release still refuses here (qualification.ts); there is no ~/.zeroos default.
let configDirectory: string | null = null;
function configDir(): string { return configDirectory ??= qualificationConfigurationDirectory(); }
function configFile(): string { return path.join(configDir(), "config.json"); }
export const DEFAULT_CONFIG: ZeroOSConfig = {
  dataRoot: path.join(os.homedir(), "ZeroOS"), layoutVersion: 1,
};
function ioError(error: unknown, operation: string): ConfigurationError {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return new ConfigurationError(code === "EACCES" || code === "EPERM" ? "permission" : "io",
    `${operation} failed${typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? ` (${code})` : ""}.`);
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validRoot(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0")
    && (path.isAbsolute(value) || value === "~" || value.startsWith("~/"));
}
function validate(value: unknown, kind: "invalid_schema" | "invalid_write"): ZeroOSConfig {
  if (!record(value) || !validRoot(value.dataRoot)) {
    throw new ConfigurationError(kind, "dataRoot must be a nonblank absolute or home-relative path.");
  }
  // Compatibility with older root-only records: omission means layout 1.
  // An explicitly supplied invalid version never selects a default.
  const layoutVersion = Object.hasOwn(value, "layoutVersion") ? value.layoutVersion : 1;
  if (layoutVersion !== 1 && layoutVersion !== 2) throw new ConfigurationError(kind, "Only layoutVersion 1 or 2 is supported.");
  const dataRoot = value.dataRoot === "~" ? os.homedir()
    : value.dataRoot.startsWith("~/") ? path.join(os.homedir(), value.dataRoot.slice(2)) : value.dataRoot;
  assertQualificationRoot(dataRoot);
  {try{assertSelectedContentLayout(dataRoot,layoutVersion);}catch{throw new ConfigurationError(kind,'Content layout is unavailable or inconsistent.');}}
  if(Object.keys(value).some(k=>!['dataRoot','layoutVersion','privateConnection','externalRoot'].includes(k)))throw new ConfigurationError(kind,'Unknown configuration fields.');
  const profile=Object.hasOwn(value,'privateConnection')?parsePrivateConnection(value.privateConnection,true) as PrivateConnectionProfile:undefined;
  const externalRoot=Object.hasOwn(value,'externalRoot')?parseExternalDataRoot(value.externalRoot,dataRoot,layoutVersion):undefined;
  if(externalRoot&&!requiredIdentityBinding()?.selection.externalRoot)throw new ConfigurationError(kind,'External data folders require a native selection.');
  return { dataRoot, layoutVersion,...(profile?{privateConnection:profile}:{}),...(externalRoot?{externalRoot}:{}) };
}
export async function readConfig(): Promise<ZeroOSConfig> {
  let raw: string;
  const file = configFile(); // Outside the try: an unselected installed release refuses as itself, not as an I/O fault.
  try { raw = await fs.readFile(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      // A dangling link or a file appearing during the read is not absence.
      try { await fs.lstat(file); }
      catch (probeError) {
        if ((probeError as NodeJS.ErrnoException)?.code === "ENOENT") { requiredIdentityBinding()?.assertConfigurationPresent(false); assertQualificationRoot(DEFAULT_CONFIG.dataRoot); assertSelectedContentLayout(DEFAULT_CONFIG.dataRoot,1); return { ...DEFAULT_CONFIG }; }
        throw ioError(probeError, "Confirming configuration absence");
      }
    }
    throw ioError(error, "Reading configuration");
  }
  requiredIdentityBinding()?.assertConfigurationFile(file,raw);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new ConfigurationError("invalid_json", "Existing configuration is not valid JSON."); }
  return validate(parsed, "invalid_schema");
}
/** Refuse unsafe existing custody; secure creation is not permission to repair it. */
async function assertConfigurationCustody(): Promise<void> {
  for (const [file, directory] of [[configDir(), true], [configFile(), false]] as const) {
    let stat;
    try { stat = await fs.lstat(file); }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue; throw ioError(error, "Checking configuration custody"); }
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0 || await fs.realpath(file) !== file) {
      throw new ConfigurationError("permission", "Existing configuration custody is unsafe; no repair was performed.");
    }
  }
}
export async function writeConfig(patch: Partial<ZeroOSConfig>): Promise<ZeroOSConfig> {
  if (!record(patch) || Object.keys(patch).some(key => key !== "dataRoot" && key !== "layoutVersion")
    || (Object.hasOwn(patch, "dataRoot") && !validRoot(patch.dataRoot))
    || (Object.hasOwn(patch, "layoutVersion") && patch.layoutVersion !== 1)) {
    throw new ConfigurationError("invalid_write", "Expected a configuration patch with valid dataRoot/layoutVersion fields.");
  }
  // Never use this API as accidental repair of an invalid/unreadable record.
  const previous=await readConfig();
  if(previous.layoutVersion!==1)throw new ConfigurationError('invalid_write','Layout2 publication requires the stopped coordinator.');
  if(previous.privateConnection&&patch.dataRoot&&patch.dataRoot!==previous.dataRoot)throw new ConfigurationError('invalid_write','Store-bound profile cannot transfer to another root.');
  const next = validate({ ...previous, ...patch }, "invalid_write");
  if(next.layoutVersion!==1)throw new ConfigurationError('invalid_write','Layout2 publication requires the stopped coordinator.');
  assertQualificationRoot(next.dataRoot);
  await assertConfigurationCustody();
  const temp = `${configFile()}.tmp-${randomUUID()}`;
  let owned: sync.BigIntStats | undefined;
  try {
    await fs.mkdir(configDir(), { recursive: true, mode: 0o700 });
    await assertConfigurationCustody();
    const stage = await fs.open(temp, "wx", 0o600);
    try {
      owned = sync.fstatSync(stage.fd, { bigint: true });
      await stage.writeFile(`${JSON.stringify(next, null, 2)}\n`, "utf8");
      await stage.sync(); // SSE #6: file bytes, then the directory entry.
    } finally { await stage.close(); }
    await fs.rename(temp, configFile());
    const directory = await fs.open(configDir(), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (owned) try { discardOwnedStage(temp, owned); } catch { /* Retain disputed output. */ }
    if (error instanceof ConfigurationError) throw error;
    throw ioError(error, "Writing configuration");
  }
  return next;
}
export function configFilePath(): string { return configFile(); }

/** Called at the existing Identity writer turn under Supervisor's OFF barrier.
 * Small synchronous frontier prevents another JS writer from changing authority
 * between the final proof check and rename. Uncertain publication is never replayed.
 */
export function publishPrivateConnection(binding:RequiredRootBinding,previous:string,profile:PrivateConnectionProfile,frontier:()=>void){
 const file=path.join(binding.selection.configurationDirectory,'config.json');
 binding.assertRoot(binding.selection.root);binding.assertConfigurationFile(file,previous);
 if(sync.readFileSync(file,'utf8')!==previous)throw Error('Configuration changed.');
 const next=nextPrivateConnectionConfig(previous,profile);
 const temporary=file+'.tmp-'+randomUUID();let owned:sync.BigIntStats|undefined,renamed=false;
 try{
  const fd=sync.openSync(temporary,sync.constants.O_CREAT|sync.constants.O_EXCL|sync.constants.O_WRONLY,0o600);
  try {
   owned=sync.fstatSync(fd,{bigint:true});
   sync.writeFileSync(fd,next);sync.fsyncSync(fd);
  } finally {sync.closeSync(fd);}
  binding.assertConfigurationFile(file,previous);if(sync.readFileSync(file,'utf8')!==previous)throw Error('Configuration changed.');frontier();
  // From this point even a failed rename/fsync/readback leaves the live selection closed.
  binding.retireConfiguration();sync.renameSync(temporary,file);renamed=true;
  const directory=sync.openSync(path.dirname(file),sync.constants.O_RDONLY);try{sync.fsyncSync(directory);}finally{sync.closeSync(directory);}
  const stat=sync.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||sync.readFileSync(file,'utf8')!==next)throw Error('Configuration readback unavailable.');
  return next;
 }finally{
  if(owned&&!renamed)try{discardOwnedStage(temporary,owned);}catch{ /* Retain disputed output. */ }
 }
}
/** The exact config.json bytes a profile publication writes (also the digest a staged Connect binds its credentials to). */
export function nextPrivateConnectionConfig(previous:string,profile:PrivateConnectionProfile){
 parsePrivateConnection(profile,true);
 const next=JSON.stringify({...JSON.parse(previous),privateConnection:profile},null,2)+'\n';
 if(Buffer.byteLength(next)>8192)throw Error('Configuration exceeds bound.');
 return next;
}
/** 205 S8-b Connect (gate §5.7 h-i): the same publication as publishPrivateConnection, split so that ONE caller-owned
 *  retirement covers the three renames. stage() and check() run before retirement; commit() only after it, last. */
export function stagePrivateConnection(binding:RequiredRootBinding,previous:string,profile:PrivateConnectionProfile){
 const file=path.join(binding.selection.configurationDirectory,'config.json');
 binding.assertRoot(binding.selection.root);binding.assertConfigurationFile(file,previous);
 if(sync.readFileSync(file,'utf8')!==previous)throw Error('Configuration changed.');
 const next=nextPrivateConnectionConfig(previous,profile),temporary=file+'.tmp-'+randomUUID();let owned:sync.BigIntStats|undefined,renamed=false;
 try{const fd=sync.openSync(temporary,sync.constants.O_CREAT|sync.constants.O_EXCL|sync.constants.O_WRONLY,0o600);
  try{owned=sync.fstatSync(fd,{bigint:true});sync.writeFileSync(fd,next);sync.fsyncSync(fd);}finally{sync.closeSync(fd);}
 }catch(error){if(owned)try{discardOwnedStage(temporary,owned);}catch{/* Retain disputed output. */}throw error;}
 const stage=owned!,prior=sync.lstatSync(file,{bigint:true});
 const verify=(target:string,expected:sync.BigIntStats,bytes:string)=>{
  const s=sync.lstatSync(target,{bigint:true});
  if(!s.isFile()||s.nlink!==1n||s.dev!==expected.dev||s.ino!==expected.ino||s.uid!==expected.uid||
     s.mode!==expected.mode||sync.realpathSync(target)!==target||sync.readFileSync(target,'utf8')!==bytes)throw Error('Configuration stage changed.');
 };
 const files=()=>{verify(file,prior,previous);verify(temporary,stage,next);};
 return Object.freeze({next,
  check(){binding.assertConfigurationFile(file,previous);files();},
  /** Only if the caller never reached its retirement: remove the owned, unpublished stage. */
  discard(){if(!renamed)try{discardOwnedStage(temporary,stage);}catch{/* Retain disputed output. */}},
  commit(){if(renamed)throw Error('Configuration already published.');files();sync.renameSync(temporary,file);renamed=true;
   const directory=sync.openSync(path.dirname(file),sync.constants.O_RDONLY);try{sync.fsyncSync(directory);}finally{sync.closeSync(directory);}
   verify(file,stage,next);},
 });
}
/** Nonsecret references only. No files are created/read; transport must later
 * verify regular-file custody and certificate/key correspondence before start. */
export function privateConnectionCertificatePaths(binding:RequiredRootBinding,profile:PrivateConnectionProfile){
 parsePrivateConnection(profile,true);
 if(profile.certificate.provider!=='external-pem')throw Error('Internal TLS has no PEM custody.');
 const base=path.join(binding.selection.workspaceParent,'.zeroos-private-connection',profile.storeId);
 const overlaps=(a:string,b:string)=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/');
 if(overlaps(base,binding.selection.root)||overlaps(base,binding.selection.configurationDirectory))throw Error('Certificate custody overlaps backed-up state.');
 for(let p=base;p!==path.dirname(p);p=path.dirname(p)){const s=sync.lstatSync(p,{throwIfNoEntry:false});if(s&&(s.isSymbolicLink()||!s.isDirectory()||sync.realpathSync(p)!==p))throw Error('Unsafe certificate custody.');}
 return {directory:base,certificate:path.join(base,profile.certificate.certificate),privateKey:path.join(base,profile.certificate.privateKey)};
}
