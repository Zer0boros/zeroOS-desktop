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

