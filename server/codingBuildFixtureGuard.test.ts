import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const exec = promisify(execFile);
const fixtureURL = new URL('./codingBuild.fixture.ts', import.meta.url).href;
const configURL = new URL('./config.ts', import.meta.url).href;

async function checkFixture(earlyConfig: boolean) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-build-')));
  // A prefix check would incorrectly accept this sibling as the fixture HOME.
  const sibling = `${home}-sibling`;
  await fs.mkdir(sibling);
  try {
    const source = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs/promises';
      import path from 'node:path';
      const home = process.env.ZEROOS_BUILD_FIXTURE_HOME;
      const sibling = process.env.HOME;
      if (${earlyConfig}) {
        const config = await import(${JSON.stringify(configURL)});
        assert.equal(config.configFilePath(), path.join(sibling, '.zeroos', 'config.json'));
      }
      const f = await import(${JSON.stringify(fixtureURL)});
      try {
        if (${earlyConfig}) {
          await assert.rejects(f.fixture(), /Build fixture configuration must match exact synthetic HOME/);
          assert.deepEqual(await fs.readdir(sibling), []);
          assert.deepEqual(await fs.readdir(home), []);
        } else {
          assert.equal(f.config.configFilePath(), path.join(home, '.zeroos', 'config.json'));
          const fixture = await f.fixture();
          const config = JSON.parse(await fs.readFile(f.config.configFilePath(), 'utf8'));
          assert.equal(config.dataRoot, fixture.root);
          assert.equal(path.dirname(fixture.root), home);
        }
      } finally {
        await f.coding.prepareForShutdown();
      }
    `;
    await exec(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', '--input-type=module', '--eval', source], {
      cwd: path.dirname(fileURLToPath(new URL('../package.json', import.meta.url))),
      env: { ...process.env, HOME: sibling, ZEROOS_BUILD_FIXTURE_HOME: home },
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
  } finally {
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(sibling, { recursive: true, force: true });
  }
}

test('shared Build fixture refuses configuration bound to a sibling HOME before writes', async () => {
  await checkFixture(true);
});

test('shared Build fixture accepts configuration bound to its exact synthetic HOME', async () => {
  await checkFixture(false);
});
