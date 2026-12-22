/* Qualification shim only: the production C branch runs unchanged. Real Mac
 * libproc calls delegate normally; one named native return frontier is altered. */
#include <libproc.h>
#include <errno.h>
#include <stdint.h>
#ifndef FIXTURE_FAULT
#define FIXTURE_FAULT 0
#endif
int fixture_listpids(uint32_t type, uint32_t typeinfo, void *buffer, int buffersize) {
 int n=proc_listpids(type,typeinfo,buffer,buffersize);
 if(FIXTURE_FAULT==1){errno=EPERM;return 0;}
 if(FIXTURE_FAULT==2)return buffersize;
 if(FIXTURE_FAULT==3)return n+1;
 return n;
}
int fixture_pidinfo(int pid, int flavor, uint64_t arg, void *buffer, int buffersize) {
 if(FIXTURE_FAULT==4){errno=EPERM;return 0;}
 if(FIXTURE_FAULT==5){errno=0;return 0;}
 return proc_pidinfo(pid,flavor,arg,buffer,buffersize);
}
