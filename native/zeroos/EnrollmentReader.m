// Fixed, read-only installer role. Prints the digest of the authenticated local
// enrollment. The launch owner verifies its meaning under installation custody.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <pwd.h>
#import <poll.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>
#import "EnrollmentDigest.h"

#ifndef ENROLLMENT_ISSUER_APP_ID
#error Build with the official issuer application identifier
#endif

static BOOL localLogin(void) {
    struct stat console;
    return getuid() != 0 && geteuid() == getuid() && stat("/dev/console", &console) == 0 &&
           console.st_uid == getuid();
}

static NSData *existingKey(void) {
    // Bind both the restricted entitlement and query to this build's exact issuer identity.
    SecTaskRef task = SecTaskCreateFromSelf(NULL);
    if (!task) return nil;
    NSString *expected = @ENROLLMENT_ISSUER_APP_ID;
    id app = CFBridgingRelease(SecTaskCopyValueForEntitlement(task, CFSTR("com.apple.application-identifier"), NULL));
    id groups = CFBridgingRelease(SecTaskCopyValueForEntitlement(task, CFSTR("keychain-access-groups"), NULL));
    CFRelease(task);
    if (![expected isEqual:app] || ![groups isEqual:@[expected]]) return nil;
    LAContext *context = [LAContext new];
    context.interactionNotAllowed = YES;
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: @"local.zeroos.installer.journal",
        (__bridge id)kSecAttrAccount: @"installed-cutover-v1",
        (__bridge id)kSecAttrAccessGroup: expected,
        (__bridge id)kSecUseDataProtectionKeychain: @YES,
        (__bridge id)kSecUseAuthenticationContext: context,
        (__bridge id)kSecReturnData: @YES
    };
    CFTypeRef value = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &value);
    NSData *data = CFBridgingRelease(value);
    return status == errSecSuccess && [data isKindOfClass:NSData.class] && data.length == 32 ? data : nil;
}

static bool unchanged(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino && a->st_mode == b->st_mode &&
           a->st_uid == b->st_uid && a->st_nlink == b->st_nlink && a->st_size == b->st_size &&
           a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec && a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec &&
           a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec && a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

static NSData *readLocalEnrollment(void) {
    struct passwd *account = getpwuid(getuid());
    if (!account || !account->pw_dir || account->pw_dir[0] != '/') return nil;
    const int flags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK;
    int parent = open(account->pw_dir, flags | O_DIRECTORY);
    if (parent < 0) return nil;
    const char *names[] = {"Library", "Application Support", "zeroOS", "installer-cutover", "maintenance-history"};
    for (size_t i = 0; i < sizeof names / sizeof names[0]; ++i) {
        int next = openat(parent, names[i], flags | O_DIRECTORY);
        close(parent);
        struct stat info;
        if (next < 0) return nil;
        if (fstat(next, &info) || info.st_uid != getuid() || (info.st_mode & 0022) ||
            (i >= 3 && (info.st_mode & 07777) != 0700)) {
            close(next);
            return nil;
        }
        parent = next;
    }
    const char *name = "00000000000000000000000000000000.json";
    int fd = openat(parent, name, flags);
    NSData *result = nil;
    struct stat before, after, named;
    if (fd >= 0 && fstat(fd, &before) == 0 && S_ISREG(before.st_mode) &&
        (before.st_mode & 07777) == 0600 && before.st_uid == getuid() && before.st_nlink == 1 &&
        before.st_size > 0 && before.st_size <= EnrollmentMaxBytes) {
        NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)before.st_size];
        size_t used = 0;
        while (used < data.length) {
            ssize_t n = read(fd, (unsigned char *)data.mutableBytes + used, data.length - used);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) break;
            used += (size_t)n;
        }
        if (used == data.length && fstat(fd, &after) == 0 && unchanged(&before, &after) &&
            fstatat(parent, name, &named, AT_SYMLINK_NOFOLLOW) == 0 && unchanged(&before, &named))
            result = data;
    }
    if (fd >= 0) close(fd);
    close(parent);
    return result;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 1 || !localLogin()) return 1;
        // The parent checks this live process's Developer ID and code directory
        // before asking it to read the enrollment. An unattended launch expires.
        struct pollfd input = {.fd = STDIN_FILENO, .events = POLLIN};
        char request;
        if (poll(&input, 1, 15000) != 1 || read(STDIN_FILENO, &request, 1) != 1 || request != 'R')
            return 1;
        NSData *raw = readLocalEnrollment();
        if (!raw) return 1;
        NSData *key = existingKey();
        char digest[65];
        if (!key || !authenticateEnrollment(raw.bytes, raw.length, key.bytes, digest) || !localLogin())
            return 1;
        return puts(digest) < 0 || fflush(stdout) == EOF;
    }
}
