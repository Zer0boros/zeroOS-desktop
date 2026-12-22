import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { sourceInventory } from './codingWorkspaceCheckSnapshot.ts';
import { DjobFrames, djobFrame } from './codingDjobPipe.ts';
import { PassThrough } from 'node:stream';
async function fixture() {
    const r = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run33-selection-')));
    await fs.mkdir(path.join(r, 'src'));
    await fs.writeFile(path.join(r, 'src/main.ts'), 'const answer=42;');
    return r;
}
test('the workspace check descriptor binds the portable creation source imported by the watchdog', async () => {
    const source = await fs.readFile(new URL('./codingWorkspaceCheckSnapshot.ts', import.meta.url), 'utf8');
    assert.match(source, /const sourceImages = \[[^\]]*'portableCreation\.ts'[^\]]*\]/);
    assert.match(source, /for \(const name of sourceImages\)\s+images\[name\] = await fileHash\(path\.join\(here, name\)\)/);
});
test('selected inventory is Git independent, current bytes, excludes ordinary caches and enforces authority before hashing', async () => {
    const r = await fixture();
    for (const p of ['.git', 'node_modules', 'dist', '.cache']) {
        await fs.mkdir(path.join(r, 'src', p));
        await fs.writeFile(path.join(r, 'src', p, 'sentinel'), 'excluded');
    }
    const scopes = [{
            kind: 'subtree' as const, path: 'src'
        }];
    const got = await sourceInventory(r, scopes);
    assert.equal(got.length, 1);
    assert.equal(got[0].relative, 'src/main.ts');
    await fs.writeFile(path.join(r, 'src/main.ts'), 'changed');
    assert.notEqual((await sourceInventory(r, scopes))[0].sha256, got[0].sha256);
    let reached = 0;
    await assert.rejects(sourceInventory(r, scopes, undefined, () => {
        reached++;
        throw new Error('read authority unavailable');
    }));
    assert.equal(reached, 1);
});
test('selected symlink/hardlink inputs are unavailable and 4097 manifest files overflow', async () => {
    const r = await fixture();
    await fs.symlink('main.ts', path.join(r, 'src/alias.ts'));
    await assert.rejects(sourceInventory(r, [{
            kind: 'subtree', path: 'src'
        }]), /LINK/);
    await fs.unlink(path.join(r, 'src/alias.ts'));
    await fs.link(path.join(r, 'src/main.ts'), path.join(r, 'src/hard.ts'));
    await assert.rejects(sourceInventory(r, [{
            kind: 'subtree', path: 'src'
        }]), /FILE/);
    const cap = await fixture();
    for (let i = 0; i < 4096; i++)
        await fs.writeFile(path.join(cap, 'src', String(i) + '.ts'), '');
    await assert.rejects(sourceInventory(cap, [{
            kind: 'subtree', path: 'src'
        }]), /CAPACITY/);
});
test('strict bounded framing rejects oversized, malformed and partial EOF; each frame is read only once', async () => {
    const s = new PassThrough(), p = new DjobFrames(s);
    const f = djobFrame({
        stage: 'RUN', id: 'synthetic'
    });
    s.write(f.subarray(0, 2));
    s.write(f.subarray(2));
    assert.deepEqual(await p.next(), {
        stage: 'RUN', id: 'synthetic'
    });
    assert.equal(p.take(), undefined);
    const a = new PassThrough(), pa = new DjobFrames(a);
    a.end(f.subarray(0, f.length - 1));
    await assert.rejects(pa.next());
    const b = new PassThrough(), pb = new DjobFrames(b);
    const h = Buffer.alloc(4);
    h.writeUInt32BE(4097);
    b.write(h);
    await assert.rejects(pb.next());
    assert.throws(() => djobFrame({
        huge: 'x'.repeat(4096)
    }));
});
