import assert from 'node:assert/strict';
import {readConfig} from './config.js';
import {projects} from './projects.js';
import {loadWorkspace} from './conversations.js';
assert.equal((await readConfig()).dataRoot,process.argv[2]);
console.log(JSON.stringify({projects:(await projects.list()).projects,organization:(await loadWorkspace('user')).workspace.organization}));
