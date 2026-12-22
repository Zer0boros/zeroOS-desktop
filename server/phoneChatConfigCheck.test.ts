/** RB3 phone-chat isolation (BA N-5): boundKnowledgeRoot runs the binding's configuration-file check, not only the dataRoot
 *  comparison. Each case keeps dataRoot equal to the bound root, so only that check can refuse. Temp dirs only. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-config-check-'));
const previousHome = process.env.HOME;
process.env.HOME = isolatedHome;
const {boundKnowledgeRoot, PHONE_CHAT_ROOT_CHANGED} = await import('./sharedKnowledge.js');
const {RequiredRootBinding} = await import('./identitySelection.js');
const {boundPhoneChat} = await import('./phoneChatIsolation.fixture.js');
test.after(async () => { process.env.HOME = previousHome; await fs.rm(isolatedHome, {recursive: true, force: true}); });

async function fresh(name: string) {
  const base = await fs.mkdtemp(path.join(isolatedHome, `${name}-`));
  const b = await boundPhoneChat(base);
  const file = path.join(b.configurationDirectory, 'config.json'), raw = await fs.readFile(file, 'utf8');
  const pinned = new RequiredRootBinding({...b.binding.selection, configSha256: createHash('sha256').update(raw).digest('hex')});
  const ask = (binding = pinned) => b.as('person_' + 'b'.repeat(32), () => boundKnowledgeRoot(), {binding});
  return {b, file, raw, ask};
}
const refuses = (run: () => unknown) => assert.throws(run, (e: Error & {code?: string}) => e.message === PHONE_CHAT_ROOT_CHANGED && e.code === 'PHONE_CHAT_ROOT_CHANGED');

test('control: an unchanged, pinned configuration file gives the bound root', async () => {
  const {b, ask} = await fresh('control');
  assert.equal(ask(), b.root);
});

test('configuration bytes changed (same dataRoot) refuse phone chat', async () => {
  const {b, file, raw, ask} = await fresh('bytes');
  const value = JSON.parse(raw);
  assert.equal(value.dataRoot, b.root);
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, {mode: 0o600});
  refuses(() => ask());
});

test('a hard-linked configuration file (same bytes, same dataRoot) refuses phone chat', async () => {
  const {b, file, ask} = await fresh('link');
  await fs.link(file, path.join(b.base, 'config-copy.json'));
  refuses(() => ask());
});

test('a configuration file replaced by a symlink to identical bytes refuses phone chat', async () => {
  const {b, file, raw, ask} = await fresh('symlink');
  const other = path.join(b.base, 'elsewhere.json');
  await fs.writeFile(other, raw, {mode: 0o600});
  await fs.rm(file); await fs.symlink(other, file);
  refuses(() => ask());
});
