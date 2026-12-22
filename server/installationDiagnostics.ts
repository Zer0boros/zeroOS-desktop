import fs, {constants as fdFlags} from 'node:fs/promises';
import path from 'node:path';
import {systemLogLevel} from './systemLogs.js';
import {
  INSTALLATION_FAILURES, INSTALLATION_STATES, INSTALLATION_STEPS, parseInstallationDiagnostics,
  type InstallationDiagnostics, type InstallationEvent,
} from '../shared/contracts/installationDiagnostics.js';

const RECEIPT_NAME = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;
const MAX_BYTES = 8192;
const HISTORY_KEYS = ['version','binding','steps','state','intent','undone','failure','identities'] as const;
const UNAVAILABLE = {history:'unavailable', events:[]} as const;
type HistoryProjection = Pick<InstallationDiagnostics,'history'|'events'>;

// Mirrors the closed Part 1 journal frontier. This projection cannot authorize a replay.
const retainPair = ['retain-controller','retain-viewer'];
const pairedPublication = ['publish-inventory','publish-runtime','publish-viewer'];
const order1 = [[],pairedPublication.concat('publish-controller'),retainPair.concat(pairedPublication,'publish-controller')].map(order=>order.join(','));
const order2 = [...order1,...[[],retainPair].flatMap(pair=>[[],['retain-zvid']].map(component=>
    [...pair,...component,...pairedPublication,'publish-zvid','publish-controller'].join(',')))];
const unsignedInteger=(value:unknown):value is number=>typeof value==='number' && Number.isSafeInteger(value) && value>=0;

export function pairedStudioDiagnosticsSession(session: {
  audience?:string;hostCeiling?:string;context?:string;principal?:string;
} | undefined): boolean {
  return session?.audience==='host-local' && session.hostCeiling==='content' &&
    session.context==='personal' && session.principal==='studio';
}

function projectReceipt(value: unknown): InstallationEvent {
  if (!value || typeof value !== 'object') throw Error('Invalid installer receipt');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== HISTORY_KEYS.length || !HISTORY_KEYS.every(key=>Object.hasOwn(row,key))
      || (row.version!==1 && row.version!==2) || typeof row.binding!=='string' || !/^[a-f0-9]{64}$/.test(row.binding)
      || !Array.isArray(row.steps) || row.steps.length > 8 || !row.steps.every(step=>INSTALLATION_STEPS.includes(step))
      || !(row.version===1?order1:order2).includes(row.steps.join(','))
      || !Array.isArray(row.identities) || row.identities.length!==row.steps.length
      || !row.identities.every(id=>Array.isArray(id) && id.length===2 && id.every(unsignedInteger))
      || new Set(row.identities.map(id=>id.join(':'))).size!==row.identities.length
      || !INSTALLATION_STATES.includes(row.state as InstallationEvent['state'])
      || !(row.failure===null || INSTALLATION_FAILURES.includes(row.failure as NonNullable<InstallationEvent['failure']>))
      || !unsignedInteger(row.intent) || row.intent>row.steps.length
      || !unsignedInteger(row.undone) || row.undone>row.intent) throw Error('Invalid installer receipt');

  const {version,steps,intent,undone}=row;
  const state = row.state as InstallationEvent['state'], failure = row.failure as InstallationEvent['failure'];
  const startupFailure = failure?.startsWith('startup-') || failure==='selection-changed';
  const done = intent===steps.length, neverFailed = undone===0 && failure===null;
  const appRecovery = version===2 && steps.length>0 && done && undone===0 && failure==='selection-changed';
  const consistent:Record<InstallationEvent['state'],boolean> = {
    prepared:intent===0 && neverFailed, publishing:intent>0 && neverFailed,
    'checking-startup':version===2 && done && neverFailed, committed:done && neverFailed,
    'rolling-back':failure!==null, 'rollback-incomplete':failure!==null,
    'rolled-back':failure!==null && intent===undone, 'preparation-failed':steps.length===0 && failure==='preparation',
    'restoring-apps':appRecovery, 'apps-restored':appRecovery,
  };
  if (!consistent[state] || (steps.length===0)!==(state==='preparation-failed')
      || (steps.length>0 && failure==='preparation') || (version===1 && startupFailure)) throw Error('Invalid installer receipt');
  const step = state==='checking-startup'||startupFailure?'startup-check':intent?steps[intent-1]:'prepare';
  const reversed = state==='apps-restored'
    ? steps.filter(step=>['retain-controller','retain-viewer','publish-viewer','publish-controller'].includes(step)).length
    : undone;
  return {state,step,failure,reversed};
}

/** Only the bound account may be passed by composition. Never reads runtime logs or the data root. */
export async function readInstallationHistory(home: string, check: () => void): Promise<HistoryProjection> {
  const history = path.join(home,'Library','Application Support','zeroOS','installer-history');
  try {
    const directory = await fs.lstat(history);
    if (!directory.isDirectory() || directory.uid!==process.getuid?.() || (directory.mode&0o777)!==0o700
        || await fs.realpath(history)!==history) throw Error('Installer history unavailable');
    const files: Array<{name:string; modified:number}> = [];
    const scan = await fs.opendir(history);
    let seen = 0;
    for await (const entry of scan) {
      check();
      if (++seen > 256) throw Error('Installer history exceeds observation budget');
      if (!RECEIPT_NAME.test(entry.name)) continue;
      if (!entry.isFile()) throw Error('Installer receipt is unavailable');
      const checkFile = await fs.lstat(path.join(history,entry.name));
      files.push({name:entry.name,modified:checkFile.mtimeMs});
    }
    const events: InstallationEvent[] = [];
    files.sort((a,b)=>b.modified-a.modified || a.name.localeCompare(b.name));
    for (const entry of files.slice(0,8)) {
      check();
      const file = path.join(history,entry.name);
      const handle = await fs.open(file,fdFlags.O_RDONLY | fdFlags.O_NOFOLLOW | fdFlags.O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.uid!==directory.uid || info.nlink!==1 || (info.mode&0o777)!==0o600
            || info.size===0 || info.size>MAX_BYTES || info.mtimeMs!==entry.modified) throw Error('Invalid installer receipt');
        const bytes = Buffer.alloc(info.size);
        const read = await handle.read(bytes,0,bytes.length,0);
        const end = await fs.lstat(file);
        if (read.bytesRead!==info.size || end.ino!==info.ino || end.dev!==info.dev || end.size!==info.size
            || end.mtimeMs!==info.mtimeMs || end.ctimeMs!==info.ctimeMs) throw Error('Installer receipt changed');
        events.push(projectReceipt(JSON.parse(bytes.toString('utf8'))));
      } finally { await handle.close(); }
    }
    const endDirectory = await fs.lstat(history);
    if (endDirectory.ino!==directory.ino || endDirectory.dev!==directory.dev || endDirectory.ctimeMs!==directory.ctimeMs
        || await fs.realpath(history)!==history) throw Error('Installer history changed');
    check();
    return {history:'available',events};
  } catch (error) {
    check(); // Access loss can never become a successful unavailable observation.
    if ((error as NodeJS.ErrnoException).code==='ENOENT') {
      // A fresh install has no history folder.
      try { await fs.lstat(history); } catch (missing) {
        if ((missing as NodeJS.ErrnoException).code==='ENOENT') return {history:'available',events:[]};
      }
    }
    return {history:UNAVAILABLE.history,events:[]};
  }
}

/** Read the bounded tail of the selected Supervisor log and return only severity counts. */
export async function readRecoveryLogSummary(configuration: string, check: () => void): Promise<InstallationDiagnostics['recoveryLog']> {
  const file = path.join(configuration,'recovery.log'), max = 32768;
  try {
    const parent = await fs.lstat(configuration);
    if (!parent.isDirectory() || parent.uid!==process.getuid?.() || await fs.realpath(configuration)!==configuration) return null;
    const handle = await fs.open(file,fdFlags.O_RDONLY|fdFlags.O_NOFOLLOW|fdFlags.O_NONBLOCK);
    try {
      const info=await handle.stat();
      if (!info.isFile() || info.nlink!==1 || info.uid!==parent.uid || (info.mode&0o022)!==0) return null;
      const bytes=Buffer.alloc(Math.min(max,info.size)), offset=info.size-bytes.length;
      const result=await handle.read(bytes,0,bytes.length,offset);
      const end=await fs.lstat(file);
      const endParent=await fs.lstat(configuration);
      if (result.bytesRead!==bytes.length || end.ino!==info.ino || end.dev!==info.dev ||
          end.size!==info.size || end.ctimeMs!==info.ctimeMs || end.mtimeMs!==info.mtimeMs ||
          endParent.ino!==parent.ino || endParent.dev!==parent.dev ||
          await fs.realpath(configuration)!==configuration) return null;
      const lines=bytes.toString('utf8').split(/\r?\n/);
      if (offset>0) lines.shift();
      const counts={errors:0,warnings:0};
      for (const line of lines) {
        const level=systemLogLevel(line);
        if (level==='ERROR') counts.errors++;
        else if (level==='WARN') counts.warnings++;
      }
      check();
      return counts;
    } finally {await handle.close();}
  } catch (error) {
    check();
    return (error as NodeJS.ErrnoException).code==='ENOENT'?{errors:0,warnings:0}:null;
  }
}

export async function collectInstallationDiagnostics(
  authority: {home:string;configuration:string;root:string;check:()=>void},
  observe: () => Pick<InstallationDiagnostics,'lifecycle'|'models'|'startupErrors'>,
  recentReplies: (root:string) => Promise<InstallationDiagnostics['replies']>,
): Promise<InstallationDiagnostics> {
  authority.check();
  const [history,recoveryLog,replies] = await Promise.all([
    readInstallationHistory(authority.home,authority.check),
    readRecoveryLogSummary(authority.configuration,authority.check),
    recentReplies(authority.root),
  ]);
  authority.check();
  return parseInstallationDiagnostics({version:1,...observe(),...history,replies,recoveryLog});
}
