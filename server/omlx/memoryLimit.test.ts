import assert from 'node:assert/strict';
import test from 'node:test';
import {defaultRamLimits} from '../../shared/contracts/runtimePreferences.js';
import {MAX_OMLX_MEMORY_GIB, omlxWorkerMemoryGiB} from './memoryLimit.js';

test('the oMLX ceiling scales with actual RAM and always keeps the resolved reserve (no policy-off path)', () => {
  const ceiling = (totalGb:number, optionalLoadHeadroomGb?:number) => {
    const defaults = defaultRamLimits(totalGb);
    return omlxWorkerMemoryGiB({totalGb,limits:{
      ...defaults, optionalLoadHeadroomGb:optionalLoadHeadroomGb ?? defaults.optionalLoadHeadroomGb,
    }});
  };
  assert.equal(ceiling(24),14);
  assert.equal(ceiling(24,12),10);
  assert.equal(ceiling(36),25);
  assert.equal(ceiling(64),50);
  assert.equal(ceiling(128),110);
  assert.equal(ceiling(256),230);
  assert.equal(ceiling(512),486);
  assert.equal(ceiling(24,24),0);
  assert.equal(ceiling(2000),MAX_OMLX_MEMORY_GIB);
  assert.equal(ceiling(Infinity),0);
  const zeros = {emergencyReserveGb:0, highHeadroomGb:0, optionalLoadHeadroomGb:0, sustainedSwapThresholdGb:0, swapRiseThresholdGb:0};
  assert.equal(omlxWorkerMemoryGiB({totalGb:24, limits:zeros}), 22, 'Manual zeros still keep the direct-runtime allowance');
});
