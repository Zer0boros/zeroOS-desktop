/** Owned disposable crash fixture; no native RUN, services or real model. */
import { fixture, coding, responses, calls, controls } from './codingBuild.fixture.js';
const f=await fixture();
responses.push(process.env.ZEROOS_CONTINUE_EMPTY==='1'?{action:'LIST',path:'src'}:{action:'CREATE',path:'src/retained.txt',text:'retained\n'});
controls.hold=async()=>{if(calls.length===2){const task=(await coding.listStatus()).tasks[0];console.log(JSON.stringify({root:f.root,repo:f.repo,id:task.id}));await new Promise(()=>{});}};
await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Preserve exact original Owner requirements'});
setInterval(()=>{},1000);
