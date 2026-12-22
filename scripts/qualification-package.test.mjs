import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
test('offline qualification closure includes only the pinned regular executable archive helper',()=>{
 execFileSync('/usr/bin/python3',['-B',new URL('./qualification_package_test.py',import.meta.url).pathname],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:'pipe'});
});
