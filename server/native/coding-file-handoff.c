/* Fixed Coding-owned create/edit handoff. No shell, traversal, deletion or replay.
 * Compile production WITHOUT CODING_HANDOFF_TEST; instrumentation is not in its hash. */
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/attr.h>
#include <sys/stdio.h>
#include <sys/acl.h>
#include <sys/xattr.h>
#include <fcntl.h>
#include <copyfile.h>
#include <CommonCrypto/CommonDigest.h>
#include <libproc.h>
#include <poll.h>
#include <unistd.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define BOUND (256 * 1024)
static char created[PATH_MAX * 2] = "[]";
static void quote(const char *s) {
 putchar('"'); for (; *s; s++) { unsigned char c = (unsigned char)*s;
  if (c == '"' || c == '\\') printf("\\%c", c); else if (c < 32) printf("\\u%04x", c); else putchar(c);
 } putchar('"');
}
static void result(const char *state, const char *reason) {
 printf("{\"type\":\"outcome\",\"state\":"); quote(state); printf(",\"reason\":"); quote(reason); printf(",\"created\":%s}\n", created); fflush(stdout);
}
static int fail(const char *reason) { result("not_applied", reason); return 0; }
static int number(const char *s, unsigned long long *n) {
 char *end; errno = 0; *n = strtoull(s, &end, 10); return !errno && *s && !*end;
}
static int fdpath(int fd, char *out) { return fcntl(fd, F_GETPATH, out); }
static void hex(const unsigned char *d, char *s) { for (int i = 0; i < 32; i++) sprintf(s + i * 2, "%02x", d[i]); }
static int hashfd(int fd, char *s, size_t *size) {
 struct stat st; if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size < 0 || st.st_size > BOUND) return -1;
 CC_SHA256_CTX ctx; CC_SHA256_Init(&ctx); char b[8192]; off_t pos = 0; ssize_t n;
 while ((n = pread(fd, b, sizeof(b), pos)) > 0) { if ((pos += n) > BOUND) return -1; CC_SHA256_Update(&ctx, b, (CC_LONG)n); }
 if (n < 0 || pos != st.st_size) return -1;
 unsigned char d[32]; CC_SHA256_Final(d, &ctx); hex(d, s); if (size) *size = (size_t)pos; return 0;
}
static int syncfd(int fd) { return fcntl(fd, F_FULLFSYNC) == 0 ? 0 : fsync(fd); }
static int names_compare(const void *a, const void *b) { return strcmp(*(const char *const *)a, *(const char *const *)b); }
static int signature(int fd, char *out) {
 struct stat st; if (fstat(fd, &st)) return -1;
 CC_SHA256_CTX c; CC_SHA256_Init(&c);
 unsigned long long values[] = { st.st_mode, st.st_uid, st.st_gid, st.st_flags };
 CC_SHA256_Update(&c, values, sizeof(values));
 ssize_t names = flistxattr(fd, NULL, 0, 0); if (names < 0 || names > BOUND) return -1;
 char *list = calloc((size_t)names + 1, 1); if (!list) return -1;
 if (names && flistxattr(fd, list, (size_t)names, 0) != names) { free(list); return -1; }
 size_t entries = 0; for (ssize_t i = 0; i < names; i += (ssize_t)strlen(list + i) + 1) entries++;
 char **ordered = calloc(entries + 1, sizeof(char *)); if (!ordered) { free(list); return -1; }
 size_t index = 0; for (ssize_t i = 0; i < names; i += (ssize_t)strlen(list + i) + 1) ordered[index++] = list + i;
 qsort(ordered, entries, sizeof(char *), names_compare);
 for (size_t i = 0; i < entries; i++) {
  const char *name = ordered[i]; size_t length = strlen(name) + 1;
  ssize_t n = fgetxattr(fd, name, NULL, 0, 0, 0); if (n < 0 || n > BOUND) { free(ordered); free(list); return -1; }
  void *value = malloc((size_t)n + 1); if (!value) { free(ordered); free(list); return -1; }
  if (fgetxattr(fd, name, value, (size_t)n, 0, 0) != n) { free(value); free(ordered); free(list); return -1; }
  CC_SHA256_Update(&c, name, (CC_LONG)length); CC_SHA256_Update(&c, value, (CC_LONG)n); free(value);
 }
 free(ordered); free(list); acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED); if (!acl) { if (errno != ENOENT) return -1; unsigned char d[32]; CC_SHA256_Final(d, &c); hex(d, out); return 0; }
 ssize_t length; char *text = acl_to_text(acl, &length); if (!text) { acl_free(acl); return -1; }
 CC_SHA256_Update(&c, text, (CC_LONG)length); acl_free(text); acl_free(acl);
 unsigned char d[32]; CC_SHA256_Final(d, &c); hex(d, out); return 0;
}
static int line(char *s, size_t bytes) {
 struct pollfd p = { .fd = STDIN_FILENO, .events = POLLIN };
 if (poll(&p, 1, 30000) <= 0) return -1;
 if (!fgets(s, (int)bytes, stdin) || !strchr(s, '\n')) return -1; return 0;
}
#ifdef CODING_HANDOFF_TEST
static int pause_test(const char *id, const char *stage) {
 char s[200], expected[200]; printf("{\"type\":\"pause\",\"stage\":\"%s\"}\n", stage); fflush(stdout);
 snprintf(expected, sizeof(expected), "CONTINUE %s %s\n", id, stage);
 if (line(s, sizeof(s))) return 1;
 if (!strcmp(s, expected)) return 0;
 snprintf(expected, sizeof(expected), "FAIL %s %s\n", id, stage);
 return !strcmp(s, expected) ? 2 : 1;
}
#endif
int main(int argc, char **argv) {
 if (argc != 13) return fail("unsupported fixed helper arguments");
 const char *op = argv[1], *root = argv[2], *relative = argv[5], *handoff = argv[6], *artifact = argv[7], *newsha = argv[8], *expectedsha = argv[11], *id = argv[12];
 int edit = !strcmp(op, "edit"), read = !strcmp(op, "read"); if (!edit && !read && strcmp(op, "create")) return fail("unsupported operation");
 unsigned long long dev, ino, olddev, oldino;
 if (!number(argv[3], &dev) || !number(argv[4], &ino) || !number(argv[9], &olddev) || !number(argv[10], &oldino)
  || strlen(relative) >= PATH_MAX || !*relative || *relative == '/' || strchr(handoff, '/') || strncmp(handoff, ".zer0-", 6) || strlen(id) != 36 || (!read && strlen(newsha) != 64)) return fail("invalid binding");
 setvbuf(stdin, NULL, _IONBF, 0);
 struct proc_bsdinfo process; memset(&process, 0, sizeof(process));
 if (proc_pidinfo(getpid(), PROC_PIDTBSDINFO, 0, &process, sizeof(process)) != sizeof(process)) return fail("helper process identity unavailable");
 printf("{\"type\":\"started\",\"pid\":%d,\"sec\":%llu,\"usec\":%llu}\n", getpid(), process.pbi_start_tvsec, process.pbi_start_tvusec); fflush(stdout);
 int rfd = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY); struct stat rs; char rootpath[PATH_MAX];
 if (rfd < 0 || fstat(rfd, &rs) || (unsigned long long)rs.st_dev != dev || (unsigned long long)rs.st_ino != ino || fdpath(rfd, rootpath) || strcmp(rootpath, root)) return fail("root identity/path changed");
 struct attrlist attributes = { .bitmapcount = ATTR_BIT_MAP_COUNT, .volattr = ATTR_VOL_INFO | ATTR_VOL_CAPABILITIES };
 struct { uint32_t length; vol_capabilities_attr_t caps; } volume;
 if (!read && fgetattrlist(rfd, &attributes, &volume, sizeof(volume), 0)) return fail("unavailable volume capability observation");
 unsigned mask = VOL_CAP_INT_RENAME_EXCL | (edit ? VOL_CAP_INT_RENAME_SWAP : 0);
 if (!read && ((volume.caps.valid[VOL_CAPABILITIES_INTERFACES] & mask) != mask || (volume.caps.capabilities[VOL_CAPABILITIES_INTERFACES] & mask) != mask)) return fail("unavailable volume swap/exclusive capability");
 char rel[PATH_MAX]; strcpy(rel, relative); char *parts[256], *save, *part = strtok_r(rel, "/", &save); int count = 0;
 while (part) { if (count == 256 || !strcmp(part, ".") || !strcmp(part, "..") || !strcmp(part, ".git")) return fail("unsupported path component"); parts[count++] = part; part = strtok_r(NULL, "/", &save); }
 if (!count || strstr(relative, "//") || relative[strlen(relative) - 1] == '/') return fail("invalid relative path");
 int parent = dup(rfd); char expectedparent[PATH_MAX]; strcpy(expectedparent, root); char made[PATH_MAX] = ""; size_t used = 1; created[0] = '[';
 for (int i = 0; i < count - 1; i++) {
  int next = openat(parent, parts[i], O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH);
  if (next < 0 && errno == ENOENT && !edit && !read) {
   if (mkdirat(parent, parts[i], 0755)) return fail("parent directory creation failed");
   if (*made) strlcat(made, "/", sizeof(made)); strlcat(made, parts[i], sizeof(made));
   /* JSON escaping for created directory names. */
   if (used > 1) created[used++] = ','; created[used++] = '"';
   for (const unsigned char *p = (unsigned char *)made; *p; p++) { if (*p < 32 || used + 8 >= sizeof(created)) return fail("directory effect record capacity"); if (*p == '"' || *p == '\\') created[used++] = '\\'; created[used++] = (char)*p; }
   created[used++] = '"'; created[used] = ']'; created[used + 1] = 0;
   int directory_sync_failure = 0;
#ifdef CODING_HANDOFF_TEST
   if (pause_test(id, "directory_created")) return fail("directory preparation interrupted; created entries retained");
   directory_sync_failure = pause_test(id, "before_directory_sync");
#endif
   if (directory_sync_failure || syncfd(parent)) return fail("directory sync failed after creation");
   next = openat(parent, parts[i], O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH);
  } else { if (*made) strlcat(made, "/", sizeof(made)); strlcat(made, parts[i], sizeof(made)); }
  if (next < 0) return fail("parent missing, symlinked or unsupported"); close(parent); parent = next;
  strlcat(expectedparent, "/", sizeof(expectedparent)); strlcat(expectedparent, parts[i], sizeof(expectedparent));
 }
 if (used == 1) strcpy(created, "[]");
 char parentpath[PATH_MAX]; struct stat ps;
 if (fdpath(parent, parentpath) || strcmp(parentpath, expectedparent) || fstat(parent, &ps) || ps.st_dev != rs.st_dev) return fail("parent identity/path/volume changed");
 const char *target = parts[count - 1];
 if (read) {
  int fd = openat(parent, target, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK); struct stat st; char digest[65]; size_t size;
  if (fd < 0 || fstat(fd, &st) || st.st_nlink != 1 || hashfd(fd, digest, &size)) return fail("unsupported/stale bounded read");
  unsigned char data[BOUND]; if (pread(fd, data, size, 0) != (ssize_t)size) return fail("source read failed");
  char after[65]; struct stat final;
  if (hashfd(fd, after, NULL) || strcmp(after, digest) || fstatat(parent, target, &final, AT_SYMLINK_NOFOLLOW_ANY | AT_RESOLVE_BENEATH) || final.st_dev != st.st_dev || final.st_ino != st.st_ino || fdpath(parent, parentpath) || strcmp(parentpath, expectedparent) || fdpath(rfd, rootpath) || strcmp(rootpath, root)) return fail("source identity/path changed during read");
  unsigned char d[32]; char actual[65]; CC_SHA256(data, (CC_LONG)size, d); hex(d, actual); if (strcmp(actual, digest)) return fail("source changed during read");
  printf("{\"type\":\"read\",\"dev\":%llu,\"ino\":%llu,\"mode\":%u,\"sha256\":\"%s\",\"hex\":\"", (unsigned long long)st.st_dev, (unsigned long long)st.st_ino, st.st_mode & 0777, digest);
  for (size_t i = 0; i < size; i++) printf("%02x", data[i]); printf("\"}\n"); fflush(stdout); return 0;
 }
 int old = -1; struct stat before; char beforehash[65], beforemeta[65];
 if (edit) {
  old = openat(parent, target, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK);
  if (old < 0 || fstat(old, &before) || !S_ISREG(before.st_mode)) return fail("target missing, symlinked or unsupported");
  if (before.st_nlink != 1) return fail("unsupported multi-link target");
  if ((before.st_flags & (UF_IMMUTABLE | UF_APPEND | SF_IMMUTABLE | SF_APPEND)) || (before.st_mode & 07000)) return fail("unsupported locked/append/special mode target");
  if ((unsigned long long)before.st_dev != olddev || (unsigned long long)before.st_ino != oldino || hashfd(old, beforehash, NULL) || strcmp(beforehash, expectedsha)) return fail("before-image changed");
  if (!strcmp(beforehash, newsha)) { result("no_change", "identical content; no replacement"); return 0; }
  if (signature(old, beforemeta)) return fail("unsupported metadata observation");
 } else { struct stat exists; if (!fstatat(parent, target, &exists, AT_SYMLINK_NOFOLLOW_ANY | AT_RESOLVE_BENEATH) || errno != ENOENT) return fail("create target exists or is unsupported"); }
 int input = open(artifact, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK); char actualsha[65]; size_t bytes;
 if (input < 0 || hashfd(input, actualsha, &bytes) || strcmp(actualsha, newsha)) return fail("content artifact digest/bound mismatch");
 int prepared = openat(parent, handoff, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH, 0600);
 if (prepared < 0) return fail("reserved handoff entry already exists or cannot be created");
#ifdef CODING_HANDOFF_TEST
 if (pause_test(id, "prepared_entry_created")) return fail("preparation interrupted; sibling retained");
#endif
 char b[8192]; ssize_t n; off_t pos = 0;
 while ((n = pread(input, b, sizeof(b), pos)) > 0) { ssize_t sent = 0; while (sent < n) { ssize_t w = write(prepared, b + sent, (size_t)(n - sent)); if (w <= 0) return fail("prepared content write failed; sibling retained"); sent += w; } pos += n;
#ifdef CODING_HANDOFF_TEST
  if (pause_test(id, "prepared_content_partial")) return fail("partial content preparation interrupted; sibling retained");
#endif
 }
 if (n < 0 || (size_t)pos != bytes) return fail("content artifact changed; sibling retained");
#ifdef CODING_HANDOFF_TEST
 if (pause_test(id, "prepared_content_written")) return fail("content preparation interrupted; sibling retained");
#endif
 if (edit && (fcopyfile(old, prepared, NULL, COPYFILE_METADATA) || fchmod(prepared, before.st_mode & 0777) || fchflags(prepared, before.st_flags))) return fail("unsupported metadata preservation; sibling retained");
 char preparedmeta[65];
 if (edit && (signature(prepared, preparedmeta) || strcmp(preparedmeta, beforemeta))) return fail("metadata preservation verification failed; sibling retained");
 if (hashfd(prepared, actualsha, NULL) || strcmp(actualsha, newsha)) return fail("prepared content failed; sibling retained");
 int file_sync_failure = 0, prepare_parent_sync_failure = 0;
#ifdef CODING_HANDOFF_TEST
 file_sync_failure = pause_test(id, "before_file_sync");
#endif
 if (file_sync_failure || syncfd(prepared)) return fail("prepared file sync failed; sibling retained");
#ifdef CODING_HANDOFF_TEST
 prepare_parent_sync_failure = pause_test(id, "before_prepare_parent_sync");
#endif
 if (prepare_parent_sync_failure || syncfd(parent)) return fail("prepared parent sync failed; sibling retained");
 struct stat prep; if (fstat(prepared, &prep)) return fail("prepared identity unavailable");
#ifdef CODING_HANDOFF_TEST
 if (pause_test(id, "prepared_identity")) return fail("prepared identity interrupted before durable owner record; sibling retained");
#endif
 printf("{\"type\":\"prepared\",\"dev\":%llu,\"ino\":%llu,\"parentDev\":%llu,\"parentIno\":%llu,\"pid\":%d,\"sec\":%llu,\"usec\":%llu,\"parentPath\":", (unsigned long long)prep.st_dev, (unsigned long long)prep.st_ino, (unsigned long long)ps.st_dev, (unsigned long long)ps.st_ino, getpid(), process.pbi_start_tvsec, process.pbi_start_tvusec); quote(parentpath); printf(",\"created\":%s}\n", created); fflush(stdout);
 char authorization[200], expected[200]; snprintf(expected, sizeof(expected), "PUBLISH %s %llu %llu\n", id, (unsigned long long)prep.st_dev, (unsigned long long)prep.st_ino);
 if (line(authorization, sizeof(authorization)) || strcmp(authorization, expected)) return fail("no single-use publication authorization; sibling retained");
 if (fdpath(parent, parentpath) || strcmp(parentpath, expectedparent) || fdpath(rfd, rootpath) || strcmp(rootpath, root)) return fail("root/parent relocated before publication; sibling retained");
 struct stat namedprep; char namedhash[65]; int namedfd = openat(parent, handoff, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK);
 if (namedfd < 0 || fstat(namedfd, &namedprep) || namedprep.st_dev != prep.st_dev || namedprep.st_ino != prep.st_ino || hashfd(namedfd, namedhash, NULL) || strcmp(namedhash, newsha)) return fail("prepared entry identity/content changed; no publication");
 close(namedfd);
 /* Compare is deliberately before the test pause: detection after swap is essential. */
 if (edit) { char current[65]; int fd = openat(parent, target, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK); if (fd < 0 || hashfd(fd, current, NULL) || strcmp(current, expectedsha)) return fail("before-image changed before publication; sibling retained"); close(fd); }
#ifdef CODING_HANDOFF_TEST
 if (pause_test(id, "before_publish")) return fail("test pause interrupted; sibling retained");
#endif
 int flags = (edit ? RENAME_SWAP : RENAME_EXCL) | RENAME_NOFOLLOW_ANY | RENAME_RESOLVE_BENEATH;
 if (renameatx_np(parent, handoff, parent, target, flags)) {
  int error = errno; struct stat remaining; char remaininghash[65]; int fd = openat(parent, handoff, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK);
  int known = error == EBUSY || error == EPERM || error == EACCES || error == EEXIST || error == ENOENT || error == ENOTSUP || error == EINVAL || error == EXDEV || error == EROFS;
  int intact = fd >= 0 && !fstat(fd, &remaining) && remaining.st_dev == prep.st_dev && remaining.st_ino == prep.st_ino && !hashfd(fd, remaininghash, NULL) && !strcmp(remaininghash, newsha);
  if (fd >= 0) close(fd);
  result(known && intact ? "not_applied" : "unknown", error == EBUSY ? "rename refused open file (EBUSY); inspect retained sibling" : error == EPERM ? "rename refused (EPERM); inspect retained sibling" : known && intact ? "rename refused; prepared identity/content still at sibling" : "ambiguous rename failure; no replay"); return 0;
 }
#ifdef CODING_HANDOFF_TEST
 if (pause_test(id, "after_publish")) { result("unknown", "test interruption after publication; no replay"); return 0; }
#endif
 int injected_sync = 0;
#ifdef CODING_HANDOFF_TEST
 injected_sync = pause_test(id, "before_publish_parent_sync");
#endif
 int synced = injected_sync || syncfd(parent); char displaced[65] = "", meta[65] = "", visible[65] = ""; struct stat displacedstat = {0};
 int dfd = edit ? openat(parent, handoff, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK) : -1;
 int observed = edit && (dfd < 0 || fstat(dfd, &displacedstat) || hashfd(dfd, displaced, NULL) || signature(dfd, meta));
 int vfd = openat(parent, target, O_RDONLY | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH | O_NONBLOCK); struct stat visibleStat = {0};
 int visibleError = vfd < 0 || fstat(vfd, &visibleStat) || hashfd(vfd, visible, NULL);
 int parentPathError = fdpath(parent, parentpath);
 int relocated = parentPathError || strcmp(parentpath, expectedparent) || fdpath(rfd, rootpath) || strcmp(rootpath, root);
 const char *state = synced || observed || visibleError || parentPathError ? "unknown" : relocated || visibleStat.st_dev != prep.st_dev || visibleStat.st_ino != prep.st_ino || strcmp(visible, newsha) || (edit && ((unsigned long long)displacedstat.st_dev != olddev || (unsigned long long)displacedstat.st_ino != oldino || strcmp(displaced, expectedsha) || strcmp(meta, beforemeta))) ? "conflict" : "applied";
 printf("{\"type\":\"outcome\",\"state\":"); quote(state); printf(",\"reason\":"); quote(parentPathError ? "publication occurred but parent path is unavailable; no replay" : relocated ? "effect applied through relocated parent; inspect observed path" : !strcmp(state, "conflict") ? "post-swap visible/displaced entry differs; retained; visible state is observation only" : !strcmp(state, "unknown") ? "publication occurred; sync/content observation incomplete; no replay" : "publication observed; no workspace atomicity claim");
 printf(",\"visibleSha\":"); quote(visible); printf(",\"visibleDev\":%llu,\"visibleIno\":%llu,\"displacedSha\":", (unsigned long long)visibleStat.st_dev, (unsigned long long)visibleStat.st_ino); quote(displaced);
 if (!parentPathError) { printf(",\"parentPath\":"); quote(parentpath); } printf(",\"created\":%s}\n", created); fflush(stdout);
 return 0;
}
