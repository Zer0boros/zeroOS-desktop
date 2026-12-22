// F6 (gate 2026-12-07-205-install-cancel §4.4, §8 n3-n5): the native Install runner with its one Cancel byte,
// without a GUI. The same binary is the outer process ("transport <mode> <capture>") and, copied as the nested
// installer-entry, the fixture issuer ("--finder-install"). scripts/installer-public-install-cancel.test.py drives it.
#import <Foundation/Foundation.h>
#import "InstallerPublicCheck.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <unistd.h>
#include <sys/wait.h>

static NSDictionary *fixtureOptions(void) {
    NSString *folder = NSProcessInfo.processInfo.arguments[0];
    while (folder.length > 1 && ![folder.lastPathComponent isEqual:@"Install zeroOS.app"]) {
        folder = folder.stringByDeletingLastPathComponent;
    }
    NSString *fixture = [folder.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"fixture.plist"];
    NSData *bytes = [NSData dataWithContentsOfFile:fixture];
    return bytes ? [NSPropertyListSerialization propertyListWithData:bytes options:0 format:NULL error:nil] : nil;
}

static BOOL emit(const uint8_t *bytes, size_t count) {
    return write(STDOUT_FILENO, bytes, count) == (ssize_t)count;
}

// Whatever arrives on stdin within the wait (the Cancel byte), appended to seen.
static void collect(NSMutableData *seen, int milliseconds) {
    struct pollfd ready = {STDIN_FILENO, POLLIN, 0};
    if (poll(&ready, 1, milliseconds) <= 0) return;
    uint8_t bytes[16];
    ssize_t count = read(STDIN_FILENO, bytes, sizeof bytes);
    if (count > 0) [seen appendBytes:bytes length:(NSUInteger)count];
}

static BOOL cancelled(NSData *seen) {
    return seen.length && ((const uint8_t *)seen.bytes)[seen.length - 1] == 1;
}

static int installWorker(void) {
    alarm(8); // A mutated transport cannot leave an unreaped fixture indefinitely.
    NSDictionary *options = fixtureOptions();
    NSString *mode = options[@"mode"];
    NSString *capture = options[@"capture"];
    if (!mode || !capture) return 7;
    // Read exactly the framed request; stdin stays open for the single Cancel byte.
    char request[39];
    BOOL freshOnly = [mode isEqual:@"fresh-install-cancel"];
    size_t frameLength = freshOnly ? sizeof request : 33;
    size_t got = 0;
    while (got < frameLength) {
        ssize_t count = read(STDIN_FILENO, request + got, frameLength - got);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) break;
        got += (size_t)count;
    }
    NSMutableData *seen = [NSMutableData dataWithBytes:request length:got];
    [seen appendData:[[@"|" stringByAppendingString:NSProcessInfo.processInfo.arguments[1]]
                      dataUsingEncoding:NSASCIIStringEncoding]];
    if (got != frameLength) {
        [seen writeToFile:capture atomically:YES];
        return 2;
    }
    [seen appendBytes:"|" length:1];
    int status = 0;
    if (freshOnly || [mode isEqual:@"install-cancel"]) {
        const uint8_t stages[] = {1, 2, 8, 3, 7, 4};
        if (!emit(stages, sizeof stages)) return 4;
        collect(seen, 3000);
        const uint8_t accepted[] = {40};
        const uint8_t forward[] = {5, 6};
        if (!(cancelled(seen) ? emit(accepted, 1) : emit(forward, sizeof forward))) return 4;
        status = cancelled(seen) ? 3 : 0;
    } else if ([mode isEqual:@"install-stop"]) {
        const uint8_t stages[] = {1, 2, 8, 3, 7, 4, 5};
        if (!emit(stages, sizeof stages)) return 4;
        collect(seen, 3000);
        const uint8_t sealed[] = {6};
        if (!cancelled(seen) && !emit(sealed, 1)) return 4;
        status = cancelled(seen) ? 6 : 0;
    } else if ([mode isEqual:@"install-late"]) {
        const uint8_t stages[] = {1, 2, 8, 3, 7, 4, 5, 6};
        if (!emit(stages, sizeof stages)) return 4;
        collect(seen, 500);
    } else if ([mode isEqual:@"install-flood"]) {
        // 40 stage bytes, byte 40 and unknown bytes: at most 32 counted, only 1-8 shown.
        uint8_t stages[48];
        for (int index = 0; index < 40; ++index) stages[index] = (uint8_t)(1 + index % 8);
        const uint8_t tail[] = {9, 41, 200, 0, 16, 40, 255, 6};
        memcpy(stages + 40, tail, sizeof tail);
        if (!emit(tail, 6) || !emit(stages, sizeof stages)) return 4;
        status = 76;
    } else {
        return 6;
    }
    if (![seen writeToFile:capture atomically:YES]) return 3;
    return status;
}

static NSString *hexBytes(NSData *data) {
    NSMutableString *text = [NSMutableString string];
    for (NSUInteger index = 0; index < data.length; ++index) [text appendFormat:@"%02x", ((const uint8_t *)data.bytes)[index]];
    return text.length ? text : @"-";
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--finder-install")) return installWorker();
        if (argc == 5 && !strcmp(argv[1], "install-result")) {
            NSDictionary *row = ZOInstallerInstallResultDisplay(atoi(argv[2]), atoi(argv[3]) == 1, atoi(argv[4]) == 1);
            printf("%s|%s|%s|%s|%s", row[@"title"] ? [row[@"title"] UTF8String] : "-",
                   row[@"detail"] ? [row[@"detail"] UTF8String] : "-",
                   row[@"expect"] ? [row[@"expect"] UTF8String] : "-", row[@"result"] ? [row[@"result"] UTF8String] : "-",
                   row[@"retry"] ? [row[@"retry"] UTF8String] : "-");
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "install-cancel-unit")) {
            // One Cancel object per row of stage bytes, after its frame; the row ends with two requests.
            NSArray *rows = @[@[], @[@1, @2, @8, @3], @[@3, @7, @4], @[@4, @5], @[@5, @6], @[@4, @40], @[@6]];
            for (NSArray *codes in rows) {
                int ends[2];
                if (pipe(ends) != 0) return 3;
                fcntl(ends[0], F_SETFL, O_NONBLOCK);
                ZOInstallerInstallCancel *cancel = [ZOInstallerInstallCancel new];
                NSData *frame = [@"F" dataUsingEncoding:NSASCIIStringEncoding];
                if (![cancel send:frame on:ends[1]] || [cancel send:frame on:ends[1]]) return 5;
                for (NSNumber *code in codes) [cancel observe:code.unsignedCharValue];
                BOOL open = cancel.open, pastUndo = cancel.pastUndo;
                BOOL first = [cancel requestCancel];
                BOOL second = [cancel requestCancel];
                uint8_t bytes[8];
                ssize_t count = read(ends[0], bytes, sizeof bytes);
                NSData *sent = [NSData dataWithBytes:bytes length:count > 0 ? (size_t)count : 0];
                printf("%s:open=%d pastUndo=%d finishing=%d first=%d second=%d sent=%s\n",
                       [[codes componentsJoinedByString:@","] UTF8String], open, pastUndo, cancel.finishing, first,
                       second, hexBytes(sent).UTF8String);
                [cancel detach];
                if ([cancel requestCancel]) return 4;
                close(ends[0]);
                close(ends[1]);
            }
            // Before the frame: the Cancel withholds it, and the frame is then never written.
            int ends[2];
            if (pipe(ends) != 0) return 3;
            fcntl(ends[0], F_SETFL, O_NONBLOCK);
            ZOInstallerInstallCancel *cancel = [ZOInstallerInstallCancel new];
            BOOL withheld = [cancel requestCancel];
            BOOL sentFrame = [cancel send:[@"F" dataUsingEncoding:NSASCIIStringEncoding] on:ends[1]];
            uint8_t bytes[8];
            ssize_t count = read(ends[0], bytes, sizeof bytes);
            printf("before-frame:withheld=%d frame=%d requested=%d open=%d sent=%s\n", withheld, sentFrame,
                   cancel.requested, cancel.open,
                   hexBytes([NSData dataWithBytes:bytes length:count > 0 ? (size_t)count : 0]).UTF8String);
            close(ends[0]);
            close(ends[1]);
            return 0;
        }
        if (argc == 4 && !strcmp(argv[1], "transport")) {
            NSString *mode = [NSString stringWithUTF8String:argv[2]];
            __block pid_t seen = -1;
            __block BOOL preflight = NO;
            NSURL *expected = [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:
                @"Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry"];
            ZOInstallerInstallCancel *cancel = [ZOInstallerInstallCancel new];
            cancel.freshOnly = [mode hasPrefix:@"fresh-"];
            BOOL (^before)(NSURL *) = ^BOOL(NSURL *entry) {
                preflight = [entry isEqual:expected];
                return preflight;
            };
            BOOL (^running)(pid_t) = ^BOOL(pid_t pid) {
                seen = pid;
                // The window's Cancel arrives after the worker started and before the frame was written.
                BOOL failVerification = [mode isEqual:@"fresh-verification-failure"];
                if ([mode isEqual:@"install-withheld"] || failVerification)
                    printf("withheld=%d,", [cancel requestCancel]);
                return !failVerification && preflight && pid > 0;
            };
            BOOL cancelOnStageFour = [mode isEqual:@"install-cancel"] || [mode isEqual:@"fresh-install-cancel"];
            uint8_t trigger = cancelOnStageFour ? 4 : [mode isEqual:@"install-stop"] ? 5
                            : [mode isEqual:@"install-late"] ? 6 : 0;
            ZOInstallerStage progress = ^(uint8_t code) {
                printf("%d,", code);
                if (code == trigger) {
                    BOOL open = cancel.open;
                    BOOL sent = [cancel requestCancel];
                    printf("open=%d,cancel=%d,", open, sent);
                }
            };
            int status = ZOInstallerExchangePublicInstallStatus(before, running, progress, cancel);
            if (seen > 0 && (waitpid(seen, NULL, WNOHANG) != -1 || errno != ECHILD)) return 9;
            printf("|status=%d|requested=%d|accepted=%d|finishing=%d", status, cancel.requested, cancel.accepted,
                   cancel.finishing);
            return 0;
        }
    }
    return 2;
}
