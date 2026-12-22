/** TEST ONLY: retain inherited FD3 writer for at most20s. Never write any RUN. */
import fs from 'node:fs';
fs.fstatSync(3);
setTimeout(()=>process.exit(0),20000);
