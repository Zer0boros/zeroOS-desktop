// A separately signed native issuer. Keep the executable as the API's parent.
#import <AppKit/AppKit.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>
#import <Security/SecTrustSettings.h>
#import <CommonCrypto/CommonDigest.h>
#include <dirent.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <libproc.h>
#include <pwd.h>
#include <stdint.h>
#include <sys/stat.h>
#include <unistd.h>
#include <wchar.h>
#include "installer-entry-pins.h"
#include "InstallerEntryActions.h"
#ifndef INSTALLER_FRESH
#define INSTALLER_FRESH 0
#endif
#ifndef INSTALLER_UNIFIED_OFFICIAL
#define INSTALLER_UNIFIED_OFFICIAL 0
#endif
#if INSTALLER_UNIFIED_OFFICIAL && (INSTALLER_FRESH || INSTALLER_OWNER_QUALIFICATION)
#error The unified official installer cannot combine legacy or qualification dispatch
#endif

#ifndef INSTALLER_UNIFIED_PAYLOAD
#define INSTALLER_UNIFIED_PAYLOAD 0
#endif
#if INSTALLER_UNIFIED_OFFICIAL != INSTALLER_UNIFIED_PAYLOAD
#error The native installer mode and sealed Python payload must match
#endif

#if !INSTALLER_OWNER_QUALIFICATION && !INSTALLER_UNIFIED_OFFICIAL
int runInstallerFinder(void);
#endif

#if INSTALLER_OWNER_QUALIFICATION
#define INSTALLER_JOURNAL_SERVICE @"local.zeroos.installer.journal.qualification"
#else
#define INSTALLER_JOURNAL_SERVICE @"local.zeroos.installer.journal"
#endif

#if INSTALLER_OWNER_QUALIFICATION
static NSString *qualificationAccount;

static BOOL privateQualificationDirectory(NSString *path) {
    struct stat info;
    const char *name = path.fileSystemRepresentation;
    return name && lstat(name,&info) == 0 && S_ISDIR(info.st_mode) &&
        info.st_uid == getuid() && (info.st_mode & 07777) == 0700;
}

static BOOL qualificationPath(NSString *path) {
    NSString *parent = [@(getenv("HOME")) stringByAppendingPathComponent:@"Library/Application Support/zeroOS-Installer-Qualification"];
    NSString *prefix = [parent stringByAppendingString:@"/"];
    if (![path hasPrefix:prefix] || !privateQualificationDirectory(parent)) return NO;
    NSArray<NSString *> *pieces = [[path substringFromIndex:prefix.length] componentsSeparatedByString:@"/"];
    NSString *grammar = @"^zeroos-maintenance-test-[a-f0-9]{16}$";
    if (pieces.count != 6 && pieces.count != 8) return NO;
    NSString *run = pieces[0];
    NSString *runPath = [parent stringByAppendingPathComponent:run];
    // Only the private signer and the exact case bundle can see this run's item.
    if ([run rangeOfString:grammar options:NSRegularExpressionSearch].location == NSNotFound ||
        !privateQualificationDirectory(runPath)) return NO;
    if (pieces.count == 6) {
        if (![pieces[1] isEqualToString:@"authority"] ||
            !privateQualificationDirectory([runPath stringByAppendingPathComponent:@"authority"])) return NO;
    } else {
        NSString *cases = [runPath stringByAppendingPathComponent:@"cases"];
        if (![pieces[1] isEqualToString:@"cases"] ||
            [pieces[2] rangeOfString:grammar options:NSRegularExpressionSearch].location == NSNotFound ||
            !privateQualificationDirectory(cases) ||
            !privateQualificationDirectory([cases stringByAppendingPathComponent:pieces[2]]) ||
            ![pieces[3] hasPrefix:@"package-"]) return NO;
    }
    qualificationAccount = [@"qualification-v1-" stringByAppendingString:[run substringFromIndex:@"zeroos-maintenance-test-".length]];
    return YES;
}
#endif

static BOOL localAccount(void) {
    struct stat console;
    return getuid() != 0 && getuid() == geteuid() &&
        stat("/dev/console", &console) == 0 && console.st_uid == getuid();
}

static int approveInstalledAction(const char *pin, NSString *message) {
    if (!localAccount() || !pin || strlen(pin) != 64 || strspn(pin, "0123456789abcdef") != 64) return 0;
    @autoreleasepool {
        LAContext *context = [LAContext new];
        context.touchIDAuthenticationAllowableReuseDuration = 0;
        if (![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:NULL]) return 0;
        dispatch_semaphore_t finished = dispatch_semaphore_create(0);
        __block BOOL approved = NO;
        NSString *reason = [NSString stringWithFormat:@"%@ (%.*s)", message, 12, pin];
        [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL success, NSError *error) {
            approved = success;
            dispatch_semaphore_signal(finished);
        }];
        BOOL replied = dispatch_semaphore_wait(finished, dispatch_time(DISPATCH_TIME_NOW, 120*NSEC_PER_SEC)) == 0;
        [context invalidate];
        return replied && approved && localAccount();
    }
}

__attribute__((visibility("default"))) int zeroos_installer_approve(const char *pin) {
    return approveInstalledAction(pin, @"Approve the verified zeroOS update");
}

static NSString *journalAccessGroup(void) {
    SecTaskRef task = SecTaskCreateFromSelf(kCFAllocatorDefault);
    if (!task) return nil;
    id application = CFBridgingRelease(SecTaskCopyValueForEntitlement(task,
        CFSTR("com.apple.application-identifier"), NULL));
    id accessGroups = CFBridgingRelease(SecTaskCopyValueForEntitlement(task,
        CFSTR("keychain-access-groups"), NULL));
    CFRelease(task);
    if (![application isKindOfClass:NSString.class] || ![accessGroups isKindOfClass:NSArray.class] ||
        ![accessGroups isEqualToArray:@[application]] ||
        [application rangeOfString:@"^[A-Z0-9]{10}\\.local\\.zeroos\\.installer\\.entry$"
                              options:NSRegularExpressionSearch].location == NSNotFound) return nil;
    return application;
}

static NSDictionary *journalAttributes(void) {
    if (!localAccount()) return nil;
    NSString *application = journalAccessGroup();
#if INSTALLER_OWNER_QUALIFICATION
    NSString *account = qualificationAccount;
#else
    NSString *account = @"installed-cutover-v1";
#endif
    if (!application || !account) return nil;
    return @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: INSTALLER_JOURNAL_SERVICE,
        (__bridge id)kSecAttrAccount: account,
        (__bridge id)kSecAttrAccessGroup: application,
        (__bridge id)kSecUseDataProtectionKeychain: @YES,
    };
}

#if INSTALLER_UNIFIED_OFFICIAL
__attribute__((visibility("default"))) int zeroos_installer_fresh_capability(void) {
    // This observes the compiled journal entitlement and active login. It does not open or create the key.
    return journalAttributes() != nil;
}

#import "InstallerPlacementPanel.h"

__attribute__((visibility("default"))) int zeroos_installer_approve_missing_apps(int action, const char *pin) {
    if (![NSThread isMainThread] || placementSession.phase != placementIdle || !zeroos_installer_fresh_capability()) return 0;
    NSString *reason;
    switch (action) {
        case 1: reason = @"Install the missing zeroOS apps and keep the current runtime and data"; break;
        case 2: reason = @"Install the newer zeroOS release and keep the selected data"; break;
        default: return 0;
    }
    if (!approveInstalledAction(pin, reason)) return 0;
    placementApproved(&placementSession, action, pin);
    return 1;
}

__attribute__((visibility("default"))) int zeroos_installer_approve_fresh(int action, const char *pin) {
    const char *reason = installerFreshApprovalReason(action);
    if (!reason || !zeroos_installer_fresh_capability()) return 0;
    return approveInstalledAction(pin, [NSString stringWithUTF8String:reason]);
}
#endif

#if INSTALLER_OWNER_QUALIFICATION
__attribute__((visibility("default"))) int zeroos_installer_qualification_preflight(void) {
    return journalAttributes() != nil;
}

__attribute__((visibility("default"))) int zeroos_installer_qualification_cleanup(void) {
    @autoreleasepool {
        NSDictionary *attributes = journalAttributes();
        if (!attributes) return 0;
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)attributes);
        return status == errSecSuccess || status == errSecItemNotFound;
    }
}
#endif

__attribute__((visibility("default"))) int zeroos_installer_journal_key(int create, void *output) {
    if (!output) return 0;
    @autoreleasepool {
        NSDictionary *attributes = journalAttributes();
        if (!attributes) return 0;
        NSMutableDictionary *query = [attributes mutableCopy];
        query[(__bridge id)kSecReturnData] = @YES;
        CFTypeRef found = NULL;
        OSStatus result = SecItemCopyMatching((__bridge CFDictionaryRef)query, &found);
        if (result == errSecItemNotFound && create == 1) {
            unsigned char bytes[32];
            if (SecRandomCopyBytes(kSecRandomDefault, sizeof bytes, bytes) != errSecSuccess) return 0;
            NSMutableDictionary *item = [attributes mutableCopy];
            item[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;
            item[(__bridge id)kSecValueData] = [NSData dataWithBytes:bytes length:sizeof bytes];
            volatile unsigned char *sensitive = bytes;
            for (size_t offset = 0; offset < sizeof bytes; offset++) sensitive[offset] = 0;
            OSStatus added = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
            if (added != errSecSuccess && added != errSecDuplicateItem) return 0;
            result = SecItemCopyMatching((__bridge CFDictionaryRef)query, &found);
        }
        NSData *data = CFBridgingRelease(found);
        if (result != errSecSuccess || ![data isKindOfClass:NSData.class] || data.length != 32) return 0;
        memcpy(output, data.bytes, 32);
        return 1;
    }
}

#if INSTALLER_UNIFIED_OFFICIAL && defined(INSTALLER_OFFICIAL_TEAM)
#include <mach-o/dyld.h>

#define INSTALLER_OFFICIAL_REQUIREMENT "identifier \"local.zeroos.installer.entry\" and anchor apple generic" \
    " and certificate 1[field.1.2.840.113635.100.6.2.6]" \
    " and certificate leaf[field.1.2.840.113635.100.6.1.13]" \
    " and certificate leaf[subject.OU] = \"" INSTALLER_OFFICIAL_TEAM "\""

// Read only the Info.plist obtained from Security's verified code object.
static int signedEngineNumber(CFDictionaryRef information) {
    CFDictionaryRef plist = CFDictionaryGetValue(information, kSecCodeInfoPList);
    if (!plist || CFGetTypeID(plist) != CFDictionaryGetTypeID()) return 0;
    CFStringRef version = CFDictionaryGetValue(plist, CFSTR("CFBundleVersion"));
    if (!version || CFGetTypeID(version) != CFStringGetTypeID()) return 0;
    CFIndex count = CFStringGetLength(version);
    if (count < 1 || count > 9 || CFStringGetCharacterAtIndex(version, 0) == '0') return 0;
    int engine = 0;
    for (CFIndex index = 0; index < count; index++) {
        UniChar digit = CFStringGetCharacterAtIndex(version, index);
        if (digit < '0' || digit > '9') return 0;
        engine = engine * 10 + digit - '0';
    }
    return engine >= 2 ? engine : 0;
}

static BOOL stable(struct stat first, struct stat last);

static BOOL lowerHex(const char *value, size_t count) {
    return value && strlen(value) == count && strspn(value, "0123456789abcdef") == count;
}

static BOOL runningImageRegion(struct proc_regionwithpathinfo *region) {
    uintptr_t header = (uintptr_t)_dyld_get_image_header(0);
    if (!header || proc_pidinfo(getpid(), PROC_PIDREGIONPATHINFO, header, region, sizeof *region) != sizeof *region)
        return NO;
    const struct proc_regioninfo *info = &region->prp_prinfo;
    return header >= info->pri_address && header - info->pri_address < info->pri_size &&
        (info->pri_protection & VM_PROT_EXECUTE) && region->prp_vip.vip_path[0] == '/' &&
        memchr(region->prp_vip.vip_path, 0, sizeof region->prp_vip.vip_path);
}

static BOOL sameRunningImage(int fd, struct stat initial) {
    struct proc_regionwithpathinfo region;
    struct stat now, leaf;
    if (!runningImageRegion(&region) || fstat(fd, &now) != 0 ||
        lstat(region.prp_vip.vip_path, &leaf) != 0 || !stable(initial, now) || !stable(initial, leaf)) return NO;
    const struct vinfo_stat *vnode = &region.prp_vip.vip_vi.vi_stat;
    return vnode->vst_dev == (uint32_t)now.st_dev && vnode->vst_ino == now.st_ino &&
        S_ISREG(now.st_mode) && now.st_nlink == 1 && (now.st_uid == 0 || now.st_uid == getuid()) &&
        !(now.st_mode & 0022) && now.st_size > 0;
}

static BOOL runningBytesMatch(int fd, struct stat initial, const char *sha256) {
    if (!lowerHex(sha256, 64) || !sameRunningImage(fd, initial)) return NO;
    CC_SHA256_CTX hash;
    CC_SHA256_Init(&hash);
    unsigned char buffer[65536], result[CC_SHA256_DIGEST_LENGTH];
    for (off_t pos = 0; pos < initial.st_size;) {
        size_t count = (size_t)MIN((off_t)sizeof buffer, initial.st_size - pos);
        ssize_t got = pread(fd, buffer, count, pos);
        if (got <= 0) return NO;
        CC_SHA256_Update(&hash, buffer, (CC_LONG)got);
        pos += got;
    }
    CC_SHA256_Final(result, &hash);
    char hex[65];
    for (size_t n = 0; n < sizeof result; n++) snprintf(hex+2*n, 3, "%02x", result[n]);
    return strcmp(hex, sha256) == 0 && sameRunningImage(fd, initial);
}

static BOOL signedRoleExecutableMatches(CFDictionaryRef information, int fd, CFStringRef role) {
    CFStringRef identifier = CFDictionaryGetValue(information, kSecCodeInfoIdentifier);
    CFURLRef executable = CFDictionaryGetValue(information, kSecCodeInfoMainExecutable);
    UInt8 path[PATH_MAX];
    if (!identifier || CFGetTypeID(identifier) != CFStringGetTypeID() ||
        !CFEqual(identifier, role) ||
        !executable || CFGetTypeID(executable) != CFURLGetTypeID() ||
        !CFURLGetFileSystemRepresentation(executable, true, path, sizeof path)) return NO;
    int seen = open((const char *)path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC);
    if (seen < 0) return NO;
    struct stat supplied, actual;
    BOOL matches = fstat(seen, &supplied) == 0 && fstat(fd, &actual) == 0 && stable(supplied, actual);
    close(seen);
    return matches;
}

static BOOL signedExecutableMatches(CFDictionaryRef information, int fd) {
    return signedRoleExecutableMatches(information, fd, CFSTR("local.zeroos.installer.entry"));
}

__attribute__((visibility("default"))) int zeroos_installer_parent_presenter(int pid, int fd) {
    if (pid <= 1 || pid != getppid() || fd < 0) return 0;
    @autoreleasepool {
        NSString *requirement = [@INSTALLER_OFFICIAL_REQUIREMENT stringByReplacingOccurrencesOfString:
            @"local.zeroos.installer.entry" withString:@"local.zeroos.installer.delivery"];
        SecRequirementRef expected = NULL;
        SecCodeRef peer = NULL;
        SecStaticCodeRef disk = NULL;
        CFDictionaryRef info = NULL;
        NSDictionary *attributes = @{(__bridge NSString *)kSecGuestAttributePid: @(pid)};
        BOOL valid = SecRequirementCreateWithString((__bridge CFStringRef)requirement, 0, &expected) == errSecSuccess &&
            SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, 0, &peer) == errSecSuccess &&
            SecCodeCheckValidity(peer, kSecCSNoNetworkAccess, expected) == errSecSuccess &&
            SecCodeCopyStaticCode(peer, 0, &disk) == errSecSuccess &&
            SecStaticCodeCheckValidity(disk, kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSNoNetworkAccess,
                                       expected) == errSecSuccess &&
            SecCodeCopySigningInformation(peer, kSecCSSigningInformation, &info) == errSecSuccess && info &&
            signedRoleExecutableMatches(info, fd, CFSTR("local.zeroos.installer.delivery")) && pid == getppid();
        if (info) CFRelease(info);
        if (disk) CFRelease(disk);
        if (peer) CFRelease(peer);
        if (expected) CFRelease(expected);
        return valid ? 1 : 0;
    }
}

static int verifyOwnIssuer(const char *requirement, char *output, size_t capacity, int *engine,
                           const char *cdhash, int image) {
    const char expectedTeam[] = INSTALLER_OFFICIAL_TEAM;
    if (!requirement || !output || capacity != sizeof expectedTeam || sizeof expectedTeam != 11 ||
        strspn(expectedTeam, "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") != 10 ||
        strcmp(requirement, INSTALLER_OFFICIAL_REQUIREMENT) != 0) return 0;

    SecCodeRef self = NULL;
    SecStaticCodeRef disk = NULL;
    SecRequirementRef expected = NULL, exact = NULL;
    CFDictionaryRef information = NULL;
    CFDataRef expectedData = NULL, ownData = NULL;
    int valid = 0;
    const SecCSFlags strict = kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSNoNetworkAccess;
    if (SecRequirementCreateWithString(CFSTR(INSTALLER_OFFICIAL_REQUIREMENT), kSecCSDefaultFlags, &expected) != errSecSuccess ||
        SecCodeCopySelf(kSecCSDefaultFlags, &self) != errSecSuccess ||
        SecCodeCheckValidity(self, kSecCSNoNetworkAccess, expected) != errSecSuccess ||
        SecCodeCopyStaticCode(self, kSecCSDefaultFlags, &disk) != errSecSuccess ||
        SecStaticCodeCheckValidity(disk, strict, expected) != errSecSuccess ||
        SecCodeCopySigningInformation(self, kSecCSSigningInformation | kSecCSRequirementInformation,
                                      &information) != errSecSuccess || !information) goto cleanup;

    SecRequirementRef sealed = CFDictionaryGetValue(information, kSecCodeInfoDesignatedRequirement);
    SecRequirementRef implicit = CFDictionaryGetValue(information, kSecCodeInfoImplicitDesignatedRequirement);
    CFStringRef team = CFDictionaryGetValue(information, kSecCodeInfoTeamIdentifier);
    if (!sealed || !implicit || sealed == implicit || CFGetTypeID(sealed) != SecRequirementGetTypeID() ||
        !team || CFGetTypeID(team) != CFStringGetTypeID() || !CFEqual(team, CFSTR(INSTALLER_OFFICIAL_TEAM)) ||
        SecRequirementCopyData(expected, kSecCSDefaultFlags, &expectedData) != errSecSuccess ||
        SecRequirementCopyData(sealed, kSecCSDefaultFlags, &ownData) != errSecSuccess ||
        !expectedData || !ownData || !CFEqual(expectedData, ownData)) goto cleanup;

    if (engine) {
        int number = signedEngineNumber(information);
        if (!number) goto cleanup;
        NSString *versioned = [NSString stringWithFormat:@"(%s) and info[CFBundleVersion] = \"%d\"",
                                                        INSTALLER_OFFICIAL_REQUIREMENT, number];
        if (image >= 0) {
            if (!lowerHex(cdhash, 40) || !signedExecutableMatches(information, image)) goto cleanup;
            versioned = [versioned stringByAppendingFormat:@" and cdhash H\"%s\"", cdhash];
        }
        if (SecRequirementCreateWithString((__bridge CFStringRef)versioned, kSecCSDefaultFlags, &exact) != errSecSuccess ||
            SecCodeCheckValidity(self, kSecCSNoNetworkAccess, exact) != errSecSuccess ||
            SecStaticCodeCheckValidity(disk, strict, exact) != errSecSuccess) goto cleanup;
        *engine = number;
    }
    valid = CFStringGetCString(team, output, capacity, kCFStringEncodingASCII) ? 1 : 0;
cleanup:
    if (exact) CFRelease(exact);
    if (ownData) CFRelease(ownData);
    if (expectedData) CFRelease(expectedData);
    if (information) CFRelease(information);
    if (disk) CFRelease(disk);
    if (self) CFRelease(self);
    if (expected) CFRelease(expected);
    return valid;
}

__attribute__((visibility("default"))) int zeroos_installer_own_team(const char *requirement, void *output, size_t capacity) {
    return verifyOwnIssuer(requirement, output, capacity, NULL, NULL, -1);
}

__attribute__((visibility("default"))) int zeroos_installer_own_engine(const char *requirement) {
    char team[11];
    int engine = 0;
    return verifyOwnIssuer(requirement, team, sizeof team, &engine, NULL, -1) ? engine : 0;
}

// The inputs are from this running release's separately authenticated W2, including
// on recovery with a newer official issuer. No caller path chooses the executable.
__attribute__((visibility("default"))) int zeroos_installer_own_identity(const char *requirement,
                                                                        const char *sha256, const char *cdhash) {
    struct proc_regionwithpathinfo region;
    if (!lowerHex(sha256, 64) || !lowerHex(cdhash, 40) || !runningImageRegion(&region)) return 0;
    int fd = open(region.prp_vip.vip_path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return 0;
    struct stat initial;
    char team[11];
    int engine = 0;
    BOOL valid = fstat(fd, &initial) == 0 && runningBytesMatch(fd, initial, sha256) &&
        verifyOwnIssuer(requirement, team, sizeof team, &engine, cdhash, fd) &&
        sameRunningImage(fd, initial);
    close(fd);
    return valid ? engine : 0;
}

// 205 S3 B4c (a) quit request: begin
// Gate 2026-12-07 §5 steps 4 and 6 (F8). Role 1 is the zeroOS app and role 2 is ZER0 of the installed pair: a
// compiled role, never a caller-chosen target. Only running apps with that bundle identifier, whose bundle is
// the fixed /Applications path and whose running code satisfies this issuer's own team requirement, are
// observed or asked. The request is the standard macOS quit request (as Cmd-Q): the app runs its own quit path
// and alerts and may refuse. No forced quit is compiled here. Both exports return a bool only.
static NSArray<NSRunningApplication *> *installedPairApplications(int role) {
    NSString *identifier = role == 1 ? @"local.zeroos.controller.development"
                         : role == 2 ? @"local.zeroos.zer0.development" : nil;
    NSString *path = role == 1 ? @"/Applications/zeroOS.app" : role == 2 ? @"/Applications/ZER0.app" : nil;
    if (!identifier || !path || !localAccount()) return @[];
    // The issuer blocks its main thread while Python runs: let workspace updates arrive first.
    if ([NSThread isMainThread]) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    NSString *text = [NSString stringWithFormat:@"identifier \"%@\" and anchor apple generic"
        " and certificate 1[field.1.2.840.113635.100.6.2.6]"
        " and certificate leaf[field.1.2.840.113635.100.6.1.13]"
        " and certificate leaf[subject.OU] = \"%s\"", identifier, INSTALLER_OFFICIAL_TEAM];
    SecRequirementRef requirement = NULL;
    if (SecRequirementCreateWithString((__bridge CFStringRef)text, kSecCSDefaultFlags, &requirement) != errSecSuccess)
        return @[];
    NSURL *installed = [NSURL fileURLWithPath:path isDirectory:YES].URLByStandardizingPath;
    NSMutableArray<NSRunningApplication *> *found = [NSMutableArray array];
    for (NSRunningApplication *application in [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier]) {
        pid_t pid = application.processIdentifier;
        char image[PROC_PIDPATHINFO_MAXSIZE];
        if (application.terminated || pid <= 0 || ![application.bundleURL.URLByStandardizingPath isEqual:installed] ||
            proc_pidpath(pid, image, sizeof image) <= 0) continue;
        SecCodeRef code = NULL;
        NSDictionary *attributes = @{(__bridge NSString *)kSecGuestAttributePid: @(pid)};
        if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, kSecCSDefaultFlags, &code) == errSecSuccess &&
            SecCodeCheckValidity(code, kSecCSNoNetworkAccess, requirement) == errSecSuccess) [found addObject:application];
        if (code) CFRelease(code);
    }
    CFRelease(requirement);
    return found;
}

__attribute__((visibility("default"))) int zeroos_installer_app_running(int role) {
    @autoreleasepool {
        return installedPairApplications(role).count > 0 ? 1 : 0;
    }
}

__attribute__((visibility("default"))) int zeroos_installer_request_quit(int role) {
    @autoreleasepool {
        BOOL asked = NO;
        for (NSRunningApplication *application in installedPairApplications(role)) asked = [application terminate] || asked;
        return asked ? 1 : 0;
    }
}
// 205 S3 B4c (a) quit request: end
#endif

__attribute__((visibility("default"))) int zeroos_installer_trust(void *output) {
    if (!localAccount() || output == NULL) return 0;
    CC_SHA256_CTX digest;
    CC_SHA256_Init(&digest);
    for (SecTrustSettingsDomain domain = kSecTrustSettingsDomainUser; domain <= kSecTrustSettingsDomainAdmin; domain++) {
        CFDataRef encoded = NULL;
        OSStatus result = SecTrustSettingsCreateExternalRepresentation(domain, &encoded);
        NSData *data = CFBridgingRelease(encoded);
        if (result != errSecSuccess && result != errSecNoTrustSettings) return 0;
        if (data.length > 16 * 1024 * 1024) return 0;
        uint64_t length = data.length;
        CC_SHA256_Update(&digest, &length, sizeof length);
        if (length) CC_SHA256_Update(&digest, data.bytes, (CC_LONG)length);
    }
    CC_SHA256_Final(output, &digest);
    return 1;
}

static BOOL stable(struct stat first, struct stat last) {
    return first.st_dev == last.st_dev && first.st_ino == last.st_ino && first.st_mode == last.st_mode &&
        first.st_uid == last.st_uid && first.st_size == last.st_size && first.st_nlink == last.st_nlink &&
        first.st_ctimespec.tv_sec == last.st_ctimespec.tv_sec &&
        first.st_ctimespec.tv_nsec == last.st_ctimespec.tv_nsec;
}

typedef struct {
    const char *name;
    const unsigned char *code;
    int size;
#if INSTALLER_UNIFIED_OFFICIAL
    int is_package;
    struct _object *(*get_code)(void);
#endif
} FrozenModule;

typedef struct {
    const char *leaf;
    const char *module;
    const char *sha256;
    off_t size;
    uintptr_t signatureOffset;
    size_t signatureSize;
    unsigned char cdHash[USER_FSIGNATURES_CDHASH_LEN];
} InstallerNativePin;

#include "installer-entry-stdlib.h"
#include "installer-entry-native.h"

static const size_t installerNativeCount = sizeof(installerNativePins) / sizeof(*installerNativePins);

static BOOL verifyNativeBytes(int descriptor, struct stat first, const InstallerNativePin *pin) {
    if (!S_ISREG(first.st_mode) || first.st_nlink != 1 || first.st_size != pin->size ||
            (first.st_uid != 0 && first.st_uid != getuid()) || (first.st_mode & 0022)) return NO;
    CC_SHA256_CTX digest;
    CC_SHA256_Init(&digest);
    unsigned char buffer[65536];
    off_t offset = 0;
    while (offset < first.st_size) {
        ssize_t amount = pread(descriptor, buffer, MIN(sizeof buffer, (size_t)(first.st_size-offset)), offset);
        if (amount <= 0) return NO;
        CC_SHA256_Update(&digest, buffer, (CC_LONG)amount);
        offset += amount;
    }
    struct stat last;
    if (fstat(descriptor, &last) != 0 || !stable(first,last)) return NO;
    unsigned char result[CC_SHA256_DIGEST_LENGTH];
    char hex[65];
    CC_SHA256_Final(result, &digest);
    for (NSUInteger index = 0; index < sizeof result; index++) snprintf(hex+2*index, 3, "%02x", result[index]);
    return strcmp(hex,pin->sha256) == 0;
}

#if INSTALLER_UNIFIED_OFFICIAL && defined(INSTALLER_OFFICIAL_TEAM)
#import "InstallerOwnedPythonTeam.h"
#endif

static BOOL requirePythonSignature(int descriptor, const InstallerNativePin *pin) {
    fsignatures_t image = {0,(void *)pin->signatureOffset,pin->signatureSize,sizeof(image),{0},0};

    fchecklv_t validation = {0,0,NULL};
    BOOL validated = fcntl(descriptor,F_ADDFILESIGS_INFO,&image) == 0 &&
        image.fs_hash_type == 2 && memcmp(image.fs_cdhash,pin->cdHash,sizeof(pin->cdHash)) == 0 &&
        fcntl(descriptor,F_CHECK_LV,&validation) == 0;
#if INSTALLER_UNIFIED_OFFICIAL && defined(INSTALLER_OFFICIAL_TEAM)
    return validated && ownedPythonTeam(descriptor, @INSTALLER_OFFICIAL_TEAM);
#elif INSTALLER_UNIFIED_OFFICIAL
    return NO;
#else
    fgetsigsinfo_t platform = {0,GETSIGSINFO_PLATFORM_BINARY,0};
    return validated && fcntl(descriptor,F_GETSIGSINFO,&platform)==0 && platform.fg_sig_is_platform==1;
#endif
}

// Paths come from the compiled member table. Hold every directory during traversal.
static int ownedDirectory(int parent, const char *leaf) {
    int fd = openat(parent,leaf,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    struct stat st;
    if (fd >= 0 && fstat(fd,&st)==0 && (st.st_uid==0 || st.st_uid==getuid()) && !(st.st_mode&0022))
        return fd;
    if (fd>=0) close(fd);
    return -1;
}

static BOOL holdPythonTree(int dir, NSString *prefix, int *held, size_t *count) {
    int copy = fcntl(dir,F_DUPFD_CLOEXEC,3);
    if (copy<0) return NO;
    DIR *stream = fdopendir(copy);
    if (!stream) { close(copy); return NO; }
    BOOL ok = YES;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(stream);
        if (!entry) { if (errno) ok = NO; break; }
        const char *name = entry->d_name;
        if (!strcmp(name,".") || !strcmp(name,"..")) continue;
        NSString *leaf = [NSString stringWithUTF8String:name];
        if (!leaf) { ok=NO; break; }
        NSString *path = prefix.length ? [prefix stringByAppendingPathComponent:leaf] : leaf;
        NSString *subtree = [path stringByAppendingString:@"/"];
        BOOL directory = NO;
        size_t index = 0;
        for (;index<installerNativeCount;index++) {
            NSString *expected = @(installerNativePins[index].leaf);
            if ([expected isEqualToString:path]) break;
            if ([expected hasPrefix:subtree]) directory = YES;
        }
        if (index<installerNativeCount) {
            const InstallerNativePin *pin = &installerNativePins[index];
            if (held[index]>=0 || ++*count>installerNativeCount) { ok=NO; break; }
            int fd = openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
            held[index] = fd;
            struct stat st;
            ok = fd>=0 && fstat(fd,&st)==0 && verifyNativeBytes(fd,st,pin) && requirePythonSignature(fd,pin);
        } else if (directory) {
            int child = ownedDirectory(dir,name);
            ok = child>=0 && holdPythonTree(child,path,held,count);
            if (child>=0) close(child);
        } else ok = NO;
        if (!ok) break;
    }
    closedir(stream);
    return ok;
}

static void *loadVerifiedPython(int fd, const InstallerNativePin *pin) {
    struct stat st;
    if (fstat(fd,&st) || !verifyNativeBytes(fd,st,pin) || !requirePythonSignature(fd,pin)) return NULL;
    char alias[32];
    snprintf(alias,sizeof alias,"/dev/fd/%d",fd);
    void *image = dlopen(alias, RTLD_NOW | (*pin->module ? RTLD_LOCAL : RTLD_GLOBAL));
    return image && verifyNativeBytes(fd,st,pin) && requirePythonSignature(fd,pin) ? image : NULL;
}

static BOOL useFrozenStdlib(FrozenModule **registered) {
    size_t count = 0;
    if (*registered) while (count < 128 && (*registered)[count].name) count++;
    if (count == 128) return NO;
    size_t extra = sizeof(installerFrozenModules)/sizeof(*installerFrozenModules);
    FrozenModule *total = calloc(count+extra,sizeof(*total));
    if (!total) return NO;
    if (count) memcpy(total,*registered,count*sizeof(*total));
    memcpy(total+count,installerFrozenModules,sizeof(installerFrozenModules));
    *registered = total;
    return YES;
}

static BOOL establishAccountHome(void) {
    uid_t uid = getuid();
    struct passwd observed, *entry = NULL;
    char storage[16384], canonical[PATH_MAX];
    struct stat info;
    return uid != 0 && uid == geteuid() && getpwuid_r(uid,&observed,storage,sizeof storage,&entry) == 0 && entry &&
        entry->pw_uid == uid && entry->pw_dir && entry->pw_dir[0] == '/' &&
        realpath(entry->pw_dir,canonical) && strcmp(canonical,entry->pw_dir) == 0 &&
        stat(canonical,&info) == 0 && S_ISDIR(info.st_mode) && info.st_uid == uid &&
        setenv("HOME",canonical,1) == 0;
}

static int runEmbeddedPython(int directory, char *path, char *action) {

    int held[installerNativeCount];
    for (size_t index = 0; index < installerNativeCount; index++) held[index] = -1;
    int result = 76;
#if INSTALLER_UNIFIED_OFFICIAL
    if (setenv("OPENSSL_CONF","/dev/null",1) || setenv("OPENSSL_CONF_INCLUDE","/var/empty",1) ||
        setenv("OPENSSL_MODULES","/var/empty",1) || setenv("OPENSSL_ENGINES","/var/empty",1) ||
        setenv("SSL_CERT_FILE","/etc/ssl/cert.pem",1) || setenv("SSL_CERT_DIR","/var/empty",1)) return 76;
#endif
    size_t count = 0;
    BOOL admitted = holdPythonTree(directory,@"",held,&count) && count == installerNativeCount;
    void *library = NULL;
    void *images[installerNativeCount];
    for (size_t i=0; admitted && i<installerNativeCount; i++) {
        const InstallerNativePin *pin=&installerNativePins[i];
        images[i]=loadVerifiedPython(held[i],pin);
        admitted=images[i]!=NULL;
        if (!strcmp(pin->leaf,"Python") || !strcmp(pin->leaf,"Python3")) library=images[i];
    }
    if (!admitted) library=NULL;
    if (library) {
        void (*setPath)(const wchar_t *) = dlsym(library,"Py_SetPath");
        int (*python)(int,char **) = dlsym(library,"Py_BytesMain");
        int (*append)(const char *,void *(*)(void)) = dlsym(library,"PyImport_AppendInittab");
        FrozenModule **registered = dlsym(library,"PyImport_FrozenModules");
        BOOL ready = setPath && python && append && registered && useFrozenStdlib(registered);
        for (size_t index = 0; ready && index < installerNativeCount; index++) {
            const InstallerNativePin *pin = &installerNativePins[index];
            if (!*pin->module) continue;
            void *extension = images[index];
            char symbol[80];
            int length = snprintf(symbol,sizeof symbol,"PyInit_%s",pin->module);
            void *(*initialize)(void) = extension && length > 0 && length < sizeof symbol ? dlsym(extension,symbol) : NULL;
            ready = initialize && append(pin->module,initialize) == 0;
        }
        if (ready) {
            // Only signed, in-memory Python modules and registered platform
            // extensions are importable. A character device cannot be a directory.
            setPath(L"/dev/null/zeroos-frozen-stdlib");
            char *arguments[] = {path,"-I","-B","-S","-c",(char *)INSTALLER_PYTHON_PROGRAM,action,NULL};
            result = python(7,arguments);
        }
    }
    for (size_t index = 0; index < installerNativeCount; index++) if (held[index] >= 0) close(held[index]);
    return result;
}

int main(int argc, char **argv) {
#if !INSTALLER_OWNER_QUALIFICATION && !INSTALLER_UNIFIED_OFFICIAL
    if (argc == 1) return runInstallerFinder();
#endif
    if (argc != 2) return 2;
#if INSTALLER_UNIFIED_OFFICIAL
    const InstallerEntryMode mode = InstallerEntryUnifiedOfficial;
#elif INSTALLER_FRESH
    const InstallerEntryMode mode = InstallerEntryLegacyFresh;
#elif INSTALLER_OWNER_QUALIFICATION
    const InstallerEntryMode mode = InstallerEntryOwnerQualification;
#else
    const InstallerEntryMode mode = InstallerEntryLegacyUpdate;
#endif
    if (!installerEntryAllows(mode, argv[1])) return 2;
    @autoreleasepool {
#if INSTALLER_UNIFIED_OFFICIAL
        NSOperatingSystemVersion version = NSProcessInfo.processInfo.operatingSystemVersion;
        if (installerPublicActionRequiresSupportedHost(argv[1]) &&
                !installerPublicHostSupported(version.majorVersion, version.minorVersion)) return 76;
#endif
        char path[PROC_PIDPATHINFO_MAXSIZE], canonical[PATH_MAX];
        if (proc_pidpath(getpid(),path,sizeof path) <= 0 || !realpath(path,canonical) ||
                strcmp(path,canonical) || !establishAccountHome()) return 76;
        NSString *entry = @(path);
        if (![entry hasSuffix:@"/ZeroOSInstaller.app/Contents/MacOS/installer-entry"]) return 76;
#if INSTALLER_OWNER_QUALIFICATION
        if (!qualificationPath(entry)) return 76;
#endif
        NSString *location = [entry.stringByDeletingLastPathComponent stringByDeletingLastPathComponent];
        int parent = open(location.fileSystemRepresentation,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (parent < 0) return 76;
        int resources = openat(parent,"Resources",O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        close(parent);
        if (resources < 0) return 76;
        int runtime = openat(resources,INSTALLER_PYTHON_DIRECTORY,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        close(resources);
        if (runtime < 0) return 76;
        struct stat info;
        int result = 76;
        if (!fstat(runtime,&info) && (info.st_uid==getuid() || info.st_uid==0) && !(info.st_mode & 0022))
            result = runEmbeddedPython(runtime,path,argv[1]);
        close(runtime);
        return result;
    }
}
