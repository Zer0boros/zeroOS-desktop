// The expected team comes from the authenticated release signing descriptor.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <fcntl.h>
#include <sys/param.h>
#include <sys/stat.h>
#include <unistd.h>

static BOOL ownedPythonTeam(int fd, NSString *team) {
    if (fd < 0 || team.length != 10 ||
        [team rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:
           @"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"] invertedSet]].location != NSNotFound) return NO;
    NSString *condition = [NSString stringWithFormat:
        @"anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] "
        @"and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"%@\"", team];
    char path[MAXPATHLEN];
    struct stat held, after;
    if (fstat(fd, &held) || !S_ISREG(held.st_mode) || fcntl(fd, F_GETPATH, path)) return NO;
    NSURL *file = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
    NSURL *macOS = file.URLByDeletingLastPathComponent;
    NSURL *contents = macOS.URLByDeletingLastPathComponent;
    NSURL *bundle = contents.URLByDeletingLastPathComponent;
    BOOL bundled = [macOS.lastPathComponent isEqual:@"MacOS"] &&
        [contents.lastPathComponent isEqual:@"Contents"] && [bundle.pathExtension isEqual:@"app"];
    NSURL *alias = [NSURL fileURLWithPath:[NSString stringWithFormat:@"/dev/fd/%d", fd]];
    SecStaticCodeRef code = NULL, heldCode = NULL;
    SecRequirementRef requirement = NULL;
    CFDictionaryRef info = NULL, heldInfo = NULL;
    const SecCSFlags strict = kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSNoNetworkAccess;
    BOOL ok = SecRequirementCreateWithString((__bridge CFStringRef)condition,0,&requirement) == errSecSuccess &&
        SecStaticCodeCreateWithPath((__bridge CFURLRef)(bundled ? bundle : alias),0,&code) == errSecSuccess &&
        SecStaticCodeCheckValidity(code,strict,requirement) == errSecSuccess &&
        SecCodeCopySigningInformation(code,kSecCSSigningInformation,&info) == errSecSuccess && info;
    if (ok) {
        NSDictionary *facts = (__bridge NSDictionary *)info;
        ok = [facts[(__bridge NSString *)kSecCodeInfoTeamIdentifier] isEqual:team];
        if (ok && bundled) {
            NSURL *executable = facts[(__bridge NSString *)kSecCodeInfoMainExecutable];
            NSData *identity = facts[(__bridge NSString *)kSecCodeInfoUnique];
            struct stat observed;
            ok = [executable isKindOfClass:[NSURL class]] && executable.isFileURL &&
                !lstat(executable.fileSystemRepresentation,&observed) &&
                observed.st_dev==held.st_dev && observed.st_ino==held.st_ino &&
                SecStaticCodeCreateWithPath((__bridge CFURLRef)alias,0,&heldCode)==errSecSuccess &&
                SecCodeCopySigningInformation(heldCode,kSecCSSigningInformation,&heldInfo)==errSecSuccess && heldInfo &&
                [identity isKindOfClass:[NSData class]] && identity.length &&
                [identity isEqual:((__bridge NSDictionary *)heldInfo)[(__bridge NSString *)kSecCodeInfoUnique]];
        }
    }
    ok = ok && !fstat(fd,&after) && held.st_size==after.st_size &&
        held.st_ctimespec.tv_sec==after.st_ctimespec.tv_sec && held.st_ctimespec.tv_nsec==after.st_ctimespec.tv_nsec;
    if (heldInfo) CFRelease(heldInfo);
    if (heldCode) CFRelease(heldCode);
    if (info) CFRelease(info);
    if (code) CFRelease(code);
    if (requirement) CFRelease(requirement);
    return ok;
}
