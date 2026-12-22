#import "InstallerPublicPresenter.h"
#import "InstallerPublicCheck.h"
#import "InstallerOuterBuild.h"
#import <Security/Security.h>
#include <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

static const SecCSFlags strict = kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSNoNetworkAccess;

static BOOL sameNode(struct stat a, struct stat b) {
    return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

static BOOL stable(struct stat a, struct stat b) {
    return sameNode(a,b) && a.st_mode == b.st_mode && a.st_size == b.st_size && a.st_nlink == b.st_nlink &&
        a.st_uid == b.st_uid && a.st_gid == b.st_gid &&
        a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec && a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec &&
        a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec && a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec;
}

static NSString *hex(NSData *data) {
    if (!data) return nil;
    NSMutableString *out = [NSMutableString stringWithCapacity:2*data.length];
    const unsigned char *p = data.bytes;
    for (NSUInteger i=0; i<data.length; ++i) [out appendFormat:@"%02x",p[i]];
    return out;
}

static BOOL hexPin(id value, NSUInteger size) {
    if (![value isKindOfClass:NSString.class] || [value length] != size) return NO;
    const char *s = [value UTF8String];
    return s && strlen(s) == size && strspn(s,"0123456789abcdef") == size;
}

static NSString *digest(NSData *data) {
    if (!data || data.length > UINT32_MAX) return nil;
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, hash);
    return hex([NSData dataWithBytes:hash length:sizeof(hash)]);
}

static NSData *readHeld(NSFileHandle *handle, off_t limit) {
    if (!handle) return nil;
    int fd = handle.fileDescriptor;
    struct stat a,b;
    if (fstat(fd,&a) || !S_ISREG(a.st_mode) || a.st_size <= 0 || a.st_size > limit) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)a.st_size];
    NSUInteger offset = 0;
    while (offset < data.length) {
        ssize_t got = pread(fd, (char *)data.mutableBytes+offset, data.length-offset, (off_t)offset);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) return nil;
        offset += (NSUInteger)got;
    }
    return !fstat(fd,&b) && stable(a,b) ? data : nil;
}

typedef BOOL (^Recheck)(void);
@interface ZOOuterCustody : NSObject
@property(strong) NSMutableArray<Recheck> *checks;
@property(strong) NSFileHandle *issuerFile;
@property(copy) NSString *issuerExact;
- (BOOL)verifyBeforeLaunch:(NSURL *)entry;
- (BOOL)verifyRunning:(pid_t)pid;
@end

static SecRequirementRef requirement(NSString *text) CF_RETURNS_RETAINED {
    SecRequirementRef result = NULL;
    return SecRequirementCreateWithString((__bridge CFStringRef)text,0,&result) == 0 ? result : NULL;
}

// Enforce both the external role and the explicitly sealed DR. Keep the separately
// measured version/image constraint in the external check, outside the base DR.
static BOOL inspect(SecStaticCodeRef disk, SecCodeRef live, NSString *base, NSString *external,
                    NSFileHandle *file) {
    if (!disk) return NO;
    SecRequirementRef role = requirement(base), exact = requirement(external);
    CFDictionaryRef info = NULL;
    CFDataRef want = NULL, seen = NULL;
    BOOL valid = NO;
    if (role && exact && SecStaticCodeCheckValidity(disk,strict,exact) == 0 &&
        (!live || SecCodeCheckValidity(live,kSecCSNoNetworkAccess,exact) == 0) &&
        SecCodeCopySigningInformation(disk,kSecCSSigningInformation|kSecCSRequirementInformation,&info) == 0 && info) {
        SecRequirementRef dr = (SecRequirementRef)CFDictionaryGetValue(info,kSecCodeInfoDesignatedRequirement);
        SecRequirementRef implicit = (SecRequirementRef)CFDictionaryGetValue(info,kSecCodeInfoImplicitDesignatedRequirement);
        valid = dr && implicit && dr != implicit && CFGetTypeID(dr) == SecRequirementGetTypeID() &&
                SecRequirementCopyData(dr,0,&seen) == 0 && SecRequirementCopyData(role,0,&want) == 0 &&
                seen && want && CFEqual(seen,want);
        if (valid && file) {
            NSURL *url = (__bridge NSURL *)CFDictionaryGetValue(info,kSecCodeInfoMainExecutable);
            NSNumber *flags = (__bridge NSNumber *)CFDictionaryGetValue(info,kSecCodeInfoFlags);
            struct stat named, held;
            valid = [flags isKindOfClass:NSNumber.class] && (flags.unsignedIntValue & kSecCodeSignatureRuntime) &&
                    url && CFGetTypeID((__bridge CFTypeRef)url)==CFURLGetTypeID() && url.isFileURL &&
                    !lstat(url.fileSystemRepresentation,&named) && !fstat(file.fileDescriptor,&held) && sameNode(named,held);
            if (valid && live) {
                NSData *unique = (__bridge NSData *)CFDictionaryGetValue(info,kSecCodeInfoUnique);
                NSString *pinned = [unique isKindOfClass:NSData.class] && unique.length == 20
                    ? [NSString stringWithFormat:@"(%@) and cdhash H\"%@\"",external,hex(unique)] : nil;
                SecRequirementRef image = pinned ? requirement(pinned) : NULL;
                valid = image && SecCodeCheckValidity(live,kSecCSNoNetworkAccess,image) == 0;
                if (image) CFRelease(image);
            }
        }
    }
    if (seen) CFRelease(seen);
    if (want) CFRelease(want);
    if (info) CFRelease(info);
    if (role) CFRelease(role);
    if (exact) CFRelease(exact);
    return valid;
}

static BOOL diskCode(NSURL *url, NSString *base, NSString *external, NSFileHandle *file) {
    SecStaticCodeRef disk = NULL;
    if (SecStaticCodeCreateWithPath((__bridge CFURLRef)url,0,&disk) != 0 || !disk) return NO;
    BOOL valid = inspect(disk,NULL,base,external,file);
    CFRelease(disk);
    return valid;
}

static BOOL liveCode(SecCodeRef code, NSString *base, NSString *external, NSFileHandle *file) {
    SecStaticCodeRef disk = NULL;
    if (!code || SecCodeCopyStaticCode(code,0,&disk) != 0 || !disk) return NO;
    BOOL valid = inspect(disk,code,base,external,file);
    CFRelease(disk);
    return valid;
}

@implementation ZOOuterCustody
- (instancetype)init {
    if ((self = [super init])) _checks = [NSMutableArray array];
    return self;
}
- (NSFileHandle *)hold:(NSString *)name parent:(NSFileHandle *)parent directory:(BOOL)dir sealed:(BOOL)sealed {
    if (!parent || !name.length || [name containsString:@"/"] || [name isEqual:@"."] || [name isEqual:@".."]) return nil;
    int fd = openat(parent.fileDescriptor,name.fileSystemRepresentation,
                    O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK|(dir ? O_DIRECTORY : 0));
    if (fd < 0) return nil;
    NSFileHandle *file = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
    struct stat initial;
    if (fstat(fd,&initial) || (dir ? !S_ISDIR(initial.st_mode) : (!S_ISREG(initial.st_mode) || initial.st_nlink != 1))
            || (sealed && ((initial.st_mode & 0022) || (initial.st_uid != 0 && initial.st_uid != geteuid())))) return nil;
    Recheck check = ^BOOL{
        struct stat named, opened;
        return !fstatat(parent.fileDescriptor,name.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW) &&
            !fstat(file.fileDescriptor,&opened) && sameNode(named,opened) &&
            (sealed ? stable(initial,opened) : sameNode(initial,opened));
    };
    if (!check()) return nil;
    [_checks addObject:check];
    return file;
}
- (NSFileHandle *)path:(NSString *)relative below:(NSFileHandle *)base directory:(BOOL)dir {
    NSArray *parts = relative.pathComponents;
    for (NSUInteger i=0; i<parts.count; ++i) {
        base = [self hold:parts[i] parent:base directory:i+1 < parts.count || dir sealed:YES];
        if (!base) return nil;
    }
    return base;
}
- (BOOL)stable {
    for (Recheck check in _checks) if (!check()) return NO;
    return _checks.count > 0;
}
- (BOOL)verifyBeforeLaunch:(NSURL *)entry {
    NSURL *outer = NSBundle.mainBundle.bundleURL;
    NSString *installerPath = @"Contents/Resources/Installer";
    NSString *issuerPath = @"payload/ZeroOSInstaller.app";
    NSString *binaryPath = @"Contents/MacOS/installer-entry";
    NSURL *layout = [outer URLByAppendingPathComponent:installerPath];
    NSURL *issuer = [layout URLByAppendingPathComponent:issuerPath];
    if (!outer.isFileURL || ![outer.lastPathComponent isEqual:@"Install zeroOS.app"] ||
        ![entry.path isEqual:[issuer URLByAppendingPathComponent:binaryPath].path] || _checks.count) return NO;
    int root = open("/",O_RDONLY|O_DIRECTORY|O_CLOEXEC);
    if (root < 0) return NO;
    NSFileHandle *app = [[NSFileHandle alloc] initWithFileDescriptor:root closeOnDealloc:YES];
    NSArray *parts = outer.path.pathComponents;
    if (![parts.firstObject isEqual:@"/"]) return NO;
    for (NSUInteger i=1; i<parts.count; ++i) {
        app = [self hold:parts[i] parent:app directory:YES sealed:i+1==parts.count];
        if (!app) return NO;
    }
    NSFileHandle *presenter = [self path:@"Contents/MacOS/zeroos-installer" below:app directory:NO];
    SecCodeRef own = NULL;
    if (!presenter || SecCodeCopySelf(0,&own) || !own) return NO;
    BOOL verified = liveCode(own,@ZO_OUTER_ROLE,@ZO_OUTER_ROLE,presenter);
    CFRelease(own);
    if (!verified || !diskCode(outer,@ZO_OUTER_ROLE,@ZO_OUTER_ROLE,presenter)) return NO;
    NSFileHandle *base = [self path:installerPath below:app directory:YES];
    NSString *carrierName = @"Update Authentication.bundle";
    NSFileHandle *carrier = [self path:carrierName below:base directory:YES];
    NSData *plist = readHeld([self path:@"Contents/Info.plist" below:carrier directory:NO],4096);
    NSPropertyListFormat format;
    id parsed = plist ? [NSPropertyListSerialization propertyListWithData:plist options:0 format:&format error:NULL] : nil;
    if (![parsed isKindOfClass:NSDictionary.class] || format!=NSPropertyListBinaryFormat_v1_0) return NO;
    NSString *manifestPin = parsed[@"IncomingManifestSHA256"];
    if (!hexPin(manifestPin,64) || ![parsed isEqual:@{@"CFBundleIdentifier":@"local.zeroos.update-delivery",
        @"CFBundlePackageType":@"BNDL",@"CFBundleVersion":@"2",@"IncomingManifestSHA256":manifestPin}]) return NO;
    NSString *boundCarrier = [NSString stringWithFormat:@"(%@) and info[IncomingManifestSHA256] = \"%@\"",@ZO_CARRIER_ROLE,manifestPin];
    if (!diskCode([layout URLByAppendingPathComponent:carrierName],@ZO_CARRIER_ROLE,boundCarrier,nil)) return NO;
    NSData *raw = readHeld([self path:@"payload/installation-package.json" below:base directory:NO],4*1024*1024);
    if (![digest(raw) isEqual:manifestPin]) return NO;
    id manifest = [NSJSONSerialization JSONObjectWithData:raw options:0 error:NULL];
    if (![manifest isKindOfClass:NSDictionary.class] || ![manifest[@"schema"] isEqual:@3] ||
        ![manifest[@"cutover"] isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *pins = manifest[@"cutover"];
    if (pins.count!=3 || !hexPin(pins[@"issuerSHA256"],64) || !hexPin(pins[@"issuerCDHash"],40) ||
        !hexPin(pins[@"issuerProfileSHA256"],64)) return NO;
    NSFileHandle *nested = [self path:issuerPath below:base directory:YES];
    self.issuerFile = [self path:binaryPath below:nested directory:NO];
    NSData *profile = readHeld([self path:@"Contents/embedded.provisionprofile" below:nested directory:NO],4*1024*1024);
    if (![digest(profile) isEqual:pins[@"issuerProfileSHA256"]] ||
        ![digest(readHeld(self.issuerFile,64*1024*1024)) isEqual:pins[@"issuerSHA256"]]) return NO;
    self.issuerExact = [NSString stringWithFormat:@"(%@) and cdhash H\"%@\"",@ZO_ISSUER_ROLE,pins[@"issuerCDHash"]];
    return diskCode(issuer,@ZO_ISSUER_ROLE,self.issuerExact,self.issuerFile) && [self stable];
}
- (BOOL)verifyRunning:(pid_t)pid {
    if (pid<=0 || !self.issuerFile || !self.issuerExact || ![self stable]) return NO;
    NSDictionary *attributes = @{(__bridge NSString *)kSecGuestAttributePid:@(pid)};
    SecCodeRef child = NULL;
    if (SecCodeCopyGuestWithAttributes(NULL,(__bridge CFDictionaryRef)attributes,0,&child) || !child) return NO;
    BOOL valid = liveCode(child,@ZO_ISSUER_ROLE,self.issuerExact,self.issuerFile);
    CFRelease(child);
    return valid && [self stable];
}
@end

static NSDictionary *runAction(int action, ZOInstallerProgress progress, ZOInstallerUpdateCancel *cancel,
                               NSString *scope, ZOInstallerInstallCancel *installCancel) {
    ZOOuterCustody *hold = [ZOOuterCustody new];
    BOOL (^before)(NSURL *) = ^BOOL(NSURL *entry){
        if (progress) progress(@"Verifying the signed installer…", 0);
        return [hold verifyBeforeLaunch:entry];
    };
    BOOL (^running)(pid_t) = ^BOOL(pid_t pid){
        if (progress) progress(@"Verifying the installer helper…", 0);
        return [hold verifyRunning:pid];
    };
    ZOInstallerStage stages = nil;
    if (progress) stages = ^(uint8_t stage){
        NSArray<NSString *> *labels = @[@"Verifying the package…", @"Checking this computer…",
            @"Waiting for your approval…", @"Preparing your workspace…",
            @"Installing the apps and runtime…", @"Verifying installation…",
            @"Verifying the approved package…", @"Checking runtime requirements…"];
        if (stage > 0 && stage <= labels.count) progress(labels[stage - 1], stage);
        else if (action == 1) progress(ZOInstallerCopyItemLabel(stage), stage);
    };
    // 205 S3 B4b update action: begin
    if (action == 3) {
        ZOInstallerStage updateStages = ^(uint8_t stage){
            if (!progress) return;
            if (stage >= 1 && stage <= 8) stages(stage);
            else progress(ZOInstallerUpdateStageLabel(stage), 0);  // nil: only the Cancel state changed (byte 41)
        };
        return ZOInstallerExchangePublicUpdate(before,running,updateStages,cancel);
    }
    // 205 S3 B4b update action: end
    if (action == 1 && installCancel) return @{@"status": @(ZOInstallerExchangePublicInstallStatus(before,running,stages,installCancel))};
    if (action == 1) return @{@"finished": @(ZOInstallerExchangePublicInstall(before,running,stages))};
    if (action == 2) return @{@"finished": @(ZOInstallerExchangePublicFinish(before,running,stages))};
    if (action == 4) {
        // Gate 2026-12-07-205-installer-remove §7: one busy line besides the approval wait.
        ZOInstallerStage removeStages = ^(uint8_t stage){
            if (progress) progress(stage == 3 ? @"Waiting for your approval…" : @"Removing…", 0);
        };
        return @{@"finished": @(ZOInstallerExchangePublicRemove(scope,before,running,removeStages))};
    }
    return ZOInstallerExchangeVerifiedCheck(before,running,stages);
}
NSDictionary<NSString *, NSString *> *ZOOfficialFinderCheck(ZOInstallerProgress progress) { return runAction(0, progress, nil, nil, nil); }
BOOL ZOOfficialFinderInstall(ZOInstallerProgress progress) { return [runAction(1, progress, nil, nil, nil)[@"finished"] boolValue]; }
BOOL ZOOfficialFinderFinish(ZOInstallerProgress progress) { return [runAction(2, progress, nil, nil, nil)[@"finished"] boolValue]; }
NSDictionary<NSString *, NSString *> *ZOOfficialFinderUpdate(ZOInstallerProgress progress, ZOInstallerUpdateCancel *cancel) {
    return runAction(3, progress, cancel, nil, nil);
}
BOOL ZOOfficialFinderRemove(NSString *scope, ZOInstallerProgress progress) {
    return [runAction(4, progress, nil, scope, nil)[@"finished"] boolValue];
}
int ZOOfficialFinderInstallWithCancel(ZOInstallerProgress progress, ZOInstallerInstallCancel *cancel) {
    NSNumber *status = runAction(1, progress, nil, nil, cancel)[@"status"];
    return [status isKindOfClass:NSNumber.class] ? status.intValue : -1;
}
