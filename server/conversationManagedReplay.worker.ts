import assert from 'node:assert/strict';
import {mock} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
const home=process.env.HOME!;if(!home.includes('/coding-build-'))throw new Error('Disposable Build HOME required.');
let calls=0;mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{localMlxProvider:{chat:()=>{calls++;throw new Error('Replay must not reach model');}}}});
const config=await import('./config.js');assert.equal(config.configFilePath(),path.join(home,'.zeroos/config.json'));
const root=(await config.readConfig()).dataRoot,input=JSON.parse(process.argv[2]);const file=path.join(root,'conversations/user.json'),before=await fs.readFile(file);
const adapter=await import('./conversationCodingAdapter.js');await assert.rejects(adapter.prepareConversationRouteV2(input),/no live admission/);assert.deepEqual(await fs.readFile(file),before);assert.equal(calls,0);console.log(JSON.stringify({restartRefused:true,unchanged:true,modelCalls:calls}));
