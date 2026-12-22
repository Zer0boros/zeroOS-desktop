/** Exact private child entry for the signed packaged installer. */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, lstat, open } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listenStagedInstalledApi } from "../server/maintenanceApiStartup.ts";
import { requiredIdentityBinding } from "../server/identitySelection.ts";

const [release, inventory, transaction, stamp, fdText] = process.argv.slice(2);
const refuse = () => new Error("The installed API could not verify the maintenance offer.");
// The issuer verifies the installed and retained apps again before committing
// publication. Keep the prepared listener closed during that separate wait.
const commandWaitMs = { prepare: 30_000, open: 180_000 };
const fd = Number(fdText);
if (process.argv.length!==7 || !/^[A-Za-z0-9_-]{1,80}$/.test(release ?? "")
    || !/^[a-f0-9]{64}$/.test(inventory ?? "") || !/^[a-f0-9]{32}$/.test(transaction ?? "")
    || !/^[a-f0-9]{64}$/.test(stamp ?? "") || !/^[0-9]{1,5}$/.test(fdText ?? "") || fd<3) throw refuse();

const runtime=path.resolve(fileURLToPath(new URL("..",import.meta.url)));
const issuer=process.ppid;
function verifyPeer() {
  if (socket.destroyed || process.ppid!==issuer) return false;
  const python=path.join(runtime,"runtime/python/bin/zeroos-python");
  const helper=path.join(runtime,"scripts/installer-api-peer.py");
  const check=spawnSync(python,["-E","-s","-B",helper,release,inventory,String(issuer)],{
    stdio:["ignore","ignore","ignore",fd],timeout:20_000,env:{PATH:"/usr/bin:/bin",LC_ALL:"C"},
  });
  return check.status===0;
}

const socket = new net.Socket({fd,readable:true,writable:true});
let stage;
let phase="closed";
socket.setEncoding("utf8");
socket.on("error", () => socket.destroy());
socket.once("close", () => {
  if (phase==="opening" || phase==="open") {
    // The committed service keeps its signed parent for its whole lifetime.
    // In particular EOF after the open receipt uses ordinary server shutdown.
    process.kill(process.pid,"SIGTERM");
  } else {
    process.exitCode=1;
    void stage?.close().catch(()=>{});
  }
});

function command(kind) {
  return new Promise((resolve,reject)=>{
    if (socket.destroyed) { reject(refuse()); return; }
    let buffer="";
    const timer=setTimeout(()=>done(refuse()),commandWaitMs[kind]);
    function done(error) {
      clearTimeout(timer);
      socket.off("data",receive);
      socket.off("close",lost);
      socket.pause();
      if (error) reject(error);
      else resolve();
    }
    function lost() { done(refuse()); }
    function receive(chunk) {
      buffer+=chunk;
      if (buffer.length>512) return done(refuse());
      if (!buffer.includes("\n")) return;
      if (!buffer.endsWith("\n") || buffer.split("\n").length!==2) return done(refuse());
      try {
        const value=JSON.parse(buffer);
        if (Object.keys(value).sort().join(",")!=="inventory,kind,release,stamp,transaction"
            || value.kind!==kind || value.inventory!==inventory || value.release!==release
            || value.stamp!==stamp || value.transaction!==transaction) return done(refuse());
        done();
      } catch { done(refuse()); }
    }
    socket.on("close",lost);
    socket.on("data",receive);
    socket.resume();
  });
}

// The 205 apps-only Update keeps its stamp in installer-owned control storage (gate 2026-12-06);
// legacy journals keep it in the data root. The issuer writes exactly one of them per transaction.
const controlDoors=path.join(os.homedir(),"Library/Application Support/zeroOS/installer-cutover/doors");

async function present(name) {
  try { await lstat(name); return true; }
  catch (error) { if (error?.code==="ENOENT") return false; throw error; }
}

async function selectedStamp(root) {
  const leaf=".zeroos-maintenance-door-"+transaction;
  const control=path.join(controlDoors,leaf), data=path.join(root,leaf);
  const [inControl,inData]=await Promise.all([present(control),present(data)]);
  if (inControl && inData) return null;
  if (!inControl) return data;
  const doors=await lstat(controlDoors,{bigint:true});
  if (!doors.isDirectory() || doors.uid!==BigInt(process.getuid()) || (doors.mode&0o7777n)!==0o700n) return null;
  return control;
}

async function matchingStamp() {
  try {
    const binding=requiredIdentityBinding();
    if (binding?.selection.scope!=="production") return false;
    const root=binding.selection.root;
    binding.assertRoot(root);
    const name=await selectedStamp(root);
    if (name===null) return false;
    const source=await open(name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const first=await source.stat({bigint:true});
      if (!first.isFile() || first.uid!==BigInt(process.getuid()) || first.nlink!==1n
          || (first.mode&0o7777n)!==0o600n || first.size<1n || first.size>4096n) return false;
      const bytes=Buffer.alloc(Number(first.size)+1);
      const {bytesRead}=await source.read(bytes);
      const last=await lstat(name,{bigint:true});
      binding.assertRoot(root);
      if (bytesRead!==Number(first.size) || first.dev!==last.dev || first.ino!==last.ino
          || first.size!==last.size || first.ctimeNs!==last.ctimeNs) return false;
      const raw=bytes.subarray(0,bytesRead);
      const value=JSON.parse(raw.toString("utf8"));
      return Object.keys(value).sort().join(",")==="release,token,transaction"
        && value.release===release && value.transaction===transaction && /^[a-f0-9]{64}$/.test(value.token)
        && createHash("sha256").update(raw).digest("hex")===stamp;
    } finally { await source.close(); }
  } catch { return false; }
}

async function verifyPreparedIdentity() {
  const binding=requiredIdentityBinding();
  if (binding?.selection.scope!=="production") throw refuse();
  const root=binding.selection.root;
  binding.assertRoot(root);
  const {readIdentityCheckpoint}=await import("../server/identity.ts");
  if (!await readIdentityCheckpoint(root)) throw refuse();
  binding.assertRoot(root);
}

let authorized=false;
const reply=(kind)=>socket.write(JSON.stringify({kind,...stage?.facts})+"\n");
try {
  socket.resume(); // A closed issuer must be noticed even during the initial checks.
  stage=await listenStagedInstalledApi(release,inventory,{
    authorize:async()=>authorized && verifyPeer(),
    verifyDurableOpen:async()=>verifyPeer() && await matchingStamp(),
  });
  const prepare=command("prepare");
  reply("closed");
  await prepare;
  if (!verifyPeer()) throw refuse();
  socket.resume();
  await verifyPreparedIdentity();
  if (!verifyPeer()) throw refuse();
  const releaseRequest=command("open");
  reply("prepared");
  await releaseRequest;
  authorized=true;
  phase="opening";
  // No additional commands are admitted. Read only to notice owner loss
  // while the real API composes and after it has acknowledged open.
  socket.once("data", () => socket.destroy());
  socket.resume();
  await stage.open();
  phase="open";
  reply("open");
} catch {
  await stage?.close();
  socket.end(JSON.stringify({kind:"refused"})+"\n");
  process.exitCode=1;
}
