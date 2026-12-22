/** For user-controlled copy from recorded arguments. Never used to execute a command. */
export function shellArgument(value:string){
 return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(value)?value:"'"+value.replaceAll("'","'\"'\"'")+"'";
}
export function recordedNodeCommand(argv:readonly string[]){
 if (argv.length === 2 && argv[0] === 'tsc' && argv[1] === '--noEmit') return 'tsc --noEmit';
 return ['node',...argv.map(shellArgument)].join(' ');
}
