// 205 S3 B4b: the native Update route runner (--finder-update, zeroos-finder-update/1) without a GUI.
// The same binary is the outer process ("transport <mode> <capture>") and, copied as the nested
// installer-entry, the fixture issuer ("--finder-update"). scripts/installer-public-update.test.py drives it.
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

static int updateWorker(void) {
    alarm(8); // A mutated transport cannot leave an unreaped fixture indefinitely.
    NSDictionary *options = fixtureOptions();
    NSString *mode = options[@"mode"];
    NSString *capture = options[@"capture"];
    if (!mode || !capture) return 7;
    // Read exactly the framed request; stdin stays open for the single Cancel byte.
    char request[32];
    size_t got = 0;
    while (got < sizeof request) {
        ssize_t count = read(STDIN_FILENO, request + got, sizeof request - got);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) break;
        got += (size_t)count;
    }
    NSMutableData *seen = [NSMutableData dataWithBytes:request length:got];
    [seen appendData:[[@"|" stringByAppendingString:NSProcessInfo.processInfo.arguments[1]]
                      dataUsingEncoding:NSASCIIStringEncoding]];
    if (got != sizeof request) {
        [seen writeToFile:capture atomically:YES];
        return 2;
    }
    [seen appendBytes:"|" length:1];
    int status = 0;
    if ([mode isEqual:@"update-done"]) {
        const uint8_t stages[] = {1, 2, 8, 3, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30};
        if (!emit(stages, sizeof stages)) return 4;
        collect(seen, 100);
    } else if ([mode isEqual:@"update-cancel"]) {
        const uint8_t stages[] = {1, 2, 8, 3, 16, 17};
        if (!emit(stages, sizeof stages)) return 4;
        collect(seen, 3000);
        const uint8_t aborted[] = {35, 40};
        const uint8_t forward[] = {18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30};
        BOOL cancelled = seen.length && ((const uint8_t *)seen.bytes)[seen.length - 1] == 1;
        if (!(cancelled ? emit(aborted, sizeof aborted) : emit(forward, sizeof forward))) return 4;
        status = cancelled ? 3 : 0;
    } else if ([mode isEqual:@"update-late-cancel"]) {
        const uint8_t stages[] = {16, 22, 23};
        if (!emit(stages, sizeof stages)) return 4;
        collect(seen, 500);
        const uint8_t forward[] = {24, 25, 26, 27, 28, 29, 30};
        if (!emit(forward, sizeof forward)) return 4;
    } else if ([mode isEqual:@"update-refused"]) {
        const uint8_t stages[] = {1, 2, 8};
        const char *line = "{\"protocol\":1,\"state\":\"still-closing\"}\n";
        if (!emit(stages, sizeof stages) || !emit((const uint8_t *)line, strlen(line))) return 4;
        status = 76;
    } else if ([mode isEqual:@"update-foreign"]) {
        const char *line = "{\"installer\":\"0.1.0 (build 69205)\",\"protocol\":1,\"state\":\"foreign-recovery\"}\n";
        if (!emit((const uint8_t *)line, strlen(line))) return 4;
        status = 5;
    } else if ([mode isEqual:@"update-restored"]) {
        const uint8_t stages[] = {16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 31, 32, 33, 34};
        if (!emit(stages, sizeof stages)) return 4;
        status = 3;
    } else if ([mode isEqual:@"update-garbage"]) {
        const uint8_t stages[] = {1, 9};
        if (!emit(stages, sizeof stages)) return 4;
    } else if ([mode isEqual:@"update-trailing"]) {
        const char *line = "{\"protocol\":1,\"state\":\"in-use\"}\n";
        if (!emit((const uint8_t *)line, strlen(line))) return 4;
    } else {
        return 6;
    }
    if (![seen writeToFile:capture atomically:YES]) return 3;
    return status;
}

static NSString *hexBytes(NSData *data) {
    NSMutableString *text = [NSMutableString string];
    for (NSUInteger index = 0; index < data.length; ++index) [text appendFormat:@"%02x", ((const uint8_t *)data.bytes)[index]];
    return text;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--finder-update")) return updateWorker();
        if (argc == 2 && !strcmp(argv[1], "update-request")) {
            [[NSFileHandle fileHandleWithStandardOutput] writeData:ZOInstallerPublicUpdateRequest()];
            return 0;
        }
        if (argc == 4 && !strcmp(argv[1], "update-result")) {
            // stdin: the final reply line; argv[2]: exit status; argv[3]: 1 when the issuer accepted a Cancel.
            NSData *bytes = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
            NSDictionary *row = ZOInstallerUpdateResultDisplay(bytes, atoi(argv[2]), atoi(argv[3]) == 1);
            printf("%s|%s|%s", [row[@"title"] UTF8String], [row[@"detail"] UTF8String],
                   row[@"result"] ? [row[@"result"] UTF8String] : "-");
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "update-labels")) {
            for (int code = 0; code < 256; code++) {
                NSString *label = ZOInstallerUpdateStageLabel((uint8_t)code);
                if (label) printf("%d=%s\n", code, label.UTF8String);
            }
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "update-cancel-window")) {
            for (int code = 0; code < 256; code++) {
                if (ZOInstallerUpdateCancelHonoured((uint8_t)code)) printf("%d,", code);
            }
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "update-cancel-unit")) {
            // One Cancel object per row of stage bytes; the row's last field is the outcome of requestCancel.
            NSArray *rows = @[@[], @[@1, @2, @8, @3], @[@16], @[@3, @16, @17], @[@16, @22], @[@16, @23],
                              @[@16, @24, @25], @[@16, @22, @41], @[@16, @35, @40], @[@16, @23, @31],
                              @[@16, @35]];
            for (NSArray *codes in rows) {
                int ends[2];
                if (pipe(ends) != 0) return 3;
                fcntl(ends[0], F_SETFL, O_NONBLOCK);
                ZOInstallerUpdateCancel *cancel = [ZOInstallerUpdateCancel new];
                BOOL unattached = [cancel requestCancel];
                [cancel attach:ends[1]];
                for (NSNumber *code in codes) [cancel observe:code.unsignedCharValue];
                BOOL open = cancel.open;
                BOOL first = [cancel requestCancel];
                BOOL second = [cancel requestCancel];
                uint8_t bytes[8];
                ssize_t count = read(ends[0], bytes, sizeof bytes);
                NSData *sent = [NSData dataWithBytes:bytes length:count > 0 ? (size_t)count : 0];
                printf("%s:unattached=%d open=%d first=%d second=%d finishing=%d sent=%s\n",
                       [[codes componentsJoinedByString:@","] UTF8String], unattached, open, first, second,
                       cancel.finishing, hexBytes(sent).length ? hexBytes(sent).UTF8String : "-");
                [cancel detach];
                BOOL detached = [cancel requestCancel];
                if (detached) return 4;
                close(ends[0]);
                close(ends[1]);
            }
            return 0;
        }
        if (argc == 4 && !strcmp(argv[1], "transport")) {
            NSString *mode = [NSString stringWithUTF8String:argv[2]];
            __block pid_t seen = -1;
            __block BOOL preflight = NO;
            NSURL *expected = [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:
                @"Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry"];
            BOOL (^before)(NSURL *) = ^BOOL(NSURL *entry) {
                preflight = [entry isEqual:expected];
                return preflight;
            };
            BOOL (^running)(pid_t) = ^BOOL(pid_t pid) {
                seen = pid;
                return preflight && pid > 0 && ![mode isEqual:@"update-unverified"];
            };
            ZOInstallerUpdateCancel *cancel = [ZOInstallerUpdateCancel new];
            ZOInstallerStage progress = ^(uint8_t code) {
                printf("%d,", code);
                if ((code == 17 && [mode isEqual:@"update-cancel"]) || (code == 23 && [mode isEqual:@"update-late-cancel"])) {
                    BOOL open = cancel.open;
                    BOOL sent = [cancel requestCancel];
                    printf("open=%d,cancel=%d,", open, sent);
                }
            };
            NSDictionary *row = ZOInstallerExchangePublicUpdate(before, running, progress, cancel);
            if (seen > 0 && (waitpid(seen, NULL, WNOHANG) != -1 || errno != ECHILD)) return 9;
            printf("|%s|%s|finishing=%d", [row[@"title"] UTF8String], row[@"result"] ? [row[@"result"] UTF8String] : "-",
                   cancel.finishing);
            return 0;
        }
    }
    return 2;
}
