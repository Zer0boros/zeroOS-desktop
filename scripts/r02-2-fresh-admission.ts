import assert from 'node:assert/strict';

const [source, incomplete] = process.argv.slice(2);
assert.ok(source && incomplete);
const roots = await import('../server/dataRoot.js');
const config = await import('../server/config.js');

await config.writeConfig({ dataRoot: source });
const state = await roots.status(incomplete);
assert.equal(state.ok, true);
if (state.ok) assert.equal(state.data.relocationState, 'incomplete');
for (const action of ['adopt', 'repair'] as const) {
  const result = await roots[action](incomplete);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'RELOCATION_INCOMPLETE');
}
for (const action of ['select', 'adopt', 'repair'] as const) {
  const owner = roots.beginDataRootTransition();
  assert.ok(owner);
  try {
    const result = await roots.changeAuthority({ action, path: incomplete }, owner);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'RELOCATION_INCOMPLETE');
  } finally { owner(); }
}
assert.equal((await config.readConfig()).dataRoot, source);
console.log('PASS fresh process retains incomplete-copy admission block');
