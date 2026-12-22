/* Run33 one-process gate. No fork, project execution or group move before ACK.
 * argv is fixed by trusted backend; control is a one-use private framed pipe. */
#include <errno.h>
#include <libproc.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc_info.h>
#include <unistd.h>
static int exact(int fd,void *p,size_t n){size_t off=0;while(off<n){struct pollfd f={fd,POLLIN,0};int r=poll(&f,1,10000);if(r<0&&errno==EINTR)continue;if(r<=0)return 0;ssize_t got=read(fd,(char*)p+off,n-off);if(got<0&&errno==EINTR)continue;if(got<=0)return 0;off+=(size_t)got;}return 1;}
static int frame(const char *expected){unsigned char h[4];char b[4097];if(!exact(0,h,4))return 0;uint32_t n=((uint32_t)h[0]<<24)|((uint32_t)h[1]<<16)|((uint32_t)h[2]<<8)|h[3];if(!n||n>4096||!exact(0,b,n))return 0;b[n]=0;return strlen(expected)==n&&!memcmp(b,expected,n);}
static int report(const char *stage,const char *job,const char *sha){struct proc_bsdinfo p;if(proc_pidinfo(getpid(),PROC_PIDTBSDINFO,0,&p,sizeof(p))!=sizeof(p))return 0;char b[1024];int n=snprintf(b,sizeof(b),"{\"stage\":\"%s\",\"jobId\":\"%s\",\"sourceSha\":\"%s\",\"pid\":%u,\"ppid\":%u,\"group\":%u,\"sec\":%llu,\"usec\":%llu}",stage,job,sha,p.pbi_pid,p.pbi_ppid,p.pbi_pgid,(unsigned long long)p.pbi_start_tvsec,(unsigned long long)p.pbi_start_tvusec);if(n<1||n>1023)return 0;unsigned char h[4]={(unsigned)n>>24,(unsigned)n>>16,(unsigned)n>>8,(unsigned)n};return write(1,h,4)==4&&write(1,b,(size_t)n)==n;}
int main(int argc,char **argv){if(argc!=8||strlen(argv[1])>128||strlen(argv[2])!=64||strlen(argv[3])>4096||strlen(argv[4])>4096)return 64;
 if(!report("BOOTSTRAP",argv[1],argv[2])||!frame(argv[3]))return 70;
 if(setpgid(0,0)||getpgrp()!=getpid()||!report("GROUP",argv[1],argv[2])||!frame(argv[4]))return 71;
 char *args[]={argv[5],argv[6],argv[7],NULL};execv(argv[5],args);return 72;}
