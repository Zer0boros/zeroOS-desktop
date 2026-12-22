/* Fixed optional obsolete-handoff unlink. No target writes, rename or sweeper. */
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/mount.h>
#include <fcntl.h>
#include <CommonCrypto/CommonDigest.h>
#include <unistd.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define BOUND (256*1024)
static int result(const char *state){printf("{\"state\":\"%s\"}\n",state);return 0;}
static int number(const char *s,unsigned long long *n){char *end;errno=0;*n=strtoull(s,&end,10);return !errno&&*s&&!*end;}
static int syncfd(int fd){return fcntl(fd,F_FULLFSYNC)==0?0:fsync(fd);}
static int hashfd(int fd,char *sha){struct stat st;if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_size<0||st.st_size>BOUND)return -1;CC_SHA256_CTX ctx;CC_SHA256_Init(&ctx);char buf[8192];off_t off=0;ssize_t n;while((n=pread(fd,buf,sizeof(buf),off))>0){off+=n;if(off>BOUND)return -1;CC_SHA256_Update(&ctx,buf,(CC_LONG)n);}if(n<0||off!=st.st_size)return -1;unsigned char digest[32];CC_SHA256_Final(digest,&ctx);for(int i=0;i<32;i++)sprintf(sha+i*2,"%02x",digest[i]);return 0;}
int main(int argc,char **argv){
 if(argc!=12)return result("leave");
 unsigned long long rd,ri,pd,pi,dev,ino,bytes;
 if(!number(argv[2],&rd)||!number(argv[3],&ri)||!number(argv[6],&pd)||!number(argv[7],&pi)||!number(argv[8],&dev)||!number(argv[9],&ino)||!number(argv[10],&bytes)||bytes>BOUND||strlen(argv[4])>=PATH_MAX||!*argv[4]||*argv[4]=='/'||strstr(argv[4],"//")||argv[4][strlen(argv[4])-1]=='/'||strchr(argv[5],'/')||strncmp(argv[5],".zer0-",6)||strlen(argv[5])!=42||strlen(argv[11])!=64)return result("leave");
 int root=open(argv[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW_ANY);struct stat rs;struct statfs volume;char actual[PATH_MAX];
 if(root<0||fstat(root,&rs)||(unsigned long long)rs.st_dev!=rd||(unsigned long long)rs.st_ino!=ri||fcntl(root,F_GETPATH,actual)||strcmp(actual,argv[1])||fstatfs(root,&volume)||!(volume.f_flags&MNT_LOCAL))return result("leave");
 char rel[PATH_MAX];strcpy(rel,argv[4]);char *save=NULL,*part=strtok_r(rel,"/",&save);int parent=dup(root);char parentpath[PATH_MAX];strcpy(parentpath,argv[1]);char *target=NULL;
 while(part){if(!strcmp(part,".")||!strcmp(part,"..")||!strcmp(part,".git"))return result("leave");char *next=strtok_r(NULL,"/",&save);if(!next){target=part;break;}int fd=openat(parent,part,O_RDONLY|O_DIRECTORY|O_NOFOLLOW_ANY|O_RESOLVE_BENEATH);if(fd<0)return result("leave");close(parent);parent=fd;strlcat(parentpath,"/",sizeof(parentpath));strlcat(parentpath,part,sizeof(parentpath));part=next;}
 struct stat ps;if(!target||!strcmp(target,argv[5])||fstat(parent,&ps)||(unsigned long long)ps.st_dev!=pd||(unsigned long long)ps.st_ino!=pi||ps.st_dev!=rs.st_dev||fcntl(parent,F_GETPATH,actual)||strcmp(actual,parentpath))return result("leave");
 int fd=openat(parent,argv[5],O_RDONLY|O_NOFOLLOW_ANY|O_RESOLVE_BENEATH|O_NONBLOCK);
 if(fd<0){if(errno==ENOENT)return result(syncfd(parent)?"unknown":"absent");return result("leave");}
 struct stat before,after,named,current;char sha[65];
 if(fstat(fd,&before)||!S_ISREG(before.st_mode)||before.st_nlink!=1||before.st_flags||(unsigned long long)before.st_dev!=dev||(unsigned long long)before.st_ino!=ino||(unsigned long long)before.st_size!=bytes||hashfd(fd,sha)||strcmp(sha,argv[11])||fstat(fd,&after)||before.st_mtimespec.tv_sec!=after.st_mtimespec.tv_sec||before.st_mtimespec.tv_nsec!=after.st_mtimespec.tv_nsec||before.st_ctimespec.tv_sec!=after.st_ctimespec.tv_sec||before.st_ctimespec.tv_nsec!=after.st_ctimespec.tv_nsec)return result("leave");
 if(!fstatat(parent,target,&current,AT_SYMLINK_NOFOLLOW_ANY|AT_RESOLVE_BENEATH)&&current.st_dev==before.st_dev&&current.st_ino==before.st_ino)return result("leave");
 if(fstatat(parent,argv[5],&named,AT_SYMLINK_NOFOLLOW_ANY|AT_RESOLVE_BENEATH)||named.st_dev!=before.st_dev||named.st_ino!=before.st_ino||named.st_nlink!=1||fcntl(parent,F_GETPATH,actual)||strcmp(actual,parentpath)||fcntl(root,F_GETPATH,actual)||strcmp(actual,argv[1]))return result("leave");
 if(unlinkat(parent,argv[5],0))return result("unknown");
 if(syncfd(parent))return result("unknown");
 if(!fstatat(parent,argv[5],&named,AT_SYMLINK_NOFOLLOW_ANY|AT_RESOLVE_BENEATH)||errno!=ENOENT)return result("unknown");
 return result("removed");
}
