/* Read-only directory/volume identity facts for restart-stable authority.
 * Opens one directory without following its final link, reads its kernel mount
 * facts, then opens that mount's root and reads the volume UUID (getattrlist
 * returns volume attributes only for a volume root). Both descriptors stay
 * open while the root's device is compared with the directory's device, so the
 * UUID is bound to the same mounted file system. Policy is decided by the
 * caller; this helper never writes. */
#include <sys/attr.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <uuid/uuid.h>

#define SYSTEM_DATA_MOUNT "/System/Volumes/Data"

struct volume_uuid { u_int32_t length; attribute_set_t returned; uuid_t uuid; } __attribute__((packed));

static int refuse(void) { printf("{\"available\":false}\n"); return 0; }

int main(int argc, char **argv) {
  if (argc != 2 || argv[1][0] != '/') return refuse();
  int directory = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (directory < 0) return refuse();
  struct stat st; struct statfs fs;
  if (fstat(directory, &st) || fstatfs(directory, &fs)) { close(directory); return refuse(); }
  fs.f_mntonname[sizeof fs.f_mntonname - 1] = 0; fs.f_fstypename[sizeof fs.f_fstypename - 1] = 0;
  int root = open(fs.f_mntonname, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat rst; char uuid[37] = "";
  if (root >= 0 && fstat(root, &rst) == 0 && rst.st_dev == st.st_dev) {
    struct attrlist request = { ATTR_BIT_MAP_COUNT, 0, ATTR_CMN_RETURNED_ATTRS, ATTR_VOL_INFO | ATTR_VOL_UUID, 0, 0, 0 };
    struct volume_uuid value; memset(&value, 0, sizeof value);
    if (fgetattrlist(root, &request, &value, sizeof value, 0) == 0 && (value.returned.volattr & ATTR_VOL_UUID)) uuid_unparse_upper(value.uuid, uuid);
  }
  struct stat again;
  int same = root >= 0 && fstat(directory, &again) == 0 && again.st_dev == st.st_dev && again.st_ino == st.st_ino && rst.st_dev == st.st_dev;
  if (root >= 0) close(root);
  close(directory);
  if (!same || !uuid[0]) return refuse();
  printf("{\"available\":true,\"dev\":%d,\"ino\":\"%llu\",\"owner\":%u,\"flags\":%u,\"flagsExt\":%u,"
         "\"apfs\":%s,\"systemDataMount\":%s,\"uuid\":\"%s\"}\n",
         st.st_dev, (unsigned long long)st.st_ino, fs.f_owner, fs.f_flags, fs.f_flags_ext,
         strcmp(fs.f_fstypename, "apfs") == 0 ? "true" : "false",
         strcmp(fs.f_mntonname, SYSTEM_DATA_MOUNT) == 0 ? "true" : "false", uuid);
  return 0;
}
