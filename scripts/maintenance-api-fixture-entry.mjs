/** Child of the bound disposable launcher. No installed or ordinary CLI entry. */
import { createHash } from "node:crypto";
import { constants, lstat, open, realpath } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { listenStagedApiFixture } from "../server/maintenanceApiStartup.ts";
import { requireMaintenanceFixtureRoot } from "./installer-fixture-scope.mjs";

const [root, transaction, target, stampSha256, descriptorText] = process.argv.slice(2);
const refused = () => new Error("The disposable launch proof was refused.");
const descriptor = Number(descriptorText);
if (process.argv.length !== 7 || !/^[a-f0-9]{32}$/.test(transaction ?? "")
    || !/^[a-f0-9]{64}$/.test(target ?? "") || !/^[a-f0-9]{64}$/.test(stampSha256 ?? "")
    || !/^[0-9]{1,5}$/.test(descriptorText ?? "") || descriptor < 3) throw refused();
requireMaintenanceFixtureRoot(root);

const scope = path.join(root,"data");
const identity = (s) => [s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(":");
const initial = await lstat(scope,{bigint:true});
if (!initial.isDirectory() || initial.uid!==BigInt(process.getuid()) || (initial.mode&0o7777n)!==0o700n
    || await realpath(scope)!==scope) throw refused();
const directoryIdentity = [initial.dev,initial.ino].join(":");
const check = async () => {
  const named = await lstat(scope,{bigint:true});
  return named.isDirectory() && named.uid===BigInt(process.getuid()) && (named.mode&0o7777n)===0o700n
    && [named.dev,named.ino].join(":")===directoryIdentity && await realpath(scope)===scope;
};
async function verifyStamp() {
  try {
    if (!await check()) return false;
    const name=path.join(scope,".zeroos-maintenance-door-"+transaction);
    const file=await open(name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await file.stat({bigint:true});
      if (!info.isFile() || info.uid!==BigInt(process.getuid()) || info.nlink!==1n || (info.mode&0o7777n)!==0o600n
          || info.size<1n || info.size>4096n || !await check()) return false;
      const content=await file.readFile();
      const entry=JSON.parse(content.toString("utf8"));
      return Object.keys(entry).sort().join(",")==="release,token,transaction"
        && entry.release===target && entry.transaction===transaction && /^[a-f0-9]{64}$/.test(entry.token)
        && createHash("sha256").update(content).digest("hex")===stampSha256
        && identity(info)===identity(await file.stat({bigint:true}))
        && identity(info)===identity(await lstat(name,{bigint:true})) && await check();
    } finally { await file.close(); }
  } catch { return false; }
}

const connection = new net.Socket({fd:descriptor,readable:true,writable:true});
let prepared=false;
connection.setEncoding("utf8");
connection.on("error", () => connection.destroy());
connection.on("close", () => {
  if (prepared) process.kill(process.pid,"SIGTERM");
  else process.exit(1);
});
const reply=(row)=>connection.write(JSON.stringify(row)+"\n");

function readCommand(kind, timeout) {
  return new Promise((resolve,reject)=>{
    let partial="";
    const timer=setTimeout(()=>report(refused()),timeout);
    function report(error) {
      clearTimeout(timer);
      connection.off("data",read);
      connection.pause();
      if (error) reject(error);
      else resolve();
    }
    function read(chunk) {
      partial+=chunk;
      if (partial.length>512) return report(refused());
      if (!partial.includes("\n")) return;
      if (!partial.endsWith("\n") || partial.split("\n").length!==2) return report(refused());
      try {
        const command=JSON.parse(partial);
        if (!command || Object.keys(command).sort().join(",")!=="kind,release,stamp,transaction"
            || command.kind!==kind || command.transaction!==transaction || command.release!==target
            || command.stamp!==stampSha256) return report(refused());
        report();
      } catch { report(refused()); }
    }
    connection.on("data",read);
    connection.resume();
  });
}

let approved=false;
const gate=await listenStagedApiFixture(root,{
  async authorize() { return approved && await check(); },
  async verifyDurableOpen(facts) {
    // The actual dispatcher has registered, but no requests have reached it.
    prepared=true;
    const open=readCommand("open",30_000);
    reply({kind:"prepared",...facts});
    await open;
    return verifyStamp();
  },
});
try {
  const prepare=readCommand("prepare",30_000);
  reply({kind:"closed",...gate.facts});
  await prepare;
  approved=true;
  await gate.open();
  reply({kind:"open",...gate.facts});
  connection.resume(); // Observe owner loss after opening as well.
} catch {
  reply({kind:"refused"});
  await gate.close();
  await wait(10);
  process.exit(1);
}
