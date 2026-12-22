#import <Foundation/Foundation.h>
#import "InstallerPublicCheck.h"
#include <unistd.h>
#import <objc/runtime.h>

// Tests substitute only Foundation’s live product-version observation.
static NSInteger testMajor, testMinor;
static NSOperatingSystemVersion testVersion(id self, SEL selector) {
    return (NSOperatingSystemVersion){testMajor, testMinor, 0};
}
#include <signal.h>
#include <errno.h>
#include <sys/wait.h>
#include <sys/stat.h>

static int worker(void) {
    alarm(8); // A mutated transport cannot leave an unreaped fixture indefinitely.
    NSDictionary *env = NSProcessInfo.processInfo.environment;
    NSString *folder = NSProcessInfo.processInfo.arguments[0];
    while (folder.length > 1 && ![folder.lastPathComponent isEqual:@"Install zeroOS.app"]) {
        folder = folder.stringByDeletingLastPathComponent;
    }
    NSString *fixture = [folder.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"fixture.plist"];
    NSData *bytes = [NSData dataWithContentsOfFile:fixture];
    if (!bytes) return 7;
    NSDictionary *options = [NSPropertyListSerialization propertyListWithData:bytes options:0 format:NULL error:nil];
    NSString *mode = options[@"mode"];
    NSString *capture = options[@"capture"];
    if (!mode || !capture) return 7;
    if ([mode isEqual:@"closed-input"]) {
        close(STDIN_FILENO);
        [NSData.data writeToFile:capture atomically:YES];
        usleep(200000);
        return 2;
    }
    NSData *request = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
    if ([mode hasPrefix:@"finish-"] || [mode hasPrefix:@"remove-"]) {
        // Record the verb this child was started with after its request.
        NSMutableData *seen = request.mutableCopy;
        [seen appendData:[NSProcessInfo.processInfo.arguments[1] dataUsingEncoding:NSUTF8StringEncoding]];
        request = seen;
    }
    if (![request writeToFile:capture atomically:YES]) return 3;
    if ([mode isEqual:@"stalled-output"] || [mode isEqual:@"silent-reap"]) sleep(20);
    if ([mode isEqual:@"writer-reap"]) {
        signal(SIGPIPE, SIG_IGN);
        for (;;) { (void)write(STDOUT_FILENO, "0123456789abcdef", 16); usleep(1000); }
    }
    if ([mode isEqual:@"environment"]) {
        fputs("fixture diagnostic", stderr);
        struct stat descriptor, device;
        if (![env[@"PATH"] isEqual:@"/usr/bin:/bin"] || env[@"ZEROOS_CHECK_ENTRY"]
            || fstat(STDERR_FILENO, &descriptor) || stat("/dev/null", &device)
            || !S_ISCHR(descriptor.st_mode) || descriptor.st_rdev != device.st_rdev) return 7;
    }
    const char *row = "{\"protocol\":1,\"state\":\"delivery-unverified\"}\n";
    if ([mode isEqual:@"bad-version"]) row = "{\"protocol\":2,\"state\":\"delivery-unverified\"}\n";
    if ([mode isEqual:@"oversize-open"]) {
        for (int i = 0; i < 257; i++) putchar('x');
        fflush(stdout);
        sleep(20);
        return 2;
    }
    if ([mode containsString:@"progress"]) {
        const uint8_t stages[] = {1, 2, 8};
        if (write(STDOUT_FILENO, stages, sizeof(stages)) != sizeof(stages)) return 4;
        if ([mode isEqual:@"install-copy-progress"]) {
            const uint8_t frames[] = {0x90, 5, 0x94, 0xe5, 0x94, 0x86, 0xff, 0x94,
                                      0xe6, 0x97, 0xe7, 0xca, 0xe8, 0xe4, 0xe9, 6, 0x95};
            if (write(STDOUT_FILENO, frames, sizeof(frames)) != sizeof(frames)) return 4;
        }
        if ([mode isEqual:@"check-copy-progress"]) {
            const uint8_t frames[] = {0xe5, 0x94, 0xff, 1};
            if (write(STDOUT_FILENO, frames, sizeof(frames)) != sizeof(frames)) return 4;
        }
        if ([mode hasSuffix:@"overflow"]) {
            for (int i = 0; i < 32; ++i) putchar(2);
        }
        if ([mode hasPrefix:@"install-"]) return [mode hasSuffix:@"fail"] ? 2 : 0;
    }
    if ([mode isEqual:@"oversize"]) {
        for (int i = 0; i < 65536; i++) putchar('x');
    } else {
        fputs(row, stdout);
    }
    fflush(stdout);
    close(STDOUT_FILENO);
    if ([mode isEqual:@"stalled-exit"]) sleep(20);
    return [mode isEqual:@"bad-status"] ? 2 : 0;
}

static const char *state(NSDictionary *row) {
    // 206 (Owner L291 e): every row is one title and no detail.
    if (row[@"detail"]) return "unexpected";
    if ([row[@"action"] isEqual:@"install"] && [row[@"title"] isEqual:@"Install zeroOS"]) return "install";
    if ([row[@"action"] isEqual:@"install"] && [row[@"title"] isEqual:@"Install zeroOS. Your data is kept."]) return "install";
    if ([row[@"action"] isEqual:@"finish"] && [row[@"title"] isEqual:@"Finish installing zeroOS"]) return "finish";
    // Gate 2026-12-07-205-installer-remove §7: the two scoped Remove rows.
    if ([row[@"action"] isEqual:@"remove"] && row.count == 3 && [row[@"scope"] length] == 64) {
        if ([row[@"title"] isEqual:@"Parts of an earlier zeroOS are still here. Remove them, then install."])
            return "remove-leftover-runtime";
        if ([row[@"title"] isEqual:@"An earlier installation did not finish. Remove it, then install."])
            return "remove-setup-interrupted";
    }
    // 205 S3 B4b: the three Check results that offer the Update button.
    if ([row[@"action"] isEqual:@"update"] && row.count == 2 && ([row[@"title"] isEqual:@"An update to zeroOS is available"] ||
            [row[@"title"] isEqual:@"An update was interrupted. Click Update to finish it."])) return "update";
    if (row.count != 1) return "unexpected";
    NSDictionary *names = @{
        @"zeroOS needs macOS 26.2 or later. Update macOS, then install zeroOS.": @"older-macos",
        @"The macOS version could not be checked. Click Check to try again.": @"unknown-macos",
        @"This installer could not be verified. Download the installer again.": @"delivery-unverified",
        @"zeroOS is installed": @"installed",
        @"An installation was interrupted. Follow the install guide on the zeroOS GitHub page.": @"unfinished",
        @"An update to zeroOS is available": @"apps-update",
        @"zeroOS is up to date": @"up-to-date",
        @"A newer zeroOS is already installed. You can close this installer.": @"installed-newer",
        @"This installer cannot update this zeroOS. See the zeroOS FAQ on GitHub.": @"start-unsupported",
        @"The zeroOS data folder or drive has changed. See the zeroOS FAQ on GitHub.": @"selection-changed",
        @"zeroOS is open. Quit zeroOS, then click Check.": @"in-use",
        @"zeroOS could not be checked. Quit zeroOS, then click Check.": @"check-again",
        @"An update was interrupted. Click Update to finish it.": @"update-interrupted",
        // SW-2: the honest recovery row (no installer can repair an unfinished installation or update yet).
        @"An earlier installation or update did not finish. See the zeroOS FAQ on GitHub.":
            @"recovery-required",
        @"The installer could not read the check. Click Check to try again.": @"unavailable",
    };
    NSString *name = names[row[@"title"]];
    return name ? name.UTF8String : "unexpected";
}

static void observeChildExit(int signalNumber) { (void)signalNumber; }

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 2 && (!strcmp(argv[1], "--finder-check") || !strcmp(argv[1], "--finder-update")
                         || !strcmp(argv[1], "--finder-install") || !strcmp(argv[1], "--finder-finish")
                         || !strcmp(argv[1], "--finder-remove"))) return worker();
        if (argc == 2 && !strcmp(argv[1], "request")) {
            [[NSFileHandle fileHandleWithStandardOutput] writeData:ZOInstallerPublicCheckRequest()];
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "update-stages")) {
            for (int code = 0; code < 256; code++) {
                NSString *name = ZOInstallerUpdateStageName((uint8_t)code);
                if (name) printf("%d=%s,", code, name.UTF8String);
            }
            return 0;
        }
        if (argc == 3 && (!strcmp(argv[1], "display") || !strcmp(argv[1], "copy") || !strcmp(argv[1], "scope"))) {
            NSData *bytes = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
            NSDictionary *row = ZOInstallerPublicCheckDisplay(bytes, atoi(argv[2]));
            fputs(!strcmp(argv[1], "copy") ? [row[@"title"] UTF8String] : !strcmp(argv[1], "scope")
                  ? (row[@"scope"] ? [row[@"scope"] UTF8String] : "none") : state(row), stdout);
            return 0;
        }
        if (argc == 3 && !strcmp(argv[1], "row")) {
            // S5-B: the whole row a Check reply shows: title|detail (or "-")|action (or "-"), and its key count.
            NSData *bytes = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
            NSDictionary *row = ZOInstallerPublicCheckDisplay(bytes, atoi(argv[2]));
            printf("%s|%s|%s|%lu", [row[@"title"] UTF8String], row[@"detail"] ? [row[@"detail"] UTF8String] : "-",
                   row[@"action"] ? [row[@"action"] UTF8String] : "-", (unsigned long)row.count);
            return 0;
        }
        if (argc == 4 && (!strcmp(argv[1], "outcome-title") || !strcmp(argv[1], "outcome"))) {
            // B4c: the final reply of --finder-update and its exit status (argv[2]); argv[3] is unused.
            NSData *bytes = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
            NSDictionary *row = ZOInstallerUpdateOutcomeDisplay(bytes, atoi(argv[2]));
            fputs(!row ? "unavailable" : !strcmp(argv[1], "outcome") ? [row[@"detail"] UTF8String]
                  : [row[@"title"] UTF8String], stdout);
            return 0;
        }
        if (argc == 4 && !strcmp(argv[1], "transport")) {
            NSString *mode = [NSString stringWithUTF8String:argv[2]];
            NSString *capture = [NSString stringWithUTF8String:argv[3]];
            testMajor = [mode isEqual:@"macos-unavailable"] ? 0 : [mode hasPrefix:@"macos-25"] ? 25 :
                [mode isEqual:@"macos-27"] ? 27 : 26;
            testMinor = [mode isEqual:@"macos-26.1"] ? 1 : 2;
            method_setImplementation(class_getInstanceMethod(NSProcessInfo.processInfo.class,
                @selector(operatingSystemVersion)), (IMP)testVersion);
            NSTask *settings = ZOInstallerPublicCheckConfiguration();
            if ([mode isEqual:@"wrong-path"] || [mode isEqual:@"path-override"]) settings.executableURL = NSBundle.mainBundle.executableURL;
            if ([mode isEqual:@"wrong-verb"]) settings.arguments = @[@"--finder-update"];
            if ([mode isEqual:@"inherited"]) settings.environment = nil;
            if ([mode isEqual:@"inherited-stderr"]) settings.standardError = NSFileHandle.fileHandleWithStandardError;
            BOOL automaticReaping = [mode isEqual:@"auto-reap"] || [mode isEqual:@"ignore-child"] || [mode isEqual:@"custom-handler"];
            if (automaticReaping) {
                struct sigaction action = {0};
                action.sa_handler = [mode isEqual:@"ignore-child"] ? SIG_IGN :
                    ([mode isEqual:@"custom-handler"] ? observeChildExit : SIG_DFL);
                action.sa_flags = [mode isEqual:@"auto-reap"] ? SA_NOCLDWAIT : 0;
                sigemptyset(&action.sa_mask);
                if (sigaction(SIGCHLD, &action, NULL) != 0) return 8;
            }
            __block pid_t seen = -1;
            __block BOOL preflight = NO;
            BOOL (^before)(NSURL *) = ^BOOL(NSURL *entry) {
                preflight = [entry isEqual:settings.executableURL] && ![mode isEqual:@"failed-preflight"] && ![mode isEqual:@"macos-25-unverified"];
                return preflight;
            };
            BOOL (^running)(pid_t) = ^BOOL(pid_t pid) {
                seen = pid;
                if ([mode isEqual:@"failed-verifier"]) {
                    [NSException raise:NSInternalInconsistencyException format:@"fixture refused the peer"];
                }
                if ([mode isEqual:@"closed-input"]) {
                    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:1];
                    while (![NSFileManager.defaultManager fileExistsAtPath:capture] && [end timeIntervalSinceNow] > 0) usleep(1000);
                }
                return preflight && pid > 0 && ![mode isEqual:@"unverified"] && ![mode isEqual:@"install-unverified"]
                    && ![mode isEqual:@"finish-unverified"] && ![mode isEqual:@"remove-unverified"];
            };
            ZOInstallerStage progress = nil;
            if ([mode containsString:@"progress"]) {
                progress = ^(uint8_t stage){ if (stage != 2 || ![mode hasSuffix:@"overflow"]) printf("%d,", stage); };
            }
            if ([mode hasPrefix:@"finish-"]) {
                BOOL sent = ZOInstallerExchangePublicFinish(before, running, progress);
                fputs(sent ? "delivered" : "unavailable", stdout);
                return 0;
            }
            if ([mode hasPrefix:@"remove-"]) {
                // Gate 2026-12-07-205-installer-remove §4.5: only an exact lowercase 64-hex scope is ever sent.
                NSString *scope = [mode isEqual:@"remove-uppercase"] ? [@"" stringByPaddingToLength:64 withString:@"A" startingAtIndex:0]
                    : [mode isEqual:@"remove-short"] ? [@"" stringByPaddingToLength:63 withString:@"a" startingAtIndex:0]
                    : [mode isEqual:@"remove-none"] ? nil
                    : [@"" stringByPaddingToLength:64 withString:@"0123456789abcdef" startingAtIndex:0];
                BOOL sent = ZOInstallerExchangePublicRemove(scope, before, running, progress);
                fputs(sent ? "delivered" : "unavailable", stdout);
                return 0;
            }
            if ([mode hasPrefix:@"install-"]) {
                BOOL sent = ZOInstallerExchangePublicInstall(before, running, progress);
                fputs(sent ? "delivered" : "unavailable", stdout);
                return 0;
            }
            NSDictionary *row = progress ? ZOInstallerExchangeVerifiedCheck(before, running, progress)
                : ZOInstallerExchangePublicCheck(settings, before, [mode isEqual:@"no-verifier"] ? nil : running);
            if (automaticReaping && (!preflight || seen > 0)) return 8;
            if (!automaticReaping && [mode hasSuffix:@"-reap"] && seen <= 0) return 9;
            if (seen > 0 && (waitpid(seen, NULL, WNOHANG) != -1 || errno != ECHILD)) return 9;
            fputs(state(row), stdout);
            return 0;
        }
    }
    return 2;
}
