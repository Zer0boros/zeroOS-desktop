/** Production API gate and tether tests with a disposable installed layout. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Duplex } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const release = "installed-api-fixture";
const transaction = "1".repeat(32);
const refusal = /staged API could not verify its open authorization/;
const sha = (input: string) => createHash("sha256").update(input).digest("hex");
const receipt = (kind: string, inventory: string, stamp: string) =>
  JSON.stringify({kind, release, inventory, transaction, stamp}) + "\n";
const exists = (filename: string) => fs.stat(filename).then(() => true, () => false);

async function installedFixture(t: TestContext, identityScope = "production", tether = "none") {
  const root = await fs.mkdtemp("/private/tmp/zeroos-maintenance-test-installed-api-");
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const home = path.join(root,"home"), data = path.join(root,"data");
  const releases = path.join(home,"Library","Application Support","zeroOS","releases");
  const source = path.join(releases,release);
  const server = path.join(source,"server"), scripts = path.join(source,"scripts");
  await Promise.all([server,scripts,data].map(directory => fs.mkdir(directory,{recursive:true,mode:0o700})));
  await fs.writeFile(path.join(source,"package.json"),'{"type":"module"}\n');
  const ordinary = path.join(data,"ordinary-imported"), stopped = path.join(data,"api-stopped");
  for (const file of ["server/maintenanceApiStartup.ts","scripts/installer-fixture-scope.mjs",
    "scripts/maintenance-api-installed-entry.mjs"]) {
    const origin = fileURLToPath(new URL("../"+file,import.meta.url));
    await fs.copyFile(origin,path.join(source,file));
  }
  // The platform account and Identity store are synthetic. No production
  // path, production fork/substitution or package-verification toggle exists.
  await fs.writeFile(path.join(server,"identitySelection.ts"), [
    "const root = "+JSON.stringify(data)+";",
    "const selection = {scope:"+JSON.stringify(identityScope)+",root};",
    "const binding = {selection,assertRoot(value: string){if(value!==root) throw Error('Wrong fixture root');}};",
    "export function selectRequiredIdentity(){return binding;}",
    "export function requiredIdentityBinding(){return binding;}",
  ].join("\n"));
  const checkpoint = path.join(data,"prepared-identity");
  const checkpointRead = path.join(data,"identity-read");
  await fs.writeFile(checkpoint,"verified");
  await fs.writeFile(path.join(server,"identity.ts"),[
    "import {readFile,writeFile} from 'node:fs/promises';",
    "export async function readIdentityCheckpoint(root: string) {",
    " if(root!=="+JSON.stringify(data)+") throw Error('Wrong fixture root');",
    " await writeFile("+JSON.stringify(checkpointRead)+",'checked');",
    " return await readFile("+JSON.stringify(checkpoint)+",'utf8')==='verified' ? {} : null;",
    "}",
  ].join("\n"));
  await fs.writeFile(path.join(server,"index.ts"), [
    "import {writeFileSync} from 'node:fs';",
    "import {stagedApiTransport} from './maintenanceApiStartup.js';",
    "const transport = stagedApiTransport();",
    "if (!transport?.localMaintenance) throw Error('Expected local-only maintenance');",
    "writeFileSync("+JSON.stringify(ordinary)+",'entered');",
    ...(tether==="opening" ? ["await new Promise(resolve=>setTimeout(resolve,10000));"] : []),
    "transport.register((_req,res)=>res.end(JSON.stringify({fixture:'installed'})),()=>{});",
    ...(tether!=="none" ? ["process.once('SIGTERM',()=>transport.server.close(()=>{writeFileSync("
      +JSON.stringify(stopped)+",'retired');process.exit(0);}));"] : []),
  ].join("\n"));
  const inventoryFile = path.join(releases,release+".inventory.json");
  const bytes = '{"fixture":"release inventory"}\n';
  await fs.writeFile(inventoryFile,bytes,{mode:0o600});
  return {root,source,scripts,home,data,ordinary,stopped,checkpoint,checkpointRead,inventoryFile,inventory:sha(bytes)};
}

type Fixture = Awaited<ReturnType<typeof installedFixture>>;

async function importFixtureGate(fixture: Fixture) {
  const filename = path.join(fixture.source,"server","maintenanceApiStartup.ts");
  return await import(pathToFileURL(filename).href) as typeof import("./maintenanceApiStartup.js");
}

function disposableSystemBindings(t: TestContext, fixture: Fixture) {
  const account = os.userInfo();
  const listen = http.Server.prototype.listen;
  t.mock.method(os,"userInfo",()=>({...account,homedir:fixture.home}));
  return t.mock.method(http.Server.prototype,"listen",function(this: http.Server, port: number, ...args: unknown[]) {
    assert.equal(port,8787); // Keep the production decision, allocate an ephemeral socket for the test.
    return Reflect.apply(listen,this,[0,...args]) as http.Server;
  });
}

const requiresNonRootMac = {skip:process.platform!=="darwin" || process.getuid?.()===0};

test("installed API refuses an inexact inventory, linked proof, or non-production Identity",requiresNonRootMac,async t=>{
  const fixture = await installedFixture(t,"preview");
  const listen = disposableSystemBindings(t,fixture);
  const {listenStagedInstalledApi:stage} = await importFixtureGate(fixture);
  const uncalled = async () => { throw Error("The closed gate called its owner prematurely"); };
  const owner = {authorize:uncalled,verifyDurableOpen:uncalled};
  await assert.rejects(()=>stage(release,"2".repeat(64),owner),refusal);
  const unlinked = fixture.inventoryFile+".moved";
  await fs.rename(fixture.inventoryFile,unlinked);
  await fs.symlink(unlinked,fixture.inventoryFile);
  await assert.rejects(()=>stage(release,fixture.inventory,owner));
  await fs.unlink(fixture.inventoryFile);
  await fs.rename(unlinked,fixture.inventoryFile);
  await assert.rejects(()=>stage(release,fixture.inventory,owner),refusal);
  assert.equal(listen.mock.callCount(),0);
  assert.equal(await exists(fixture.ordinary),false);
});

for (const admitted of [false,true]) {
  test("installed API verifies durable commit before import and opens only with both proofs "+admitted,requiresNonRootMac,async t=>{
    const fixture = await installedFixture(t);
    disposableSystemBindings(t,fixture);
    const {listenStagedInstalledApi:stage} = await importFixtureGate(fixture);
    let verified=0;
    const gate = await stage(release,fixture.inventory,{
      async authorize(){return true;},
      async verifyDurableOpen(facts){
        assert.equal(await exists(fixture.ordinary),verified===1);
        assert.equal((await fetch("http://127.0.0.1:"+facts.port+"/health")).status,503);
        verified++;
        return admitted;
      },
    });
    t.after(gate.close);
    const endpoint = "http://127.0.0.1:"+gate.facts.port+"/health";
    assert.equal((await fetch(endpoint)).status,503);
    assert.equal(await exists(fixture.ordinary),false);
    if (admitted) {
      await gate.open();
      assert.deepEqual(await (await fetch(endpoint)).json(),{fixture:"installed"});
      assert.equal(verified,2);
    } else {
      await assert.rejects(gate.open,refusal);
      assert.equal(verified,1);
      assert.equal(await exists(fixture.ordinary),false);
      await assert.rejects(()=>fetch(endpoint));
    }
  });
}

async function startEntry(t: TestContext, fixture: Fixture, stamp: string) {
  const prelude = path.join(fixture.root,"isolated-entry-prelude.mjs");
  await fs.writeFile(prelude,[
    "import http from 'node:http';",
    "import os from 'node:os';",
    "const account = os.userInfo();",
    "os.userInfo = () => ({...account,homedir:"+JSON.stringify(fixture.home)+"});",
    "const listen = http.Server.prototype.listen;",
    "http.Server.prototype.listen = function (port, ...args) {",
    " if (port !== 8787) throw Error('Wrong production API port');",
    " return listen.call(this,0,...args);",
    "};",
  ].join("\n"));
  const python = path.join(fixture.source,"runtime","python","bin","zeroos-python");
  await fs.mkdir(path.dirname(python),{recursive:true,mode:0o700});
  await fs.writeFile(python,'#!/bin/sh\nexec /usr/bin/python3 "$@"\n',{mode:0o700});
  // Stub only the native signature authority. The actual installed entry,
  // inventory and door-stamp checks, protocol, and child socket remain real.
  await fs.writeFile(path.join(fixture.scripts,"installer-api-peer.py"),[
    "import os, socket, stat, sys",
    "with socket.socket(fileno=3) as channel:",
    "    passed = (sys.argv[1:] == ["+JSON.stringify(release)+","+JSON.stringify(fixture.inventory)+","
      +JSON.stringify(String(process.pid))+"] and stat.S_ISSOCK(os.fstat(channel.fileno()).st_mode))",
    "    raise SystemExit(0 if passed else 78)",
  ].join("\n"));
  const entry = path.join(fixture.scripts,"maintenance-api-installed-entry.mjs");
  const child = spawn(process.execPath,["--import","tsx","--import",prelude,entry,release,fixture.inventory,
    transaction,stamp,"3"],{env:{PATH:"/usr/bin:/bin",HOME:fixture.home,TMPDIR:fixture.root},
    stdio:["ignore","pipe","pipe","pipe"]});
  child.stdout?.resume();
  child.stderr?.resume();
  const wire = child.stdio[3] as Duplex;
  const frames = createInterface({input:wire})[Symbol.asyncIterator]();
  const completion = once(child,"close");
  t.after(async()=>{
    wire.destroy();
    if (child.exitCode===null && child.signalCode===null) child.kill("SIGTERM");
    await completion;
  });
  async function nextFrame() {
    const step = await frames.next();
    assert.equal(step.done,false,"The child closed before sending its receipt");
    return JSON.parse(step.value!);
  }
  async function frame(kind: string) {
    const value = await nextFrame();
    assert.equal(value.kind,kind);
    assert.equal(value.address,"127.0.0.1");
    assert.equal(value.pid,child.pid);
    assert.ok(Number.isSafeInteger(value.port)&&value.port>0&&value.port!==8787);
    return value.port as number;
  }
  return {wire,frame,nextFrame,completion};
}

test("installed API refuses invalid Identity before it acknowledges preparation", {timeout:20_000,...requiresNonRootMac},async t=>{
  const fixture=await installedFixture(t);
  await fs.writeFile(fixture.checkpoint,"invalid");
  const stamp=sha("unused");
  const active=await startEntry(t,fixture,stamp);
  const port=await active.frame("closed");
  assert.equal((await fetch("http://127.0.0.1:"+port+"/health")).status,503);
  active.wire.write(receipt("prepare",fixture.inventory,stamp));
  assert.deepEqual(await active.nextFrame(),{kind:"refused"});
  assert.equal(await fs.readFile(fixture.checkpointRead,"utf8"),"checked");
  const [exit]=await active.completion;
  assert.equal(exit,1);
  assert.equal(await exists(fixture.ordinary),false);
});

for (const phase of ["closed","opening","open"] as const) {
  test("installed API retires on issuer socket loss while "+phase,{timeout:20_000,...requiresNonRootMac},async t=>{
    const fixture = await installedFixture(t,"production",phase);
    const stampBytes=JSON.stringify({release,token:"3".repeat(64),transaction})+"\n";
    const stamp=sha(stampBytes);
    const active=await startEntry(t,fixture,stamp);
    const port=await active.frame("closed");
    const endpoint="http://127.0.0.1:"+port+"/health";
    assert.equal((await fetch(endpoint)).status,503);
    assert.equal(await exists(fixture.ordinary),false);
    if (phase!=="closed") {
      active.wire.write(receipt("prepare",fixture.inventory,stamp));
      assert.equal(await active.frame("prepared"),port);
      assert.equal((await fetch(endpoint)).status,503);
      const door=await fs.open(path.join(fixture.data,".zeroos-maintenance-door-"+transaction),"wx",0o600);
      try { await door.writeFile(stampBytes);await door.sync(); }
      finally { await door.close(); }
      active.wire.write(receipt("open",fixture.inventory,stamp));
      if (phase==="open") {
        assert.equal(await active.frame("open"),port);
        assert.equal((await fetch(endpoint)).status,200);
      } else {
        const deadline=Date.now()+5_000;
        while (!(await exists(fixture.ordinary)) && Date.now()<deadline) await wait(20);
        assert.equal(await exists(fixture.ordinary),true);
        assert.equal((await fetch(endpoint)).status,503);
      }
    }
    active.wire.destroy();
    const [exit,signal]=await active.completion;
    if (phase==="closed") {
      assert.equal(exit,1);
      assert.equal(await exists(fixture.ordinary),false);
    } else if (phase==="opening") assert.equal(signal,"SIGTERM");
    else {
      assert.equal(exit,0);
      assert.equal(await exists(fixture.stopped),true);
    }
    await assert.rejects(()=>fetch(endpoint));
  });
}
