/** iOS 1112 L3/L4 box fixture: the REAL P3 ingress (createP3UnixIngress) with a synthetic child and helper script,
 *  synthetic PEM and a local UNIX socket only. No SDK, no tailnet, no network, no real keys. */
import type test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import {createHash, randomBytes} from 'node:crypto';
import {p3TlsFixture} from './p3Tls.fixture.js';
import {createP3UnixIngress, p3Service} from './p3UnixIngress.js';
import {encodeP3SidecarHeader} from '../shared/contracts/p3SidecarHeader.js';
export const P3_FIXTURE_SERVICE = p3Service({serverId: 'srvabcdefghijklmnop', origin: 'https://zeroos.home.arpa'});
export const P3_FIXTURE_TAG = 'tag:zeroos-phone-' + P3_FIXTURE_SERVICE.serverId;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export type P3ClientCase = {tag?: string; servername?: string | null; alpn?: string[] | null; maxVersion?: tls.SecureVersion; http?: boolean;
  /** 69169 ZP-101 split: reuse a connection id (replay); close the sidecar end right after TLS (after hand-off). */
  connectionId?: Buffer; closeAfterSecure?: boolean};
/** 69169 ZP-101 split: synthetic peer-query helper behaviour, read from a mode file at each query (default ok). */
export type P3HelperMode = 'ok' | 'fail' | 'slow' | 'over-budget' | 'wrong-pid';
export async function p3IngressFixture(t: test.TestContext) {
  const fx = await p3TlsFixture(t), control = path.join(fx.dir, 'c'), bin = path.join(fx.dir, 'b');
  const pidFile = path.join(fx.dir, 'child.pid'), sockFile = path.join(fx.dir, 'child.sock');
  await fs.mkdir(control, {mode: 0o700}); await fs.mkdir(bin, {mode: 0o700});
  const child = `#!${process.execPath}\nconst fs=require('node:fs');const sock=process.argv[process.argv.length-1];fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));fs.writeFileSync(${JSON.stringify(sockFile)},sock);fs.writeSync(4,'ZP3BOOT1\\n');const iv=setInterval(()=>{if(fs.existsSync(sock)){clearInterval(iv);setTimeout(()=>fs.writeSync(4,'ZP3READY1\\n'),50);}},20);setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));\n`;
  const modeFile = path.join(fx.dir, 'helper.mode');
  const helper = `#!${process.execPath}\nconst fs=require('node:fs');let mode='ok';try{mode=fs.readFileSync(${JSON.stringify(modeFile)},'utf8');}catch{}const out=()=>process.stdout.write(JSON.stringify({uid:process.getuid(),pid:Number(fs.readFileSync(${JSON.stringify(pidFile)},'utf8'))+(mode==='wrong-pid'?1:0),pidversion:1})+'\\n');if(mode==='fail')process.exit(1);else if(mode==='slow')setTimeout(out,900);else if(mode==='over-budget')setTimeout(out,1550);else out();\n`;
  const pin = async (name: string, script: string) => {const file = path.join(bin, name); await fs.writeFile(file, script, {mode: 0o700}); return {path: file, sha256: createHash('sha256').update(script).digest('hex')};};
  const state = {valid: true, handled: 0};
  const ingress = createP3UnixIngress({service: P3_FIXTURE_SERVICE, controlDirectory: control, helper: await pin('helper', helper), child: {executable: await pin('child', child), args: []},
    tls: {certificate: fx.certificate + fx.ca, privateKey: fx.privateKey, valid: () => state.valid, onInvalidated: () => () => {}},
    personalHandler: (_req, res) => {state.handled++; res.writeHead(200, {'Content-Length': '2', 'Connection': 'close'}); res.end('ok');}});
  let stopped = false; t.after(async () => {if (!stopped) await ingress.stop().catch(() => {});});
  await ingress.start();
  for (let i = 0; i < 100 && ingress.readiness() !== 'ready'; i++) await sleep(30);
  if (ingress.readiness() !== 'ready') throw Error('synthetic ingress did not reach READY');
  const socketPath = await fs.readFile(sockFile, 'utf8');
  /** One phone-like attempt: sidecar header, then TLS with the given options. Resolves when the server side is done. */
  const attempt = (c: P3ClientCase = {}) => new Promise<{secure: boolean; status: number | null; protocol: string | null; alpn: string | false | null}>(resolve => {
    const raw = net.connect(socketPath);
    let secure = false, status: number | null = null, body = '', protocol: string | null = null, alpn: string | false | null = null;
    const done = () => resolve({secure, status, protocol, alpn});
    raw.once('error', () => {}); raw.once('connect', () => {
      raw.write(encodeP3SidecarHeader({connectionId: c.connectionId ?? randomBytes(16), stableNodeId: 'nSyntheticStable', nodeKey: 'nodekey:' + 'a'.repeat(64), tags: [c.tag ?? P3_FIXTURE_TAG]}));
      const options: tls.ConnectionOptions = {socket: raw, rejectUnauthorized: false, maxVersion: c.maxVersion ?? 'TLSv1.3',
        ...(c.maxVersion === 'TLSv1.2' ? {minVersion: 'TLSv1.2' as const} : {}),
        ...(c.servername === null ? {} : {servername: c.servername ?? 'zeroos.home.arpa'}),
        ...(c.alpn === null ? {} : {ALPNProtocols: c.alpn ?? ['http/1.1']})};
      const socket = tls.connect(options);
      socket.on('error', () => {}); socket.once('close', done);
      socket.once('secureConnect', () => {secure = true; protocol = socket.getProtocol(); alpn = socket.alpnProtocol;
        if (c.closeAfterSecure) {setTimeout(() => raw.destroy(), 50); return;}
        if (c.http !== false) socket.write('GET / HTTP/1.1\r\nHost: zeroos.home.arpa\r\nConnection: close\r\n\r\n');
      });
      socket.on('data', chunk => {body += chunk.toString('latin1'); const m = /^HTTP\/1\.1 (\d{3})/.exec(body); if (m) status = Number(m[1]);});
    });
    raw.once('close', () => setTimeout(done, 20));
  });
  /** A raw sidecar-side connection with no TLS: `send` writes bytes (or nothing), then `endAfterMs` closes it (if set). */
  const rawAttempt = (send: Uint8Array | null, endAfterMs?: number) => new Promise<void>(resolve => {
    const raw = net.connect(socketPath); raw.once('error', () => {}); raw.once('close', () => resolve());
    raw.once('connect', () => {if (send) raw.write(send); if (endAfterMs !== undefined) setTimeout(() => raw.destroy(), endAfterMs);});
  });
  const helperMode = (mode: P3HelperMode) => fs.writeFile(modeFile, mode);
  return {ingress, state, attempt, rawAttempt, helperMode, socketPath, stop: async () => {await ingress.stop(); stopped = true;}};
}
