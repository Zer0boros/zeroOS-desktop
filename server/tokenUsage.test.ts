import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createTokenUsage} from './tokenUsage.js';

test('measured completions accumulate once, survive reopen, and retain no content', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'token-usage-')));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const usage = createTokenUsage(() => root, () => 101);
  assert.deepEqual(usage.read(),{since:null,chat:0,coding:0});
  const chat = usage.bind('chat'), coding = usage.bind('coding');
  await Promise.all([chat({promptTokens:10,generationTokens:3}), coding({promptTokens:20,generationTokens:6}), chat({promptTokens:2,generationTokens:1})]);
  await chat({mode:'reasoning',promptTokens:12,usagePromptTokens:19,generationTokens:3});
  await chat({mode:'reasoning',promptTokens:12,generationTokens:3});
  await chat({promptTokens:10});
  await chat({promptTokens:-1,generationTokens:1});
  await usage.flush();
  assert.deepEqual(createTokenUsage(() => root).read(),{since:101,chat:38,coding:26});
  assert.deepEqual(await fs.readdir(root),['token-usage.json']);
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(path.join(root,'token-usage.json'),'utf8'))).sort(),['chat','coding','since']);
});

test('recording retains a damaged counter and checks the selected directory before writing',async t=>{
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'token-usage-')));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const root = path.join(dir,'current');
  await fs.mkdir(root);
  const usage=createTokenUsage(()=>root);
  const record=usage.bind('coding');
  await fs.rename(root,path.join(dir,'old'));
  await fs.mkdir(root);
  await record({promptTokens:1,generationTokens:2});
  await usage.flush();
  assert.deepEqual(await fs.readdir(root),[]);
  const file=path.join(root,'token-usage.json');
  await fs.writeFile(file,'invalid');
  await usage.bind('chat')({promptTokens:1,generationTokens:2});
  await usage.flush();
  assert.throws(()=>usage.read());
  assert.equal(await fs.readFile(file,'utf8'),'invalid');
});
