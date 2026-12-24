// MRE 217 source probes for media rows #52 (two Vision images) and #89 (Imagine sizes). Synthetic data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVisionImages, MAX_VISION_IMAGES } from './vision.js';
import { imageSizesForProfile } from './imageSizes.js';
import klein from '../shared/flux2-klein-image-sizes.json' with { type: 'json' };
import zImage from '../shared/z-image-turbo-sizes.json' with { type: 'json' };

const png = (tail: number) => 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([tail, tail])]).toString('base64');

test('#52: two Vision images in one request keep their order, names and separate digests', () => {
  const images = parseVisionImages([{name: 'VisionA.png', dataUrl: png(1)}, {name: 'VisionB.png', dataUrl: png(2)}]);
  assert.deepEqual(images.map(i => i.name), ['VisionA.png', 'VisionB.png']);
  assert.notEqual(images[0].sha256, images[1].sha256);
});

test('#52: Vision refuses more than the supported number of images and non-image data', () => {
  assert.throws(() => parseVisionImages(Array.from({length: MAX_VISION_IMAGES + 1}, (_, i) => ({name: 'x' + i + '.png', dataUrl: png(i)}))), /at most/);
  assert.throws(() => parseVisionImages([{name: 'fake.png', dataUrl: 'data:image/png;base64,' + Buffer.from('not a png').toString('base64')}]), /signature/);
});

test('#89: every advertised Imagine preset is inside its profile limits and aligned', () => {
  for (const sizes of [klein, zImage]) {
    assert.ok(sizes.presets.length > 0);
    for (const {width, height} of sizes.presets) {
      for (const side of [width, height]) {
        assert.ok(side >= sizes.minSide && side <= sizes.maxSide, sizes.profile + ' ' + side);
        assert.equal(side % sizes.alignment, 0, sizes.profile + ' ' + side);
      }
    }
    const d = sizes.defaultSize;
    assert.ok(sizes.presets.some(p => p.width === d.width && p.height === d.height), sizes.profile + ' default is a preset');
  }
});

test('#89: the size table follows the selected Imagine profile', () => {
  assert.equal(imageSizesForProfile(zImage.profile).profile, zImage.profile);
  assert.equal(imageSizesForProfile(klein.profile).profile, klein.profile);
  assert.equal(imageSizesForProfile(undefined).profile, klein.profile);
});


test('Optional Klein packages have distinct, bounded size tables and pinned file sets', async () => {
  const {default:catalog} = await import('../shared/media-model-profiles.json', {with:{type:'json'}});
  const expected = [
    ['4b-8bit', 11, 8569653335],
    ['9b-4bit', 12, 9541191855],
    ['9b-8bit', 16, 17865575259],
  ] as const;
  for (const [variant, count, bytes] of expected) {
    const id = 'flux2-klein-'+variant+'-mlx';
    const matches = catalog.filter(row => row.id === id);
    assert.equal(matches.length, 1, id);
    const [row] = matches;
    assert.equal(row.role, 'image');
    assert.equal(row.repository, 'mlx-community/flux2-klein-'+variant);
    assert.match(row.revision, /^[a-f0-9]{40}$/);
    assert.equal(new Set(row.files.map(file => file.file)).size, count);
    assert.equal(row.files.reduce((n, file) => n + file.bytes, 0), bytes);
    for (const file of row.files) assert.match(file.sha256, /^[a-f0-9]{64}$/);
    const sizes = imageSizesForProfile(id);
    assert.equal(sizes.profile, id);
    assert.equal(sizes.maxSide, 1024);
    assert.ok(sizes.presets.every(s => Math.max(s.width,s.height)<=sizes.maxSide));
    assert.ok(sizes.presets.some(s => s.width===sizes.defaultSize.width && s.height===sizes.defaultSize.height));
  }
  assert.throws(() => imageSizesForProfile('foreign-image-model'));
  assert.throws(() => imageSizesForProfile('qwen3-vl-2b-4bit-mlx'));
  assert.equal(imageSizesForProfile(klein.profile).maxSide, 4096);
});
