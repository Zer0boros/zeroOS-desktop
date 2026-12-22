import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
const exec = promisify(execFile);
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const area = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-native-')));
const binary = path.join(area, 'handoff');
const processAudit: Array<{ pid: number; exit: number | null; signal: string | null; messages: Line[] }> = [];
await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', '-DCODING_HANDOFF_TEST', new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', binary]);
type Line = { type: string; pid?: number; sec?: number; usec?: number; stage?: string; state?: string; reason?: string; dev?: number; ino?: number; visibleSha?: string; displacedSha?: string; parentPath?: string; created?: string[] };
async function fixture(text = 'before\n') {
 const root = await fs.mkdir(path.join(area, crypto.randomUUID()), { recursive: true }).then(p => p!);
 const target = path.join(root, 'target.txt'); await fs.writeFile(target, text);
 return { root, target };
}
async function helper(root: string, relative: string, content: string, op = 'edit', holdAfter = false) {
 const id = crypto.randomUUID(), st = await fs.stat(root), target = path.join(root, relative);
 const before = await fs.lstat(target).catch(() => null), bytes = before ? await fs.readFile(target) : null;
 const artifact = path.join(area, `content-${id}`); await fs.writeFile(artifact, content, { flag: 'wx' });
 const handoff = `.zer0-${id}`;
 const child = spawn(binary, [op, root, String(st.dev), String(st.ino), relative, handoff, artifact, sha(content), String(before?.dev ?? 0), String(before?.ino ?? 0), bytes ? sha(bytes) : '-', id], { stdio: ['pipe', 'pipe', 'pipe'] });
 const lines: Line[] = []; const waiters: Array<() => void> = []; let errors = '';
 child.stderr.on('data', b => { errors += b; });
 createInterface({ input: child.stdout }).on('line', s => { const m = JSON.parse(s) as Line; lines.push(m); if (m.type === 'pause' && (m.stage !== 'before_publish' && m.stage !== 'after_publish' || m.stage === 'after_publish' && !holdAfter)) child.stdin.write(`CONTINUE ${id} ${m.stage}\n`); waiters.splice(0).forEach(f => f()); });
 const closed = new Promise<number | null>(r => child.on('close', (exit, signal) => { processAudit.push({ pid: child.pid!, exit, signal, messages: lines }); r(exit); }));
 async function next(type: string, stage?: string) {
  for (;;) { const found = lines.find(l => l.type === type && (!stage || l.stage === stage)); if (found) return found; await Promise.race([new Promise<void>(r => waiters.push(r)), closed.then(() => { throw new Error(`helper closed: ${errors}; ${JSON.stringify(lines)}`); })]); }
 }
 return { child, lines, closed, next, handoff: path.join(path.dirname(target), handoff), authorize: (p: Line) => child.stdin.write(`PUBLISH ${id} ${p.dev} ${p.ino}\n`), proceed: (stage: string) => child.stdin.write(`CONTINUE ${id} ${stage}\n`) };
}
test('T1/T5 native edit exchanges entries, retains old inode and mode', async () => {
 const f = await fixture(); await fs.chmod(f.target, 0o751); const old = await fs.stat(f.target);
 const h = await helper(f.root, 'target.txt', 'after\n'); const p = await h.next('prepared'); h.authorize(p);
 await h.next('pause', 'before_publish'); h.proceed('before_publish'); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'applied'); assert.equal(await fs.readFile(f.target, 'utf8'), 'after\n');
 assert.equal((await fs.stat(h.handoff)).ino, old.ino); assert.equal((await fs.stat(f.target)).mode & 0o777, 0o751);
});
test('T2 exclusive create and recorded parent effects; EOF cannot publish', async () => {
 const f = await fixture(); const h = await helper(f.root, 'nested/new.txt', 'new\n', 'create'); const p = await h.next('prepared');
 assert.deepEqual(p.created, ['nested']); h.child.stdin.end(); await h.closed;
 await assert.rejects(fs.stat(path.join(f.root, 'nested/new.txt')), { code: 'ENOENT' });
 const j = await helper(f.root, 'new.txt', 'created', 'create'); const q = await j.next('prepared');
 await fs.writeFile(path.join(f.root, 'new.txt'), 'human'); j.authorize(q); await j.next('pause', 'before_publish'); j.proceed('before_publish'); await j.closed;
 assert.equal(j.lines.at(-1)?.state, 'not_applied'); assert.equal(await fs.readFile(path.join(f.root, 'new.txt'), 'utf8'), 'human');
});
for (const save of ['in-place', 'safe-save']) test(`T3 ${save} conflict preserves actual displaced bytes`, async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI'); const p = await h.next('prepared'); h.authorize(p); await h.next('pause', 'before_publish');
 if (save === 'in-place') await fs.writeFile(f.target, 'human'); else { await fs.writeFile(path.join(f.root, 'saved'), 'human'); await fs.rename(path.join(f.root, 'saved'), f.target); }
 h.proceed('before_publish'); await h.closed; const result = h.lines.at(-1)!;
 assert.equal(result.state, 'conflict'); assert.equal(await fs.readFile(h.handoff, 'utf8'), 'human'); assert.equal(result.visibleSha, sha(await fs.readFile(f.target)));
});
test('T5 hardlink refuses before preparation; no-op leaves inode unchanged', async () => {
 const f = await fixture(); const ino = (await fs.stat(f.target)).ino;
 const h = await helper(f.root, 'target.txt', 'before\n'); await h.closed; assert.equal(h.lines.at(-1)?.state, 'no_change'); assert.equal((await fs.stat(f.target)).ino, ino);
 await fs.link(f.target, path.join(f.root, 'other')); const j = await helper(f.root, 'target.txt', 'after'); await j.closed;
 assert.equal(j.lines.at(-1)?.state, 'not_applied'); assert.match(j.lines.at(-1)?.reason ?? '', /multi-link/);
});
test('T5 descriptor metadata copy preserves xattrs/Finder bytes and ACL', async () => {
 const f = await fixture();
 await exec('/usr/bin/xattr', ['-w', 'com.zer0.fixture', 'tag-value', f.target]);
 await exec('/usr/bin/xattr', ['-wx', 'com.apple.FinderInfo', '544558544D414353000000000000000000000000000000000000000000000000', f.target]);
 assert.equal((await exec('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', f.target])).stdout.replace(/\s/g, '').length, 64);
 await exec('/bin/chmod', ['+a', 'everyone allow read', f.target]);
 const before = (await exec('/bin/ls', ['-le', f.target])).stdout.split('\n').slice(1).join('\n');
 const h = await helper(f.root, 'target.txt', 'after'); const p = await h.next('prepared'); h.authorize(p); await h.next('pause', 'before_publish'); h.proceed('before_publish'); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'applied');
 assert.equal((await exec('/usr/bin/xattr', ['-p', 'com.zer0.fixture', f.target])).stdout.trim(), 'tag-value');
 assert.equal((await exec('/bin/ls', ['-le', f.target])).stdout.split('\n').slice(1).join('\n'), before);
 assert.equal((await exec('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', f.target])).stdout.replace(/\s/g, '').length, 64);
});
for (const flag of ['uchg', 'uappnd']) test(`T5 ${flag} refuses without replacement`, async () => {
 const f = await fixture(); await exec('/usr/bin/chflags', [flag, f.target]);
 try { const h = await helper(f.root, 'target.txt', 'after'); await h.closed; assert.equal(h.lines.at(-1)?.state, 'not_applied'); assert.match(h.lines.at(-1)?.reason ?? '', /locked/); }
 finally { await exec('/usr/bin/chflags', [`no${flag}`, f.target]); }
});
test('T3 open-fd post-swap writer modifies retained inode, not silently solved', async () => {
 const f = await fixture(); const fd = await fs.open(f.target, 'r+');
 try { const h = await helper(f.root, 'target.txt', 'AI'); const p = await h.next('prepared'); h.authorize(p); await h.next('pause', 'before_publish'); h.proceed('before_publish'); await h.closed;
  assert.equal(h.lines.at(-1)?.state, 'applied'); await fd.truncate(0); await fd.writeFile('late human');
  assert.equal(await fs.readFile(f.target, 'utf8'), 'AI'); assert.equal(await fs.readFile(h.handoff, 'utf8'), 'late human');
 } finally { await fd.close(); }
});
test('T4 relocated held parent reports actual relocated publication path', async () => {
 const f = await fixture(); await fs.mkdir(path.join(f.root, 'dir')); await fs.rename(f.target, path.join(f.root, 'dir/target.txt'));
 const h = await helper(f.root, 'dir/target.txt', 'AI'); const p = await h.next('prepared'); h.authorize(p); await h.next('pause', 'before_publish');
 const moved = path.join(area, crypto.randomUUID()); await fs.rename(path.join(f.root, 'dir'), moved); h.proceed('before_publish'); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'conflict'); assert.equal(h.lines.at(-1)?.parentPath, moved);
 assert.equal(await fs.readFile(path.join(moved, 'target.txt'), 'utf8'), 'AI'); assert.equal(await fs.readFile(path.join(moved, path.basename(h.handoff)), 'utf8'), 'before\n');
});
test('T4 parent replaced by symlink before authorization refuses', async () => {
 const f = await fixture(); await fs.mkdir(path.join(f.root, 'dir')); await fs.rename(f.target, path.join(f.root, 'dir/target.txt'));
 const h = await helper(f.root, 'dir/target.txt', 'AI'); const p = await h.next('prepared');
 const moved = path.join(area, crypto.randomUUID()); await fs.rename(path.join(f.root, 'dir'), moved); await fs.symlink(moved, path.join(f.root, 'dir')); h.authorize(p); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'not_applied'); assert.equal(await fs.readFile(path.join(moved, 'target.txt'), 'utf8'), 'before\n');
});
test('T6 killed positively owned prepared helper cannot publish; no replay', async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI'); await h.next('prepared'); h.child.kill('SIGKILL'); await h.closed;
 assert.equal(await fs.readFile(f.target, 'utf8'), 'before\n'); assert.equal(await fs.readFile(h.handoff, 'utf8'), 'AI');
});
test('D2 isolated cross-directory descriptor swap works on this local volume', async () => {
 const f = await fixture(); const sibling = path.join(f.root, 'retained'); await fs.mkdir(sibling); await fs.writeFile(path.join(sibling, 'prepared'), 'AI');
 const source = path.join(area, 'cross.c'), executable = path.join(area, 'cross');
 await fs.writeFile(source, '#include <fcntl.h>\n#include <sys/stdio.h>\n#include <unistd.h>\nint main(int n,char**v){if(n!=3)return 2;int a=open(v[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW_ANY),b=open(v[2],O_RDONLY|O_DIRECTORY|O_NOFOLLOW_ANY);if(a<0||b<0)return 3;return renameatx_np(b,"prepared",a,"target.txt",RENAME_SWAP|RENAME_NOFOLLOW_ANY|RENAME_RESOLVE_BENEATH)||fsync(a)||fsync(b);}\n');
 await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', source, '-o', executable]); await exec(executable, [f.root, sibling]);
 assert.equal(await fs.readFile(f.target, 'utf8'), 'AI'); assert.equal(await fs.readFile(path.join(sibling, 'prepared'), 'utf8'), 'before\n');
});
test('T3 a human save after swap reports the observed visible bytes as conflict', async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI', 'edit', true);
 const p = await h.next('prepared'); h.authorize(p); await h.next('pause', 'before_publish'); h.proceed('before_publish'); await h.next('pause', 'after_publish');
 await fs.writeFile(f.target, 'later human'); h.proceed('after_publish'); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'conflict'); assert.equal(h.lines.at(-1)?.visibleSha, sha('later human'));
 assert.equal(await fs.readFile(h.handoff, 'utf8'), 'before\n');
});
test('T4 prepared name replacement cannot publish a different inode', async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI'); const p = await h.next('prepared');
 createInterface({ input: h.child.stdout }).on('line', s => { if (JSON.parse(s).stage === 'before_publish') h.proceed('before_publish'); });
 await fs.rename(h.handoff, `${h.handoff}.original`); await fs.writeFile(h.handoff, 'other'); h.authorize(p); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'not_applied'); assert.equal(await fs.readFile(f.target, 'utf8'), 'before\n');
});
test('T5 rename EPERM leaves target and prepared identities unchanged', async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI'); const p = await h.next('prepared'); h.authorize(p); await h.next('pause', 'before_publish');
 await exec('/usr/bin/chflags', ['uchg', f.target]);
 try { h.proceed('before_publish'); await h.closed; assert.equal(h.lines.at(-1)?.state, 'not_applied'); assert.match(h.lines.at(-1)?.reason ?? '', /EPERM/); assert.equal(await fs.readFile(f.target, 'utf8'), 'before\n'); assert.equal((await fs.stat(h.handoff)).ino, p.ino); }
 finally { await exec('/usr/bin/chflags', ['nouchg', f.target]); }
});
test('T4 replacing the registered root with a symlink before authorization refuses', async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI'); const p = await h.next('prepared');
 await fs.rename(f.root, `${f.root}.moved`); await fs.symlink(`${f.root}.moved`, f.root); h.authorize(p); await h.closed;
 assert.equal(h.lines.at(-1)?.state, 'not_applied'); assert.equal(await fs.readFile(`${f.root}.moved/target.txt`, 'utf8'), 'before\n');
});
test('T6 killing the exact helper after swap retains published and displaced identities', async () => {
 const f = await fixture(); const old = await fs.stat(f.target), h = await helper(f.root, 'target.txt', 'AI', 'edit', true); const p = await h.next('prepared');
 h.authorize(p); await h.next('pause', 'before_publish'); h.proceed('before_publish'); await h.next('pause', 'after_publish'); assert.equal(h.child.kill('SIGKILL'), true); await h.closed;
 assert.equal((await fs.stat(f.target)).ino, p.ino); assert.equal((await fs.stat(h.handoff)).ino, old.ino); assert.equal(await fs.readFile(f.target, 'utf8'), 'AI'); assert.equal(await fs.readFile(h.handoff, 'utf8'), 'before\n');
});
test('T4 new root inode at the registered path and symlink target refuse', async () => {
 const f = await fixture(); const h = await helper(f.root, 'target.txt', 'AI'); const p = await h.next('prepared');
 await fs.rename(f.root, `${f.root}.old`); await fs.mkdir(f.root); await fs.writeFile(f.target, 'different root'); h.authorize(p); await h.closed; assert.equal(h.lines.at(-1)?.state, 'not_applied'); assert.equal(await fs.readFile(f.target, 'utf8'), 'different root');
 const j = await fixture(); await fs.rename(j.target, `${j.target}.real`); await fs.symlink(`${j.target}.real`, j.target); const k = await helper(j.root, 'target.txt', 'AI'); await k.closed; assert.equal(k.lines.at(-1)?.state, 'not_applied'); assert.equal(await fs.readFile(`${j.target}.real`, 'utf8'), 'before\n');
});
after(async () => {
 const file = path.join(area, 'audit.json'); await fs.writeFile(file, JSON.stringify({ kind: 'native-isolated-fixtures', area, binarySha256: sha(await fs.readFile(binary)), instrumentation: 'CODING_HANDOFF_TEST', processes: processAudit, cleanup: 'Retained for review; every spawned helper has observed close. No broad process killing or fixture removal.' }, null, 2));
 console.log(`NATIVE_AUDIT ${file} ${sha(await fs.readFile(file))}`);
});
