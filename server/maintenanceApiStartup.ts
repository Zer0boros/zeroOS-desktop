/** Disposable in-process custody for the actual API entry. The deployed launcher never calls it. */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import http, { type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { requireMaintenanceFixtureRoot, requirePrivateFixtureDirectory } from "../scripts/installer-fixture-scope.mjs";

type ListenerFacts = Readonly<{ pid: number; address: "127.0.0.1"; port: number }>;
type FixtureOwner = Readonly<{
  authorize: (facts: ListenerFacts) => Promise<boolean>;
  verifyDurableOpen: (facts: ListenerFacts) => Promise<boolean>;
}>;
type Transport = Readonly<{
  server: http.Server;
  port: number;
  localMaintenance: boolean;
  register: (handler: RequestListener, ready: () => void) => void;
}>;

const scope = new AsyncLocalStorage<Transport>();
export const stagedApiTransport = () => scope.getStore();
let gateClaimed = false;

const host = "127.0.0.1";
const body = Buffer.from('{"state":"maintenance"}');
const closedHeaders = {"Content-Type":"application/json", "Content-Length":String(body.length),
  "Cache-Control":"no-store", Connection:"close", "Retry-After":"10"};
const rawClosed = Buffer.concat([Buffer.from("HTTP/1.1 503 Service Unavailable\r\n" +
  Object.entries(closedHeaders).map(([name,value])=>name+": "+value+"\r\n").join("") + "\r\n"), body]);
const refuse = () => new Error("The staged API could not verify its open authorization.");

function closed(_req: IncomingMessage, res: ServerResponse) {
  res.writeHead(503,closedHeaders);
  res.end(body);
}

// Mirrors the selection markers in qualification.ts and identitySelection.ts.
const releaseMarkers = ["backend-release.json", "identity-build.json", "personal-access.json",
  "personal-preview.json", "qualification-build.json"] as const;

async function emptyDirectory(directory: string) {
  const dir = await opendir(directory);
  try { return await dir.read() === null; }
  finally { await dir.close(); }
}

async function assertFixtureRoot(root: string) {
  try {
    requireMaintenanceFixtureRoot(root);
    requirePrivateFixtureDirectory(path.join(root,"home"));
    requirePrivateFixtureDirectory(path.join(root,"tmp"));
  } catch { throw refuse(); }
  const source=path.resolve(fileURLToPath(new URL("..",import.meta.url)));
  const packagedRoot=path.join(root,"home","Library","Application Support","zeroOS","releases");
  const packaged=path.relative(packagedRoot,source).split(path.sep);
  const installedFixture=packaged.length===2 && /^[0-9a-f]{64}$/.test(packaged[0]) && packaged[1]==="api";
  const home=path.join(root,installedFixture?"api-home":"home"), tmp=path.join(root,"tmp");
  if (installedFixture) {
    try { requirePrivateFixtureDirectory(home); }
    catch { throw refuse(); }
  }
  if (!source.startsWith("/private/tmp/") || await realpath(source)!==source
      || os.homedir()!==home || path.resolve(os.tmpdir())!==tmp
      || !await emptyDirectory(home)) throw refuse();
  // An installed profile selects OS-account state, independent of HOME. Fixed
  // leaf probes also refuse malformed entries and dangling marker links.
  for (const marker of releaseMarkers) {
    const absent = await lstat(path.join(source,marker)).then(()=>false,(error: unknown)=>
      (error as NodeJS.ErrnoException).code==="ENOENT");
    if (!absent) throw refuse();
  }
}

export async function listenStagedApiFixture(root: string, owner: FixtureOwner) {
  return listenClosed({check:()=>assertFixtureRoot(root),owner,port:0,localMaintenance:false});
}

export async function listenStagedInstalledApi(release: string, inventorySha256: string, owner: FixtureOwner) {
  const account=os.userInfo();
  const installed=path.join(account.homedir,"Library","Application Support","zeroOS","releases");
  const source=path.resolve(fileURLToPath(new URL("..",import.meta.url)));
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(release) || !/^[a-f0-9]{64}$/.test(inventorySha256)
      || account.uid<=0 || process.getuid?.()!==account.uid || source!==path.join(installed,release)) throw refuse();
  async function check() {
    if (await realpath(source)!==source || await realpath(installed)!==installed) throw refuse();
    const proof=path.join(installed,release+".inventory.json");
    const file=await open(proof,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const first=await file.stat({bigint:true});
      if (!first.isFile() || first.uid!==BigInt(account.uid) || first.nlink!==1n
          || (first.mode&0o022n)!==0n || first.size<1n || first.size>16n*1024n*1024n) throw refuse();
      const bytes=Buffer.alloc(Number(first.size)+1);
      const {bytesRead}=await file.read(bytes);
      const last=await lstat(proof,{bigint:true});
      if (bytesRead!==Number(first.size) || first.dev!==last.dev || first.ino!==last.ino
          || first.size!==last.size || first.ctimeNs!==last.ctimeNs
          || createHash("sha256").update(bytes.subarray(0,bytesRead)).digest("hex")!==inventorySha256) throw refuse();
    } finally { await file.close(); }
    const {selectRequiredIdentity}=await import("./identitySelection.js");
    if (selectRequiredIdentity()?.selection.scope!=="production") throw refuse();
  }
  return listenClosed({check,owner,port:8787,localMaintenance:true});
}

async function listenClosed({check,owner,port,localMaintenance}: {
  check:()=>Promise<void>; owner:FixtureOwner; port:number; localMaintenance:boolean;
}) {
  await check();
  if (gateClaimed || typeof owner?.authorize!=="function" || typeof owner.verifyDurableOpen!=="function") throw refuse();
  gateClaimed=true;
  const authorize=owner.authorize, verifyDurableOpen=owner.verifyDurableOpen;
  let phase: "closed" | "opening" | "open" | "retired" = "closed";
  let handler: RequestListener = closed;
  const server = http.createServer((req,res)=>handler(req,res));
  const rejectUpgrade = (_req: IncomingMessage, socket: Duplex) => {
    if (phase==="open") socket.destroy();
    else socket.end(rawClosed);
  };
  server.on("upgrade",rejectUpgrade);
  server.on("connect",rejectUpgrade);
  server.on("checkContinue",(req,res)=>{
    if (phase==="open") res.writeContinue();
    handler(req,res);
  });
  server.on("checkExpectation",(req,res)=>{
    if (phase!=="open") closed(req,res);
    else { res.writeHead(417); res.end(); }
  });
  await new Promise<void>((resolve,reject)=>{
    server.once("error",reject);
    server.listen(port,host,()=>{
      server.removeListener("error",reject);
      resolve();
    });
  });
  const address=server.address();
  if (!address || typeof address==="string" || address.address!==host) throw refuse();
  const facts=Object.freeze({pid:process.pid,address:host,port:address.port} as const);

  let registration: {handler:RequestListener;ready:()=>void} | undefined;
  const transport: Transport = Object.freeze({
    server,port:facts.port,localMaintenance,
    register(next,ready) {
      if (phase!=="opening" || registration) throw refuse();
      registration={handler:next,ready};
    },
  });

  // The disposable process owner retires the child once ordinary owners have been composed.
  // This entry only owns the retained listener and refuses any later open.
  async function close() {
    phase="retired";
    handler=closed;
    if (!server.listening) return;
    const stopped=new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    server.closeAllConnections();
    await stopped;
  }

  return Object.freeze({
    facts,
    async open() {
      if (phase!=="closed") throw refuse();
      phase="opening";
      try {
        if (await authorize(facts)!==true) throw refuse();
        await check();
        // Production startup opens Identity and can replay existing journals.
        // It must not import those owners until the durable commit is observed.
        if (localMaintenance && await verifyDurableOpen(facts)!==true) throw refuse();
        if (phase !== "opening" || !server.listening) throw refuse();
        await scope.run(transport,()=>import("./index.js"));
        const loaded=registration;
        if (!loaded || await verifyDurableOpen(facts)!==true || phase!=="opening" || !server.listening) throw refuse();
        handler=loaded.handler;
        phase="open";
        loaded.ready();
      } catch (error) {
        await close();
        throw error;
      }
    },
    close,
  });
}
