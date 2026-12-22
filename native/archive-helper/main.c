/* Fixed-purpose local archive reader. No disk writer, shell or network API. */
#include <archive.h>
#include <archive_entry.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <locale.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
static void fail(struct archive *a, const char *why) {
 fprintf(stderr,"%s: %.512s\n",why,a&&archive_error_string(a)?archive_error_string(a):"");exit(1);
}
static void word(uint32_t v){unsigned char b[4]={v>>24,v>>16,v>>8,v};if(fwrite(b,1,4,stdout)!=4)exit(1);}
int main(int argc,char **argv){
 if(argc<2||argc>3)return 2;
 int inspect=!strcmp(argv[1],"inspect");if(!inspect&&strcmp(argv[1],"read"))return 2;
 unsigned char selected[1000]={0};if(!inspect){if(argc!=3)return 2;char *p=argv[2];while(*p){char *end;unsigned long v=strtoul(p,&end,10);if(end==p||v>=1000||(*end&&*end!=','))return 2;selected[v]=1;p=*end?end+1:end;}}
 struct rlimit cpu={10,10},mem={1024ULL*1024*1024,1024ULL*1024*1024};setrlimit(RLIMIT_CPU,&cpu);setrlimit(RLIMIT_AS,&mem);
 if(!setlocale(LC_ALL,"en_US.UTF-8"))return 2;
 struct stat st;if(fstat(3,&st)||!S_ISREG(st.st_mode)||st.st_size<1||st.st_size>1048576)return 2;
 struct archive *a=archive_read_new();archive_read_support_filter_none(a);archive_read_support_format_zip(a);archive_read_support_format_rar(a);archive_read_support_format_rar5(a);
 if(archive_read_open_fd(a,3,65536)!=ARCHIVE_OK)fail(a,"Archive unreadable");
 struct archive_entry *e;unsigned i=0;uint64_t declared=0,total=0;int rc;
 while((rc=archive_read_next_header(a,&e))==ARCHIVE_OK){
  if(i>=1000)fail(a,"Archive exceeds 1,000 entries");
  if(archive_entry_is_encrypted(e)>0||archive_read_has_encrypted_entries(a)>0)fail(a,"Archive is password protected and cannot currently be read");
  const char *name=archive_entry_pathname_utf8(e);if(!name||strlen(name)>4096)fail(a,"Archive filename unavailable or too long");
  const char *type=archive_entry_hardlink(e)?"hardlink":archive_entry_symlink(e)?"symlink":archive_entry_filetype(e)==AE_IFREG?"file":archive_entry_filetype(e)==AE_IFDIR?"directory":"special";
  int64_t size=archive_entry_size_is_set(e)?archive_entry_size(e):-1;if(size< -1)fail(a,"Invalid member size");
  if(!strcmp(type,"file")&&size>0){declared+=(uint64_t)size;if(declared>67108864)fail(a,"Archive exceeds 64 MiB declared expansion");}
  if(inspect){
   printf("{\"ordinal\":%u,\"nameHex\":\"",i);for(const unsigned char*p=(const unsigned char*)name;*p;p++)printf("%02x",*p);
   printf("\",\"type\":\"%s\",\"size\":%lld,\"encrypted\":false,\"format\":%d}\n",type,(long long)size,archive_format(a));
  }else if(selected[i]){
   if(strcmp(type,"file"))fail(a,"Unsafe selected entry type");
   unsigned char data[65536];uint64_t member=0;la_ssize_t n;
   while((n=archive_read_data(a,data,sizeof data))>0){member+=(uint64_t)n;total+=(uint64_t)n;if(member>1048576||total>8388608)fail(a,"Archive streamed byte limit exceeded");word(i);word((uint32_t)n);if(fwrite(data,1,(size_t)n,stdout)!=(size_t)n)exit(1);}
   if(n<0)fail(a,"Archive member unreadable (corrupt, encrypted, multipart or unsupported)");
   if(size>=0&&member!=(uint64_t)size)fail(a,"Archive member size mismatch");word(i);word(0);
  }
  if(archive_read_data_skip(a)!=ARCHIVE_OK)fail(a,"Archive skip failed (corrupt, multipart or unsupported)");i++;
 }
 if(rc!=ARCHIVE_EOF)fail(a,"Archive unreadable (corrupt, encrypted, multipart or unsupported)");
 if(archive_read_has_encrypted_entries(a)>0)fail(a,"Archive is password protected and cannot currently be read");
 if(archive_read_free(a)!=ARCHIVE_OK)return 1;
 return fflush(stdout)?1:0;
}
