// 205 S3 B4b: the Update view of the public installer window, headless (the window is never shown).
// The real ZOOfficialWindow is compiled in; only the Check/Install/Finish/Update actions and the two
// confirms are substituted. Each mode prints one line per observation; scripts/installer-public-update.test.py
// asserts them.
#define main installerMain
#import "../InstallerPublicOuter.m"
#undef main
#include <fcntl.h>
#include <unistd.h>

static NSUInteger checks, installs, finishes, updates;
static NSDictionary *checkRow, *updateRow;
static dispatch_semaphore_t updateGate;
static ZOInstallerUpdateCancel *seenCancel;
static ZOInstallerProgress seenProgress;

NSDictionary<NSString *, NSString *> *ZOOfficialFinderCheck(ZOInstallerProgress progress) {
    ++checks;
    return checkRow;
}

BOOL ZOOfficialFinderInstall(ZOInstallerProgress progress) {
    ++installs;
    return NO;
}

// F6: the window's Install runs with its Cancel byte (its own headless test: InstallerPublicInstallCancelWindowTests.m).
int ZOOfficialFinderInstallWithCancel(ZOInstallerProgress progress, ZOInstallerInstallCancel *cancel) {
    ++installs;
    return 76;
}

BOOL ZOOfficialFinderFinish(ZOInstallerProgress progress) {
    ++finishes;
    return NO;
}

NSDictionary<NSString *, NSString *> *ZOOfficialFinderUpdate(ZOInstallerProgress progress, ZOInstallerUpdateCancel *cancel) {
    ++updates;
    seenProgress = progress;
    seenCancel = cancel;
    if (updateGate) dispatch_semaphore_wait(updateGate, DISPATCH_TIME_FOREVER);
    return updateRow;
}

// Gate 2026-12-07-205-installer-remove: Remove has its own headless test (InstallerPublicCompletionTests.m).
BOOL ZOOfficialFinderRemove(NSString *scope, ZOInstallerProgress progress) {
    return NO;
}

@interface ZOUpdateTestWindow : ZOOfficialWindow
@property NSUInteger confirms;
@property NSUInteger cancelConfirms;
@property BOOL answer;
@property BOOL cancelAnswer;
@property(copy) void (^duringCancelConfirm)(void);
@end

@implementation ZOUpdateTestWindow
- (BOOL)confirmUpdate {
    ++self.confirms;
    return self.answer;
}
- (BOOL)confirmCancel {
    ++self.cancelConfirms;
    if (self.duringCancelConfirm) self.duringCancelConfirm();
    return self.cancelAnswer;
}
@end

static void spin(NSTimeInterval seconds) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static BOOL settle(ZOOfficialWindow *controller) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3];
    while (controller.working && deadline.timeIntervalSinceNow > 0) spin(0.01);
    spin(0.02);
    return !controller.working;
}

static ZOUpdateTestWindow *window(void) {
    ZOUpdateTestWindow *controller = [ZOUpdateTestWindow new];
    [controller buildWindow];
    return controller;
}

static void click(NSButton *button) {
    [NSApp sendAction:button.action to:button.target from:button];
}

static NSDictionary *offer(NSString *state) {
    NSString *wire = [NSString stringWithFormat:@"{\"protocol\":1,\"state\":\"%@\"}\n", state];
    return ZOInstallerPublicCheckDisplay([wire dataUsingEncoding:NSASCIIStringEncoding], 0);
}

static ZOUpdateTestWindow *offered(NSString *state) {
    ZOUpdateTestWindow *controller = window();
    checkRow = offer(state);
    [controller check:nil];
    settle(controller);
    return controller;
}

static NSString *pending(int fd) {
    uint8_t bytes[16];
    ssize_t count = read(fd, bytes, sizeof bytes);
    NSMutableString *seen = [NSMutableString string];
    for (ssize_t index = 0; index < count; ++index) [seen appendFormat:@"%02x", bytes[index]];
    return seen.length ? seen : @"-";
}

static void show(ZOUpdateTestWindow *controller, NSString *label) {
    printf("%s install=%s:%s check=%s:%s stop=%s heading=%s detail=%s\n", label.UTF8String,
           controller.install.hidden ? "hidden" : "shown", controller.install.title.UTF8String,
           controller.check.hidden ? "hidden" : "shown", controller.check.enabled ? "enabled" : "disabled",
           controller.stop.hidden ? "hidden" : "shown", controller.heading.stringValue.UTF8String,
           controller.detail.stringValue.UTF8String);
}

// Start an approved Update whose route waits on updateGate; returns once the route holds its Cancel.
static ZOUpdateTestWindow *running(int *pipeEnds) {
    ZOUpdateTestWindow *controller = offered(@"check-apps-update");
    controller.answer = YES;
    seenCancel = nil;
    updateGate = dispatch_semaphore_create(0);
    updateRow = ZOInstallerUpdateResultDisplay(NSData.data, 3, NO);
    click(controller.install);
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2];
    while (!seenCancel && deadline.timeIntervalSinceNow > 0) spin(0.01);
    if (pipe(pipeEnds) == 0) {
        fcntl(pipeEnds[0], F_SETFL, O_NONBLOCK);
        [seenCancel attach:pipeEnds[1]];
    }
    return controller;
}

static void stage(uint8_t code) {
    [seenCancel observe:code];
    seenProgress(ZOInstallerUpdateStageLabel(code), 0);
    spin(0.05);
}

static void finish(ZOUpdateTestWindow *controller, int *pipeEnds) {
    [seenCancel detach];
    dispatch_semaphore_signal(updateGate);
    settle(controller);
    updateGate = nil;
    close(pipeEnds[0]);
    close(pipeEnds[1]);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSString *mode = argc == 2 ? [NSString stringWithUTF8String:argv[1]] : @"";
        if ([mode isEqual:@"offers"]) {
            // One Check state per stdin line: is the Update button offered, and with which title?
            NSData *input = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
            NSString *text = [[NSString alloc] initWithData:input encoding:NSASCIIStringEncoding];
            for (NSString *state in [text componentsSeparatedByString:@"\n"]) {
                if (!state.length) continue;
                ZOUpdateTestWindow *controller = offered(state);
                printf("%s=%s:%s\n", state.UTF8String, controller.install.hidden ? "none" : "offered",
                       controller.install.title.UTF8String);
            }
            printf("updates=%lu confirms=0\n", (unsigned long)updates);
            return 0;
        }
        if ([mode isEqual:@"confirm"]) {
            ZOUpdateTestWindow *controller = offered(@"check-apps-update");
            show(controller, @"offered");
            controller.answer = NO;
            click(controller.install);
            settle(controller);
            printf("declined confirms=%lu updates=%lu\n", (unsigned long)controller.confirms, (unsigned long)updates);
            show(controller, @"after-decline");
            controller.answer = YES;
            updateGate = dispatch_semaphore_create(0);
            updateRow = ZOInstallerUpdateResultDisplay(NSData.data, 0, NO);
            click(controller.install);
            spin(0.1);
            show(controller, @"working");
            // A second click while the route runs, and a Check click, never confirm or start again.
            click(controller.install);
            [controller update:nil];
            click(controller.check);
            spin(0.1);
            dispatch_semaphore_signal(updateGate);
            settle(controller);
            updateGate = nil;
            printf("accepted confirms=%lu updates=%lu checks=%lu installs=%lu finishes=%lu\n",
                   (unsigned long)controller.confirms, (unsigned long)updates, (unsigned long)checks,
                   (unsigned long)installs, (unsigned long)finishes);
            // After "Nothing was changed" (76) the texts say "click Update again": each click confirms once more.
            ZOUpdateTestWindow *again = offered(@"check-apps-update");
            again.answer = YES;
            updateRow = ZOInstallerUpdateResultDisplay(NSData.data, 76, NO);
            click(again.install);
            settle(again);
            show(again, @"unchanged");
            click(again.install);
            settle(again);
            printf("again confirms=%lu updates=%lu\n", (unsigned long)again.confirms, (unsigned long)updates);
            // An Install offer never reaches the Update route or its confirm.
            ZOUpdateTestWindow *install = offered(@"check-install");
            install.answer = YES;
            [install update:nil];
            settle(install);
            printf("install-offer confirms=%lu updates=%lu installs=%lu\n", (unsigned long)install.confirms,
                   (unsigned long)updates, (unsigned long)installs);
            return 0;
        }
        if ([mode isEqual:@"results"]) {
            // Status, reply line, Cancel accepted.
            NSArray *rows = @[@[@0, @"", @NO], @[@3, @"", @NO], @[@3, @"", @YES], @[@4, @"", @NO], @[@76, @"", @NO],
                @[@76, @"{\"protocol\":1,\"state\":\"still-closing\"}\n", @NO],
                @[@5, @"{\"installer\":\"1.2.0 (build 131)\",\"protocol\":1,\"state\":\"foreign-recovery\"}\n", @NO],
                @[@9, @"", @NO]];
            for (NSArray *row in rows) {
                ZOUpdateTestWindow *controller = offered(@"check-apps-update-running");
                controller.answer = YES;
                updateRow = ZOInstallerUpdateResultDisplay([row[1] dataUsingEncoding:NSASCIIStringEncoding],
                                                           [row[0] intValue], [row[2] boolValue]);
                click(controller.install);
                settle(controller);
                show(controller, [NSString stringWithFormat:@"status-%@-%@", row[0], [row[2] boolValue] ? @"cancelled" : @"plain"]);
                printf("close=%s\n", [controller.window standardWindowButton:NSWindowCloseButton].enabled ? "enabled" : "disabled");
            }
            return 0;
        }
        if ([mode isEqual:@"cancel"]) {
            int ends[2];
            // Before the approval no stage is recorded: no Cancel button.
            ZOUpdateTestWindow *controller = running(ends);
            stage(3);
            show(controller, @"approval");
            stage(16);
            show(controller, @"approved");
            controller.cancelAnswer = NO;
            click(controller.stop);
            printf("kept confirms=%lu sent=%s\n", (unsigned long)controller.cancelConfirms, pending(ends[0]).UTF8String);
            show(controller, @"kept");
            controller.cancelAnswer = YES;
            click(controller.stop);
            printf("cancelled confirms=%lu sent=%s\n", (unsigned long)controller.cancelConfirms, pending(ends[0]).UTF8String);
            show(controller, @"cancelled");
            [controller cancelUpdate:nil];
            printf("again confirms=%lu sent=%s\n", (unsigned long)controller.cancelConfirms, pending(ends[0]).UTF8String);
            finish(controller, ends);
            // The app move begins while the Owner reads the Cancel confirm: the byte is never sent.
            controller = running(ends);
            stage(22);
            show(controller, @"runtime-placed");
            controller.cancelAnswer = YES;
            controller.duringCancelConfirm = ^{ [seenCancel observe:23]; };
            click(controller.stop);
            printf("raced confirms=%lu sent=%s\n", (unsigned long)controller.cancelConfirms, pending(ends[0]).UTF8String);
            show(controller, @"raced");
            finish(controller, ends);
            // After the first app move there is no Cancel button and a stale click does nothing.
            controller = running(ends);
            stage(16);
            stage(23);
            show(controller, @"apps-swapping");
            controller.cancelAnswer = YES;
            [controller cancelUpdate:nil];
            printf("late confirms=%lu sent=%s\n", (unsigned long)controller.cancelConfirms, pending(ends[0]).UTF8String);
            stage(41);
            show(controller, @"finishing-safely");
            stage(24);
            show(controller, @"apps-swapped");
            finish(controller, ends);
            return 0;
        }
    }
    return 2;
}
