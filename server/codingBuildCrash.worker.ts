/** Disposable worker is killed by the regression; never a service or live model. */
import { fixture, coding, responses, calls, controls } from './codingBuild.fixture.js';
const f=await fixture();
responses.push({action:'CREATE',path:'src/crash.txt',text:'confirmed before crash\n'});
controls.hold=async()=>{if(calls.length===2){const task=(await coding.listStatus()).tasks[0];console.log(JSON.stringify({root:f.root,repo:f.repo,id:task.id}));await new Promise(()=>{});}};
await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Build abrupt exit fixture'});
setInterval(()=>{},1000);
