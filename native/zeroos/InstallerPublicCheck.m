#import "InstallerPublicCheck.h"
#import "InstallerEntryActions.h"
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <poll.h>
#include <unistd.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>

NSData *ZOInstallerPublicCheckRequest(void) {
    return [@"zeroos-finder/1\n" dataUsingEncoding:NSASCIIStringEncoding];
}

// 206 (Owner L291 e, L299): every screen of the Install path shows one short title and no detail below it.
// 206 (Owner L310): an error the installer cannot fix points to the FAQ on the zeroOS GitHub page (docs/FAQ.md).
// One place: add the FAQ address here once it is public.
#define ZO_SEE_FAQ " See the zeroOS FAQ on GitHub."

NSDictionary<NSString *, NSString *> *ZOInstallerUnsupportedHostDisplay(NSOperatingSystemVersion version) {
    if (installerPublicHostSupported(version.majorVersion, version.minorVersion)) return nil;
    if (version.majorVersion <= 0)
        return @{@"title": @"The macOS version could not be checked. Click Check to try again."};
    return @{@"title": @"zeroOS needs macOS " ZEROOS_MACOS_FLOOR_TEXT " or later. Update macOS, then install zeroOS."};
}

NSDictionary<NSString *, NSString *> *ZOInstallerInstalledDisplay(void) {
    return @{@"title": @"zeroOS is installed"};
}

static BOOL removeScope(NSString *scope) {
    if (![scope isKindOfClass:NSString.class] || scope.length != 64) return NO;
    for (NSUInteger index = 0; index < 64; index++) {
        unichar c = [scope characterAtIndex:index];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return NO;
    }
    return YES;
}

static NSDictionary<NSString *, NSString *> *ZOInstallerPublicRemoveDisplay(NSData *reply, int workerStatus) {
    NSDictionary *rows = @{
        @"leftover-runtime": @"Parts of an earlier zeroOS are still here. Remove them, then install.",
        @"setup-interrupted": @"An earlier installation did not finish. Remove it, then install.",
    };
    NSString *prefix = @"{\"protocol\":1,\"scope\":\"";
    if (workerStatus != 0 || ![reply isKindOfClass:NSData.class] || reply.length < prefix.length + 64) return nil;
    NSString *scope = [[NSString alloc] initWithData:[reply subdataWithRange:NSMakeRange(prefix.length, 64)]
                                            encoding:NSASCIIStringEncoding];
    if (!removeScope(scope)) return nil;
    for (NSString *state in rows) {
        NSString *wire = [NSString stringWithFormat:@"%@%@\",\"state\":\"%@\"}\n", prefix, scope, state];
        if ([reply isEqualToData:[wire dataUsingEncoding:NSASCIIStringEncoding]])
            return @{@"title": rows[state], @"action": @"remove", @"scope": scope};
    }
    return nil;
}

NSDictionary<NSString *, NSString *> *ZOInstallerPublicCheckDisplay(NSData *reply, int workerStatus) {
    // Only the two canonical install offers enable the ordinary Install button.
    NSData *offer = [@"{\"protocol\":1,\"state\":\"check-install-keep-data\"}\n" dataUsingEncoding:NSASCIIStringEncoding];
    if (workerStatus == 0 && [offer isEqualToData:reply]) {
        // 206 review finding 1 (lead, Owner L299): this install reads no Cancel, so the window greys Cancel and Quit.
        return @{@"title": @"Install zeroOS. Your data is kept.", @"action": @"install", @"cancel": @"none"};
    }
    NSData *fresh = [@"{\"protocol\":1,\"state\":\"check-install\"}\n" dataUsingEncoding:NSASCIIStringEncoding];
    if (workerStatus == 0 && [fresh isEqualToData:reply]) {
        return @{@"title": @"Install zeroOS", @"action": @"install"};
    }
    // Only a fence the existing Finish owner has matched read-only to this installer offers Finish.
    NSData *finish = [@"{\"protocol\":1,\"state\":\"install-record-missing\"}\n" dataUsingEncoding:NSASCIIStringEncoding];
    if (workerStatus == 0 && [finish isEqualToData:reply]) {
        return @{@"title": @"Finish installing zeroOS", @"action": @"finish"};
    }
    // Gate 2026-12-07-205-installer-remove §4.5, §7: only the exact scoped reply of the two Remove states offers
    // Remove, and the window sends back exactly that scope. A bare state without a scope offers nothing.
    NSDictionary *remove = ZOInstallerPublicRemoveDisplay(reply, workerStatus);
    if (remove) return remove;
    // S5-B F3 (204 VM row 6): the exact reply naming the one missing app. No action: placing one app into an
    // installation is a custody change that needs its own gate.
    if (workerStatus == 0) {
        for (NSString *app in @[@"ZER0", @"zeroOS"]) {
            NSString *wire = [NSString stringWithFormat:@"{\"app\":\"%@\",\"protocol\":1,\"state\":\"partial-install\"}\n", app];
            if ([reply isEqualToData:[wire dataUsingEncoding:NSASCIIStringEncoding]])
                return @{@"title": [app stringByAppendingString:@" is missing." ZO_SEE_FAQ]};
        }
        // S5-C F2 (204 VM row 5): the exact reply naming the changed app. Never "open", no action.
        NSDictionary *changed = @{
            @"ZER0": @"ZER0 on this computer was changed." ZO_SEE_FAQ,
            @"zeroOS": @"zeroOS on this computer was changed." ZO_SEE_FAQ,
            @"both": @"zeroOS and ZER0 on this computer were changed." ZO_SEE_FAQ};
        for (NSString *app in changed) {
            NSString *wire = [NSString stringWithFormat:@"{\"app\":\"%@\",\"protocol\":1,\"state\":\"installation-changed\"}\n", app];
            if ([reply isEqualToData:[wire dataUsingEncoding:NSASCIIStringEncoding]])
                return @{@"title": changed[app]};
        }
    }
    if (workerStatus == 0) {
        NSData *installed = [@"{\"protocol\":1,\"state\":\"check-update\"}\n" dataUsingEncoding:NSASCIIStringEncoding];
        if ([reply isEqualToData:installed]) return ZOInstallerInstalledDisplay();
        NSDictionary *rows = @{
            @"delivery-unverified": @"This installer could not be verified. Download the installer again.",
            // 206 integration (lead decision, L306 honesty): Check cannot prove a ZeroOS folder is zeroOS's, so the
            // title names only what is there and the step. Sent only when a ZeroOS entry is in the home folder.
            @"earlier-installation": @"A folder named ZeroOS is already in your home folder. Move or rename it, then click Check.",
            // 206 integration: the same hold with no ZeroOS entry in the home folder, only the installer's own files.
            @"earlier-files": @"Files from an earlier zeroOS are still here." ZO_SEE_FAQ,
            @"installer-does-not-match": @"This installer does not match the zeroOS on this computer. Download the latest installer.",
            @"start-unverified": @"The installer could not check the zeroOS on this computer. Click Check to try again.",
            @"finder-busy": @"Another installer is running. Click Check when it is done.",
            // SW-2 (INSTALLER-MISSING-APPS-RECOVERY-01): no installer can repair these yet; say what to do.
            @"recovery-required": @"An earlier installation or update did not finish." ZO_SEE_FAQ,
            // 206 fix 9: an installation interrupted while the apps were being copied (gate 2026-12-07-205-install-
            // cancel §5, §10). The install guide (docs/FAQ.md "An installation was interrupted") lists the manual
            // steps; the automatic way out is the next build's.
            @"fenced": @"An installation was interrupted. Follow the install guide on the zeroOS GitHub page.",
            // 205 S3: read-only Update admission results. B4b: the two update offers and update-interrupted
            // offer the Update button (below); the Check result itself grants nothing to the issuer.
            @"check-apps-update": @"An update to zeroOS is available",
            @"up-to-date": @"zeroOS is up to date",
            @"installed-newer": @"A newer zeroOS is already installed. You can close this installer.",
            @"start-unsupported": @"This installer cannot update this zeroOS." ZO_SEE_FAQ,
            // 206 integration (delta review A5): reconnecting a drive is not shown to recover (206 refuses a data folder
            // off the startup disk; a copied folder has a new identity), so this row points to the FAQ.
            @"selection-changed": @"The zeroOS data folder or drive has changed." ZO_SEE_FAQ,
            @"installation-in-use": @"zeroOS is open. Quit zeroOS, then click Check.",
            // 205 S3 B4a (C2): the lock-free double read while zeroOS holds its locks. No action.
            @"check-apps-update-running": @"An update to zeroOS is available",
            // 206: one honest title. Two reads disagreed, or zeroOS was open while a read was refused.
            @"check-again": @"zeroOS could not be checked. Quit zeroOS, then click Check.",
            // B4c (b), gate 2026-12-07 §5: Check saw pending.json. B4b: Update.
            @"update-interrupted": @"An update was interrupted. Click Update to finish it.",
            // S5-B: every other state the issuer can send has its own plain row, never the fallback. None offers
            // an action. 206 (lead Q3, Owner L306): every error row says what to do. A bare Remove state (no scope) keeps its title without Remove.
            @"platform-unsupported": @"zeroOS cannot run on this computer. Use a computer with Apple silicon and macOS "
                ZEROOS_MACOS_FLOOR_TEXT " or later.",
            @"inspection-unavailable": @"The installer could not check this computer. Click Check to try again.",
            @"setup-interrupted": @"An earlier installation did not finish." ZO_SEE_FAQ,
            @"leftover-runtime": @"Parts of an earlier zeroOS are still here." ZO_SEE_FAQ,
            @"install-fence-remains": @"An earlier installation did not finish." ZO_SEE_FAQ,
            @"destination-unsupported": @"zeroOS can only be installed in the Applications folder." ZO_SEE_FAQ,
            @"destination-not-writable": @"This computer account cannot add apps to the Applications folder. "
                "Sign in with an administrator account, then click Check.",
            @"partial-install": @"zeroOS or ZER0 is missing." ZO_SEE_FAQ,
            // F1 (204 VM row 4a).
            @"another-login": @"zeroOS on this computer belongs to another computer account. Sign in to that computer account and click Check.",
            @"enrollment-missing": @"This installer cannot recognize the zeroOS on this computer." ZO_SEE_FAQ,
            @"ports-in-use": @"Another app is using a network port zeroOS needs. Quit that app, then click Check.",
            // S5-C F2 without the app's name, and F4 (204 VM row 9). Never "open", no action.
            @"installation-changed": @"zeroOS on this computer was changed." ZO_SEE_FAQ,
            @"record-damaged": @"The zeroOS installation record is damaged." ZO_SEE_FAQ
        };
        NSSet *update = [NSSet setWithObjects:@"check-apps-update", @"check-apps-update-running", @"update-interrupted", nil];
        // The 205 switch (InstallerPublicCheck.h): with Update off the issuer never sends the three Update results;
        // if one arrived it shows the row the issuer sends instead (installer_public_chooser.check_without_update).
        NSDictionary *withoutUpdate = ZO_APPS_UPDATE_ENABLED ? @{} : @{@"check-apps-update": @"start-unsupported",
            @"check-apps-update-running": @"start-unsupported", @"update-interrupted": @"recovery-required"};
        for (NSString *state in rows) {
            NSString *wire = [NSString stringWithFormat:@"{\"protocol\":1,\"state\":\"%@\"}\n",state];
            if ([reply isEqualToData:[wire dataUsingEncoding:NSASCIIStringEncoding]]) {
                NSString *shown = withoutUpdate[state] ?: state;
                if (ZO_APPS_UPDATE_ENABLED && [update containsObject:state])
                    return @{@"title":rows[state], @"action":@"update"};
                return @{@"title":rows[shown]};
            }
        }
    }
    return @{@"title": @"The installer could not read the check. Click Check to try again."};
}

NSDictionary<NSString *, NSString *> *ZOInstallerUpdateOutcomeDisplay(NSData *reply, int workerStatus) {
    // The texts equal scripts/installer_apps_update.TEXTS and foreign_recovery_message (a test checks both).
    if (![reply isKindOfClass:NSData.class]) return nil;
    if (workerStatus == 76) {
        NSDictionary *rows = @{
            @"in-use": @[@"zeroOS is in use", @"zeroOS is in use. Quit zeroOS, then click Update again. Nothing was changed."],
            @"still-closing": @[@"zeroOS is still closing",
                @"zeroOS is still closing or did not close. When it has closed, click Update again. Nothing was changed."],
            @"not-clean": @[@"zeroOS did not shut down cleanly",
                @"zeroOS did not shut down cleanly. Open zeroOS to finish its recovery, then click Update again. Nothing was changed."],
            @"quit-zeroos": @[@"zeroOS is still open", @"Quit zeroOS, then click Update again. Nothing was changed."],
            @"quit-zer0": @[@"ZER0 is still open", @"Quit ZER0, then click Update again. Nothing was changed."],
            // Gate 2026-12-07 §5, the lead's fallback while the browser Shutdown needs the native session (a5).
            @"restart": @[@"zeroOS could not be closed",
                @"Restart this computer. Then open zeroOS, click Start, wait until it is ready, quit it, and click Update again. Nothing was changed."]
        };
        for (NSString *state in rows) {
            NSString *wire = [NSString stringWithFormat:@"{\"protocol\":1,\"state\":\"%@\"}\n", state];
            if ([reply isEqualToData:[wire dataUsingEncoding:NSASCIIStringEncoding]])
                return @{@"title": rows[state][0], @"detail": rows[state][1]};
        }
        return nil;
    }
    if (workerStatus != 5 || reply.length > 160) return nil;
    // Gate 2026-12-07 §5 (iii), F10: only the installer that started the attempt finishes it. Its name is
    // "<version> (build <N>)" from the signed scope and the pinned kept manifest; display only.
    NSDictionary *row = [NSJSONSerialization JSONObjectWithData:reply options:0 error:nil];
    NSString *name = [row isKindOfClass:NSDictionary.class] ? row[@"installer"] : nil;
    if (![name isKindOfClass:NSString.class] ||
        [name rangeOfString:@"^[0-9]{1,4}(\\.[0-9]{1,4}){0,3}( \\(build [1-9][0-9]{0,11}\\))?$"
                    options:NSRegularExpressionSearch].location == NSNotFound) return nil;
    NSString *wire = [NSString stringWithFormat:@"{\"installer\":\"%@\",\"protocol\":1,\"state\":\"foreign-recovery\"}\n", name];
    if (![reply isEqualToData:[wire dataUsingEncoding:NSASCIIStringEncoding]]) return nil;
    return @{@"title": @"Another installer started this update",
             @"detail": [NSString stringWithFormat:@"Open the zeroOS %@ installer to finish the interrupted update. "
                         "If you no longer have it, download zeroOS %@ again from the place you got it.", name, name]};
}

static BOOL isStage(uint8_t value) {
    return value >= 1 && value <= 8;
}

NSInteger ZOInstallerCopyProgressPercent(uint8_t code) {
    return code > 0x80 && code <= 0xe4 ? code - 0x80 : 0;
}

NSString *ZOInstallerCopyItemLabel(uint8_t code) {
    switch (code) {
        case 0xe5: return @"Copying the AI runtime…";
        case 0xe6: return @"Copying zeroOS support files…";
        case 0xe7: return @"Copying zeroOS…";
        case 0xe8: return @"Copying ZER0…";
        case 0xe9: return @"Checking the copied files…";
        default: return nil;
    }
}

NSString *ZOInstallerUpdateStageName(uint8_t code) {
    // Byte 16 + index in this order: the apps-only forward grammar, its reverse and aborted.
    static NSArray<NSString *> *stages;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        stages = @[@"approved", @"space-checked", @"stopping", @"old-stopped", @"quiet-verified",
            @"runtime-placing", @"runtime-placed", @"apps-swapping", @"apps-swapped", @"maintenance-armed",
            @"maintenance-entered", @"checks-passed", @"doors-opening", @"doors-open", @"committed",
            @"rollback-started", @"apps-restored", @"old-verified", @"rolled-back", @"aborted"];
    });
    if (code >= 16 && code < 16 + stages.count) return stages[code - 16];
    if (code == 40) return @"cancel-accepted";
    if (code == 41) return @"finishing-safely";
    return nil;
}

static NSData *boundedReply(NSFileHandle *reader, NSTimeInterval deadline, ZOInstallerStage progress) {
    // The current version-1 row is short. More than 256 cannot be a Check
    // response. Read only one byte beyond the limit, including fragmented data.
    const NSUInteger limit = 256;
    int fd = reader.fileDescriptor;
    int flags = fcntl(fd, F_GETFL);
    if (flags == -1 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) == -1) return nil;
    NSMutableData *reply = [NSMutableData data];
    NSUInteger stages = 0, reservedBytes = 0;
    for (;;) {
        NSTimeInterval left = deadline - NSProcessInfo.processInfo.systemUptime;
        if (left <= 0) return nil;
        struct pollfd ready = {fd, POLLIN, 0};
        int rc = poll(&ready, 1, (int)ceil(left * 1000));
        if (rc < 0 && errno == EINTR) continue;
        if (rc <= 0 || !(ready.revents & (POLLIN | POLLHUP))) return nil;
        uint8_t bytes[257];
        ssize_t count = read(fd, bytes, limit + 1 - reply.length);
        if (count < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (count < 0) return nil;
        if (count == 0) return reply;
        NSUInteger start = 0;
        while (progress && !reply.length && start < (NSUInteger)count) {
            uint8_t byte = bytes[start];
            if (isStage(byte)) {
                if (++stages > 32) return nil;
                progress(byte);
            } else if (byte >= 0x80) {
                // Copy events have no meaning in Check and cannot become part of its ASCII row.
                if (++reservedBytes > 105) return nil;
            } else {
                break;
            }
            ++start;
        }
        if ((NSUInteger)count - start > limit - reply.length) return nil;
        [reply appendBytes:bytes + start length:(NSUInteger)count - start];
    }
}

static NSURL *publicCheckEntry(void) {
    return [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:
        @"Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry"];
}

NSTask *ZOInstallerPublicCheckConfiguration(void) {
    NSTask *settings = [NSTask new];
    settings.executableURL = publicCheckEntry();
    settings.arguments = @[@"--finder-check"];
    settings.environment = @{@"PATH": @"/usr/bin:/bin"};
    settings.standardError = NSFileHandle.fileHandleWithNullDevice;
    settings.standardInput = NSPipe.pipe;
    settings.standardOutput = NSPipe.pipe;
    return settings;
}

typedef NS_ENUM(NSInteger, ZOExchangeAction) { ZOExchangeCheck, ZOExchangeInstall, ZOExchangeFinish, ZOExchangeUpdate,
    ZOExchangeRemove };

static NSString *exchangeArgument(ZOExchangeAction action) {
    return action == ZOExchangeInstall ? @"--finder-install" : action == ZOExchangeFinish ? @"--finder-finish"
         : action == ZOExchangeUpdate ? @"--finder-update" : action == ZOExchangeRemove ? @"--finder-remove"
         : @"--finder-check";
}

// The exchange owns and reaps this direct child. Foundation never launches the
// NSTask configuration and therefore cannot asynchronously reap or reuse its PID.
static pid_t spawnWorker(NSURL *entry, int input, int output, ZOExchangeAction verb, BOOL observeProgress) {
    // Update always reads its stage bytes and its closed reply line.
    BOOL discardOutput = (verb == ZOExchangeInstall || verb == ZOExchangeFinish || verb == ZOExchangeRemove)
                         && !observeProgress;
    struct sigaction action;
    if (sigaction(SIGCHLD, NULL, &action) != 0 || action.sa_handler != SIG_DFL
            || (action.sa_flags & SA_NOCLDWAIT)) return -1;
    const char *path = entry.fileSystemRepresentation;
    if (!path) return -1;
    char *argv[] = {(char *)path, verb == ZOExchangeInstall ? "--finder-install" :
                    verb == ZOExchangeFinish ? "--finder-finish" :
                    verb == ZOExchangeUpdate ? "--finder-update" : verb == ZOExchangeRemove ? "--finder-remove" :
                    "--finder-check", NULL};
    char *env[] = {"PATH=/usr/bin:/bin", NULL};
    posix_spawn_file_actions_t files;
    posix_spawnattr_t attrs;
    if (posix_spawn_file_actions_init(&files) != 0) return -1;
    if (posix_spawnattr_init(&attrs) != 0) {
        posix_spawn_file_actions_destroy(&files);
        return -1;
    }
    pid_t pid = -1;
    if (posix_spawnattr_setflags(&attrs, POSIX_SPAWN_CLOEXEC_DEFAULT) == 0
            && posix_spawn_file_actions_adddup2(&files, input, STDIN_FILENO) == 0
            && (discardOutput ? posix_spawn_file_actions_addopen(&files, STDOUT_FILENO, "/dev/null", O_WRONLY, 0)
                           : posix_spawn_file_actions_adddup2(&files, output, STDOUT_FILENO)) == 0
            && posix_spawn_file_actions_addopen(&files, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0) {
        if (posix_spawn(&pid, path, &files, &attrs, argv, env) != 0) pid = -1;
    }
    posix_spawnattr_destroy(&attrs);
    posix_spawn_file_actions_destroy(&files);
    return pid;
}

static pid_t waitForInstall(pid_t child, int *status, NSFileHandle *reader, ZOInstallerStage progress,
                            ZOInstallerInstallCancel *cancel, BOOL copyProgress) {
    int fd = reader.fileDescriptor;
    int flags = progress ? fcntl(fd, F_GETFL) : -1;
    BOOL observe = flags != -1 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) != -1;
    NSUInteger stages = 0;
    uint8_t item = 0;
    NSInteger copied = 0;
    BOOL copying = NO;
    pid_t reaped;
    do {
        if (observe) {
            struct pollfd readReady = {fd, POLLIN, 0};
            int ready = poll(&readReady, 1, 100);
            if (ready > 0) {
                uint8_t bytes[256];
                ssize_t count = read(fd, bytes, sizeof(bytes));
                if (count == 0 || (count < 0 && errno != EINTR && errno != EAGAIN)) observe = NO;
                for (ssize_t index = 0; index < count; ++index) {
                    uint8_t byte = bytes[index];
                    // The existing stage budget and Cancel state are independent of copy telemetry.
                    if (stages < 32 && (isStage(byte) || byte == 40)) {
                        ++stages;
                        [cancel observe:byte];
                        if (byte == 5 && !item) copying = copyProgress;
                        if (byte == 6 || byte == 40) copying = NO;
                        if (isStage(byte)) progress(byte);
                    } else if (copying) {
                        NSInteger percent = ZOInstallerCopyProgressPercent(byte);
                        if (ZOInstallerCopyItemLabel(byte) && byte == (item ? item + 1 : 0xe5)) {
                            item = byte;
                            if (byte == 0xe9) copying = NO;
                            progress(byte);
                        } else if (item && percent > copied) {
                            copied = percent;
                            progress(byte);
                        }
                    }
                }
            } else if (ready < 0 && errno != EINTR) {
                observe = NO;
            }
        }
        reaped = waitpid(child, status, observe ? WNOHANG : 0);
    } while (reaped == 0 || (reaped < 0 && errno == EINTR));
    return reaped;
}

// Keep exclusive ownership until waitpid has consumed the status. No broad
// wait or other reaper may run on this subprocess in the eventual launcher.
static BOOL waitForCheck(pid_t *owned, int *status, NSTimeInterval deadline) {
    while (NSProcessInfo.processInfo.systemUptime < deadline) {
        pid_t result = waitpid(*owned, status, WNOHANG);
        if (result == *owned) {
            *owned = -1;
            return YES;
        }
        if (result < 0 && errno != EINTR) {
            if (errno == ECHILD) *owned = -1;
            return NO;
        }
        usleep(10000);
    }
    return NO;
}

static void stopCheck(pid_t owned) {
    if (owned <= 0) return;
    int status;
    pid_t result;
    do { result = waitpid(owned, &status, WNOHANG); } while (result < 0 && errno == EINTR);
    if (result != 0) return;
    (void)kill(owned, SIGKILL);
    if (!waitForCheck(&owned, &status, NSProcessInfo.processInfo.systemUptime + 1.0) && owned > 0) {
        // A kernel-blocked process can exit after the display deadline. Retain
        // the reap obligation without blocking this exchange or signalling again.
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
            int ignored;
            while (waitpid(owned, &ignored, 0) < 0 && errno == EINTR) {}
        });
    }
}

// F6 install cancel: begin
// Gate 2026-12-07-205-install-cancel §4.4, 206 amendment §10: Cancel undoes the installation up to the point of no
// return (stage 5, "Installing the apps and runtime…"). From stage 5 nothing is sent and the install always
// finishes (Owner L301). The window decides nothing; the issuer owns every effect.
@implementation ZOInstallerInstallCancel {
    int _fd;
    BOOL _sent, _requested, _pastUndo, _finishing, _accepted, _detached;
}
- (instancetype)init {
    if ((self = [super init])) _fd = -1;
    return self;
}
- (BOOL)send:(NSData *)frame on:(int)fd {
    @synchronized(self) {
        if (_requested || _detached || _sent || fd < 0) return NO;
        if (write(fd, frame.bytes, frame.length) != (ssize_t)frame.length) return NO;
        _sent = YES;
        _fd = fd;  // Not owned: the runner closes it after detach.
        return YES;
    }
}
- (void)detach {
    @synchronized(self) {
        _fd = -1;
        _detached = YES;  // One Install per Cancel: never re-armed.
    }
}
- (void)observe:(uint8_t)code {
    @synchronized(self) {
        if (code == 40) _accepted = YES;
        else if (code == 5) _pastUndo = YES;
        else if (code == 6) _finishing = YES;
    }
}
- (BOOL)open {
    @synchronized(self) {
        return !_detached && !_requested && !_pastUndo && !_finishing && !_accepted;
    }
}
- (BOOL)pastUndo {
    @synchronized(self) {
        return _pastUndo;
    }
}
- (BOOL)finishing {
    @synchronized(self) {
        return _finishing;
    }
}
- (BOOL)requested {
    @synchronized(self) {
        return _requested;
    }
}
- (BOOL)accepted {
    @synchronized(self) {
        return _accepted;
    }
}
- (BOOL)withheld {
    @synchronized(self) {
        return _requested && !_sent;
    }
}
- (BOOL)requestCancel {
    @synchronized(self) {
        if (_requested || _detached || _pastUndo || _finishing || _accepted) return NO;
        if (!_sent) {
            _requested = YES;  // No worker owns anything yet: the frame is never sent.
            return YES;
        }
        if (_fd < 0) return NO;
        uint8_t byte = 1;  // installer_update_progress.CANCEL_BYTE
        ssize_t written;
        do { written = write(_fd, &byte, 1); } while (written < 0 && errno == EINTR);
        if (written != 1) return NO;
        _requested = YES;
        return YES;
    }
}
@end

NSDictionary<NSString *, NSString *> *ZOInstallerInstallResultDisplay(int workerStatus, BOOL cancelRequested,
                                                                       BOOL cancelAccepted) {
    // 206: an install that finished shows the ordinary installed screen, also after a Cancel that came too late to
    // be read (the issuer reads none after its last poll). No screen says it was too late (Owner L299).
    if (workerStatus == 0) return @{@"result": @"installed"};
    if (workerStatus == 3 && cancelRequested) return @{@"title": @"The installation was cancelled", @"expect": @"install"};
    // Exit 3 without a Cancel: the approval prompt was dismissed, failed or timed out (installer_fresh: "not
    // approved"). Nothing was installed (gate §4.4); Try Again runs a new, fully checked Install (Owner L299).
    if (workerStatus == 3) return @{@"title": @"The installation was not approved. Click Try Again.",
                                    @"expect": @"install", @"retry": @"yes"};
    if (workerStatus == 6) return @{@"title": @"The installation stopped before the end. Click Finish.",
                                    @"expect": @"finish"};
    if (workerStatus == 76 && cancelAccepted) return @{@"title": @"Cancelling did not finish. Click Check."};
    return @{@"title": @"The installation did not finish. Click Try Again.", @"expect": @"install", @"retry": @"yes"};
}

NSDictionary<NSString *, NSString *> *ZOInstallerFinishResultDisplay(BOOL finished) {
    if (finished) return nil;
    return @{@"title": @"The installation could not be finished. Click Try Again.", @"expect": @"finish",
             @"retry": @"yes"};
}

NSDictionary<NSString *, NSString *> *ZOInstallerRemoveResultDisplay(BOOL removed) {
    if (removed) return nil;
    return @{@"title": @"Removing did not finish. Click Try Again.", @"expect": @"remove", @"retry": @"yes"};
}
// F6 install cancel: end

// 205 S3 B4b update runner: begin
// The native side of the existing Finder Update route. The issuer (installer_unified_entry, --finder-update) reads
// the frame through its newline, keeps stdin open for the single Cancel byte, writes one byte per Check stage (1-8)
// and recorded journal stage (16-35, 40, 41) and may end with one closed reply line. It asks for its own approval
// (kind 3), asks zeroOS and ZER0 to quit with the standard request and owns every effect. This code only sends the
// frame, forwards the Cancel byte inside the gate's window, shows the stages and maps the exit status to its text.
static const uint8_t ZOAppsSwappingCode = 23;   // APPS_UPDATE_STAGE_CODES['apps-swapping'] (a test checks it)
static const uint8_t ZOCancelAcceptedCode = 40;
static const uint8_t ZOFinishingSafelyCode = 41;
static const uint8_t ZOCancelByte = 1;           // installer_update_progress.CANCEL_BYTE

NSData *ZOInstallerPublicUpdateRequest(void) {
    return [@"zeroos-finder-update/1\n" dataUsingEncoding:NSASCIIStringEncoding];
}

BOOL ZOInstallerUpdateCancelHonoured(uint8_t lastStage) {
    // Gate 2026-12-07 §6 (F9) and lead decision B4a-2: offered while the last recorded stage is approved ...
    // runtime-placed; the engine polls the byte before it records apps-swapping, never after.
    return ZOInstallerUpdateStageName(lastStage) && lastStage >= 16 && lastStage < ZOAppsSwappingCode;
}

NSString *ZOInstallerUpdateStageLabel(uint8_t code) {
    // Proposed plain lines for the Owner's preview, keyed by the existing stage names.
    static NSDictionary<NSString *, NSString *> *labels;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        labels = @{@"approved": @"Checking free space…", @"space-checked": @"Checking free space…",
            @"stopping": @"Making sure zeroOS is closed…", @"old-stopped": @"Making sure zeroOS is closed…",
            @"quiet-verified": @"Making sure zeroOS is closed…",
            @"runtime-placing": @"Copying the new version…", @"runtime-placed": @"Copying the new version…",
            @"apps-swapping": @"Replacing zeroOS and ZER0…", @"apps-swapped": @"Replacing zeroOS and ZER0…",
            @"maintenance-armed": @"Checking the new version…", @"maintenance-entered": @"Checking the new version…",
            @"checks-passed": @"Checking the new version…",
            @"doors-opening": @"Finishing the update…", @"doors-open": @"Finishing the update…",
            @"committed": @"Finishing the update…",
            @"rollback-started": @"Restoring the previous version…", @"apps-restored": @"Restoring the previous version…",
            @"old-verified": @"Restoring the previous version…", @"rolled-back": @"Restoring the previous version…",
            @"aborted": @"Stopping the update…", @"cancel-accepted": @"Cancelling the update…"};
    });
    NSString *name = code == ZOFinishingSafelyCode ? nil : ZOInstallerUpdateStageName(code);
    return name ? labels[name] : nil;
}

@implementation ZOInstallerUpdateCancel {
    int _fd;
    uint8_t _last;
    BOOL _requested, _finishing, _accepted, _detached;
}
- (instancetype)init {
    if ((self = [super init])) _fd = -1;
    return self;
}
- (void)attach:(int)fd {
    @synchronized(self) {
        if (_fd < 0 && fd >= 0 && !_detached) _fd = fd;  // Not owned: the runner closes it after detach.
    }
}
- (void)detach {
    @synchronized(self) {
        _fd = -1;
        _detached = YES;  // One Update per Cancel: never re-armed.
    }
}
- (void)observe:(uint8_t)code {
    @synchronized(self) {
        if (code == ZOCancelAcceptedCode) _accepted = YES;
        else if (code == ZOFinishingSafelyCode) _finishing = YES;
        else if (code >= 16 && ZOInstallerUpdateStageName(code)) _last = code;
    }
}
- (BOOL)open {
    @synchronized(self) {
        return _fd >= 0 && !_requested && !_finishing && !_accepted && ZOInstallerUpdateCancelHonoured(_last);
    }
}
- (BOOL)finishing {
    @synchronized(self) {
        return _finishing;
    }
}
- (BOOL)accepted {
    @synchronized(self) {
        return _accepted;
    }
}
- (BOOL)requestCancel {
    @synchronized(self) {
        if (_fd < 0 || _requested || _accepted || _finishing) return NO;
        if (!ZOInstallerUpdateCancelHonoured(_last)) {
            // From the first app move on, the update finishes (or restores) safely; nothing is sent.
            if (_last >= ZOAppsSwappingCode && _last < 16 + 19) _finishing = YES;
            return NO;
        }
        uint8_t byte = ZOCancelByte;
        ssize_t written;
        do { written = write(_fd, &byte, 1); } while (written < 0 && errno == EINTR);
        if (written != 1) return NO;
        _requested = YES;
        return YES;
    }
}
@end

NSDictionary<NSString *, NSString *> *ZOInstallerUpdateResultDisplay(NSData *reply, int workerStatus, BOOL cancelAccepted) {
    // installer_apps_update: DONE 0, RESTORED 3, RECOVERY_REQUIRED 4, NOT_CHANGED 76, FOREIGN_RECOVERY 5.
    NSDictionary *unknown = @{@"title": @"The update result could not be read",
                              @"detail": @"Open this installer again and click Check."};
    if (![reply isKindOfClass:NSData.class]) return unknown;
    NSString *open = @"Open zeroOS or ZER0 from the Applications folder.";
    if (!reply.length) {
        if (workerStatus == 0) return @{@"title": @"zeroOS was updated", @"detail": open, @"result": @"updated"};
        if (workerStatus == 3)
            return @{@"title": cancelAccepted ? @"The update was cancelled" : @"The update was undone",
                     @"detail": [@"The previous version of zeroOS is installed. " stringByAppendingString:open],
                     @"result": @"restored"};
        if (workerStatus == 4) return @{@"title": @"The update could not be finished",
                                        @"detail": @"Open this installer again to finish the update."};
        if (workerStatus == 76)
            return @{@"title": @"zeroOS was not updated", @"detail": @"Nothing was changed.", @"result": @"unchanged"};
        return unknown;
    }
    NSDictionary *row = workerStatus == 76 || workerStatus == 5 ? ZOInstallerUpdateOutcomeDisplay(reply, workerStatus) : nil;
    if (row && workerStatus == 76) return @{@"title": row[@"title"], @"detail": row[@"detail"], @"result": @"unchanged"};
    return row ?: unknown;
}

// Wait for the issuer this runner started, showing each stage byte, and collect the closed reply line. Only
// waitpid on this direct child; the window keeps the request pipe for the one Cancel byte until it exits.
static pid_t waitForUpdate(pid_t child, int *status, NSFileHandle *reader, ZOInstallerStage progress,
                           ZOInstallerUpdateCancel *cancel, NSData **replyOut) {
    int fd = reader.fileDescriptor;
    int flags = fcntl(fd, F_GETFL);
    BOOL observe = flags != -1 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) != -1;
    BOOL readable = observe;
    NSMutableData *reply = [NSMutableData data];
    __block BOOL malformed = NO;
    __block NSUInteger events = 0;
    // 1: bytes were read; 0: nothing available yet; -1: end of output or a read error.
    int (^consume)(void) = ^int{
        uint8_t bytes[128];
        ssize_t count = read(fd, bytes, sizeof(bytes));
        if (count < 0 && (errno == EINTR || errno == EAGAIN)) return 0;
        if (count <= 0) return -1;
        for (ssize_t index = 0; index < count; ++index) {
            uint8_t byte = bytes[index];
            if (reply.length || byte == '{') {
                if (reply.length >= 256) malformed = YES;
                else [reply appendBytes:&byte length:1];
            } else if (events < 64 && (isStage(byte) || ZOInstallerUpdateStageName(byte))) {
                ++events;
                [cancel observe:byte];
                if (progress) progress(byte);
            } else {
                malformed = YES;
            }
        }
        return 1;
    };
    pid_t reaped;
    do {
        if (observe) {
            struct pollfd readReady = {fd, POLLIN, 0};
            int ready = poll(&readReady, 1, 100);
            if (ready > 0 && consume() < 0) observe = NO;
            else if (ready < 0 && errno != EINTR) observe = NO;
        }
        reaped = waitpid(child, status, observe ? WNOHANG : 0);
    } while (reaped == 0 || (reaped < 0 && errno == EINTR));
    // What the issuer wrote before it exited is already in the pipe; never wait for a later writer.
    if (observe) {
        for (NSUInteger rounds = 0; rounds < 64 && consume() > 0; ++rounds) {}
    }
    if (!readable) malformed = YES;  // Without its own output the result is unknown.
    *replyOut = malformed ? nil : reply;
    return reaped;
}

static NSDictionary *awaitUpdate(pid_t *owned, NSFileHandle *writer, NSFileHandle *reader, ZOInstallerStage progress,
                                 ZOInstallerUpdateCancel *cancel) {
    // After the complete frame the issuer owns the route. Relinquish the pre-request cleanup of this child for
    // good; from here the runner only waits, and the request pipe stays open for the Cancel byte.
    pid_t child = *owned;
    *owned = -1;
    [cancel attach:writer.fileDescriptor];
    int status = 0;
    NSData *reply = nil;
    pid_t reaped = waitForUpdate(child, &status, reader, progress, cancel, &reply);
    [cancel detach];
    if (reaped != child || !WIFEXITED(status)) return ZOInstallerUpdateResultDisplay(nil, -1, NO);
    return ZOInstallerUpdateResultDisplay(reply, WEXITSTATUS(status), cancel.accepted);
}
// 205 S3 B4b update runner: end

static NSDictionary *exchange(
    NSTask *settings, ZOExchangeAction verb, NSTimeInterval checkTimeout,
    BOOL (^verifyBeforeLaunch)(NSURL *), BOOL (^verifyRunningIssuer)(pid_t), ZOInstallerStage progress,
    ZOInstallerUpdateCancel *cancel, NSString *scope, ZOInstallerInstallCancel *installCancel) {
    BOOL installing = verb != ZOExchangeCheck;
    NSDictionary *unavailable = verb == ZOExchangeUpdate ? ZOInstallerUpdateResultDisplay(nil, -1, NO)
                              : ZOInstallerPublicCheckDisplay(nil, -1);
    NSURL *entry = publicCheckEntry();
    NSPipe *input = settings.standardInput;
    NSPipe *output = settings.standardOutput;
    if (![input isKindOfClass:NSPipe.class] || ![output isKindOfClass:NSPipe.class]
            || input == output || settings.running || ![settings.executableURL isEqual:entry]
            || ![settings.arguments isEqual:@[exchangeArgument(verb)]]
            || ![settings.environment isEqual:@{@"PATH": @"/usr/bin:/bin"}]
            || settings.standardError != NSFileHandle.fileHandleWithNullDevice
            || !verifyBeforeLaunch || !verifyRunningIssuer
            || (verb == ZOExchangeRemove) != (scope != nil) || (scope && !removeScope(scope))) return unavailable;
    NSFileHandle *writer = input.fileHandleForWriting;
    NSFileHandle *reader = output.fileHandleForReading;
    pid_t owned = -1;
    @try {
        NSDictionary *unverified = verb == ZOExchangeInstall && installCancel.freshOnly
                                 ? @{@"status": @(ZOInstallerStatusVerificationFailed)} : unavailable;
        if (!verifyBeforeLaunch(entry)) return unverified;
        NSDictionary *unsupported = ZOInstallerUnsupportedHostDisplay(NSProcessInfo.processInfo.operatingSystemVersion);
        if (unsupported) return unsupported;
        owned = spawnWorker(entry, input.fileHandleForReading.fileDescriptor,
                            output.fileHandleForWriting.fileDescriptor, verb, progress != nil);
        if (owned <= 0) return unavailable;
        if (![input.fileHandleForReading closeAndReturnError:nil]
                || ![output.fileHandleForWriting closeAndReturnError:nil]) return unavailable;
        if (!verifyRunningIssuer(owned)) return unverified;
        NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + checkTimeout;
        NSString *installFrame = installCancel.freshOnly ? @"zeroos-finder-install-fresh/1\n" : @"zeroos-finder-install/1\n";
        NSData *request = verb == ZOExchangeInstall ? [installFrame dataUsingEncoding:NSASCIIStringEncoding]
                        : verb == ZOExchangeFinish ? [@"zeroos-finder-finish/1\n" dataUsingEncoding:NSASCIIStringEncoding]
                        : verb == ZOExchangeUpdate ? ZOInstallerPublicUpdateRequest()
                        : verb == ZOExchangeRemove ? [[NSString stringWithFormat:@"zeroos-finder-remove/1\n%@\n", scope]
                                                      dataUsingEncoding:NSASCIIStringEncoding]
                        : ZOInstallerPublicCheckRequest();
        if (progress || verb == ZOExchangeUpdate) {
            NSMutableData *framed = [NSMutableData dataWithData:[@"progress\n" dataUsingEncoding:NSASCIIStringEncoding]];
            [framed appendData:request];
            request = framed;
        }
        int fd = writer.fileDescriptor;
        int flags = fcntl(fd, F_GETFL);
        if (flags == -1 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) == -1
                || fcntl(fd, F_SETNOSIGPIPE, 1) == -1) return unavailable;
        if (installCancel) {
            // F6 §4.4: a Cancel before the frame withholds it; the worker, which owns nothing yet, is stopped below.
            if (installCancel.requested) return @{@"status": @3};
            if (![installCancel send:request on:fd]) return installCancel.requested ? @{@"status": @3} : unavailable;
            // The issuer owns the installation now; the request pipe stays open for the one Cancel byte.
            pid_t child = owned;
            owned = -1;
            int status = 0;
            pid_t reaped = waitForInstall(child, &status, reader, progress, installCancel, YES);
            [installCancel detach];
            return reaped == child && WIFEXITED(status) ? @{@"status": @(WEXITSTATUS(status))} : unavailable;
        }
        if (write(fd, request.bytes, request.length) != (ssize_t)request.length) return unavailable;
        if (verb == ZOExchangeUpdate) return awaitUpdate(&owned, writer, reader, progress, cancel);
        if (installing) {
            // After sending the complete frame the issuer may own an approved writer.
            // Relinquish the kill-on-Check-failure path and wait only for this direct child.
            pid_t child = owned;
            owned = -1;
            [writer closeAndReturnError:nil];
            writer = nil;
            int status = 0;
            pid_t reaped = waitForInstall(child, &status, reader, progress, nil, verb == ZOExchangeInstall);
            return reaped == child && WIFEXITED(status) && WEXITSTATUS(status) == 0 ? @{@"delivered": @"yes"} : unavailable;
        }
        if (![writer closeAndReturnError:nil]) return unavailable;
        writer = nil;
        NSData *reply = boundedReply(reader, deadline, progress);
        int status = 0;
        if (!reply || !waitForCheck(&owned, &status, deadline) || !WIFEXITED(status)) return unavailable;
        return ZOInstallerPublicCheckDisplay(reply, WEXITSTATUS(status));
    } @catch (NSException *exception) {
        return unavailable;
    } @finally {
        @try {
            [writer closeAndReturnError:nil];
            [reader closeAndReturnError:nil];
            [input.fileHandleForReading closeAndReturnError:nil];
            [output.fileHandleForWriting closeAndReturnError:nil];
        } @finally {
            stopCheck(owned);
        }
    }
}

NSDictionary<NSString *, NSString *> *ZOInstallerExchangePublicCheck(
    NSTask *settings, BOOL (^before)(NSURL *), BOOL (^running)(pid_t)) {
    return exchange(settings, ZOExchangeCheck, 5.0, before, running, nil, nil, nil, nil);
}

NSDictionary<NSString *, NSString *> *ZOInstallerExchangeVerifiedCheck(
    BOOL (^before)(NSURL *), BOOL (^running)(pid_t), ZOInstallerStage progress) {
    return exchange(ZOInstallerPublicCheckConfiguration(), ZOExchangeCheck, 1800.0, before, running, progress, nil, nil, nil);
}

BOOL ZOInstallerExchangePublicInstall(BOOL (^before)(NSURL *), BOOL (^running)(pid_t), ZOInstallerStage progress) {
    NSTask *settings = ZOInstallerPublicCheckConfiguration();
    settings.arguments = @[@"--finder-install"];
    return [exchange(settings, ZOExchangeInstall, 0, before, running, progress, nil, nil, nil)[@"delivered"] isEqual:@"yes"];
}

int ZOInstallerExchangePublicInstallStatus(BOOL (^before)(NSURL *), BOOL (^running)(pid_t), ZOInstallerStage progress,
                                           ZOInstallerInstallCancel *cancel) {
    if (!cancel) return -1;
    NSTask *settings = ZOInstallerPublicCheckConfiguration();
    settings.arguments = @[@"--finder-install"];
    NSNumber *status = exchange(settings, ZOExchangeInstall, 0, before, running, progress, nil, nil, cancel)[@"status"];
    if (cancel.withheld) return 3;
    return [status isKindOfClass:NSNumber.class] ? status.intValue : -1;
}

BOOL ZOInstallerExchangePublicFinish(BOOL (^before)(NSURL *), BOOL (^running)(pid_t), ZOInstallerStage progress) {
    NSTask *settings = ZOInstallerPublicCheckConfiguration();
    settings.arguments = @[@"--finder-finish"];
    return [exchange(settings, ZOExchangeFinish, 0, before, running, progress, nil, nil, nil)[@"delivered"] isEqual:@"yes"];
}

NSDictionary<NSString *, NSString *> *ZOInstallerExchangePublicUpdate(BOOL (^before)(NSURL *), BOOL (^running)(pid_t),
                                                                       ZOInstallerStage progress,
                                                                       ZOInstallerUpdateCancel *cancel) {
    NSTask *settings = ZOInstallerPublicCheckConfiguration();
    settings.arguments = @[@"--finder-update"];
    return exchange(settings, ZOExchangeUpdate, 0, before, running, progress, cancel, nil, nil);
}

BOOL ZOInstallerExchangePublicRemove(NSString *scope, BOOL (^before)(NSURL *), BOOL (^running)(pid_t),
                                     ZOInstallerStage progress) {
    NSTask *settings = ZOInstallerPublicCheckConfiguration();
    settings.arguments = @[@"--finder-remove"];
    return [exchange(settings, ZOExchangeRemove, 0, before, running, progress, nil, scope, nil)[@"delivered"] isEqual:@"yes"];
}
