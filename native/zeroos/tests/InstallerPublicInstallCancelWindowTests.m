// F6 (gate 2026-12-07-205-install-cancel §4.4, §8 n1, n2, n4) with the 206 amendment (§10, Owner L299/L301): the
// Install Cancel and Quit of the public installer window, headless (the window is never shown). The real
// ZOOfficialWindow is compiled in; only the Check/Install/Finish/Remove actions are substituted. Each mode prints
// one line per observation; scripts/installer-public-install-cancel.test.py asserts them.
#define main installerMain
#import "../InstallerPublicOuter.m"
#undef main
#include <fcntl.h>
#include <unistd.h>

static NSUInteger checks, installs, finishes, removes;
static NSDictionary *checkRow;
static int installStatus;
static BOOL finishResult, removeResult;
static dispatch_semaphore_t installGate, installReady;
static ZOInstallerInstallCancel *seenCancel;
static ZOInstallerProgress seenProgress;
static int pipeEnds[2] = {-1, -1};
static BOOL sendFrame;

NSDictionary<NSString *, NSString *> *ZOOfficialFinderCheck(ZOInstallerProgress progress) {
    ++checks;
    return checkRow;
}

BOOL ZOOfficialFinderInstall(ZOInstallerProgress progress) {
    abort();  // The window's Install always carries its Cancel byte.
}

int ZOOfficialFinderInstallWithCancel(ZOInstallerProgress progress, ZOInstallerInstallCancel *cancel) {
    ++installs;
    seenProgress = progress;
    seenCancel = cancel;
    if (sendFrame && ![cancel send:[@"frame" dataUsingEncoding:NSASCIIStringEncoding] on:pipeEnds[1]]) {
        dispatch_semaphore_signal(installReady);
        return 3;  // A Cancel came before the frame: nothing was started.
    }
    dispatch_semaphore_signal(installReady);
    dispatch_semaphore_wait(installGate, DISPATCH_TIME_FOREVER);
    [cancel detach];
    return installStatus;
}

BOOL ZOOfficialFinderFinish(ZOInstallerProgress progress) {
    ++finishes;
    seenProgress = progress;
    dispatch_semaphore_signal(installReady);
    dispatch_semaphore_wait(installGate, DISPATCH_TIME_FOREVER);
    return finishResult;
}

NSDictionary<NSString *, NSString *> *ZOOfficialFinderUpdate(ZOInstallerProgress progress, ZOInstallerUpdateCancel *cancel) {
    return ZOInstallerUpdateResultDisplay(nil, -1, NO);
}

BOOL ZOOfficialFinderRemove(NSString *scope, ZOInstallerProgress progress) {
    ++removes;
    dispatch_semaphore_signal(installReady);
    dispatch_semaphore_wait(installGate, DISPATCH_TIME_FOREVER);
    return removeResult;
}

static void spin(NSTimeInterval seconds) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static BOOL settle(ZOOfficialWindow *controller) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3];
    while (controller.working && deadline.timeIntervalSinceNow > 0) spin(0.01);
    spin(0.05);
    return !controller.working;
}

static NSString *sent(void) {
    uint8_t bytes[16];
    ssize_t count = read(pipeEnds[0], bytes, sizeof bytes);
    ssize_t start = count >= 5 && !memcmp(bytes, "frame", 5) ? 5 : 0;  // the runner's frame, then the Cancel bytes
    NSMutableString *text = [NSMutableString string];
    for (ssize_t index = start; index < count; ++index) [text appendFormat:@"%02x", bytes[index]];
    return text.length ? text : @"-";
}

static const char *quit(ZOOfficialWindow *controller) {
    return [controller validateMenuItem:controller.quitItem] ? "enabled" : "disabled";
}

static void line(NSString *label, ZOOfficialWindow *controller) {
    NSString *stop = controller.stop.hidden ? @"hidden" : [NSString stringWithFormat:@"shown:%@:%@",
        controller.stop.title, controller.stop.enabled ? @"enabled" : @"disabled"];
    printf("%s stop=%s quit=%s check=%s:%s action=%s:%s heading=%s detail=%s\n", label.UTF8String, stop.UTF8String,
           quit(controller), controller.check.hidden ? "hidden" : "shown", controller.check.enabled ? "enabled" : "disabled",
           controller.install.hidden ? "hidden" : "shown", controller.install.title.UTF8String,
           controller.heading.stringValue.UTF8String, controller.detail.stringValue.UTF8String);
}

static ZOOfficialWindow *window(void) {
    ZOOfficialWindow *controller = [ZOOfficialWindow new];
    [controller buildWindow];
    [controller buildMenu];
    return controller;
}

static ZOOfficialWindow *started(BOOL finishing) {
    if (pipeEnds[0] >= 0) {
        close(pipeEnds[0]);
        close(pipeEnds[1]);
    }
    if (pipe(pipeEnds) != 0) exit(3);
    fcntl(pipeEnds[0], F_SETFL, O_NONBLOCK);
    ZOOfficialWindow *controller = window();
    controller.offered = YES;
    controller.finishing = finishing;
    controller.install.title = finishing ? @"Finish" : @"Install";
    [controller install:nil];
    dispatch_semaphore_wait(installReady, DISPATCH_TIME_FOREVER);
    spin(0.05);
    return controller;
}

static void stage(ZOOfficialWindow *controller, uint8_t code) {
    // The runner's order: the Cancel state sees the byte first, then the window's line.
    NSArray *labels = @[@"Verifying the package…", @"Checking this computer…", @"Waiting for your approval…",
        @"Preparing your workspace…", @"Installing the apps and runtime…", @"Verifying installation…",
        @"Verifying the approved package…", @"Checking runtime requirements…"];
    [seenCancel observe:code];
    if (code >= 1 && code <= 8) seenProgress(labels[code - 1], code);
    spin(0.05);
}

static void click(ZOOfficialWindow *controller) {
    [NSApp sendAction:controller.stop.action to:controller.stop.target from:controller.stop];
    spin(0.02);
}

static void finish(ZOOfficialWindow *controller, int status) {
    installStatus = status;
    dispatch_semaphore_signal(installGate);
    settle(controller);
    settle(controller);  // Recovery actions can still run an automatic Check.
}

// Ends the running action with ``status`` and reports whether the window closed (the app quits with it).
static int closesAfter(ZOOfficialWindow *controller, int status) {
    __block int closed = 0;
    id observer = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification
        object:controller.window queue:nil usingBlock:^(NSNotification *notification){closed++;}];
    finish(controller, status);
    [NSNotificationCenter.defaultCenter removeObserver:observer];
    return closed;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        installGate = dispatch_semaphore_create(0);
        installReady = dispatch_semaphore_create(0);
        sendFrame = YES;
        NSString *mode = [NSString stringWithUTF8String:argv[1]];
        NSDictionary *offer = @{@"title": @"Install zeroOS", @"action": @"install"};
        NSDictionary *finishRow = @{@"title": @"Finish installing zeroOS", @"action": @"finish"};
        NSString *scope = [@"" stringByPaddingToLength:64 withString:@"0123456789abcdef" startingAtIndex:0];
        NSDictionary *removeRow = @{@"title": @"Parts of an earlier zeroOS are still here. Remove them, then install.",
                                    @"action": @"remove", @"scope": scope};
        NSDictionary *installed = ZOInstallerInstalledDisplay();
        NSDictionary *fenced = @{@"title": @"An installation was interrupted. Follow the install guide on the zeroOS GitHub page."};
        if ([mode isEqual:@"copy-progress"]) {
            ZOOfficialWindow *controller = started(NO);
            if (controller.installationProgress.hidden || !controller.installationProgress.indeterminate) return 20;
            stage(controller, 5);
            seenProgress(ZOInstallerCopyItemLabel(0xe5), 0xe5);
            spin(0.05);
            if (controller.installationProgress.indeterminate || controller.installationProgress.doubleValue != 0 ||
                ![controller.heading.stringValue isEqual:@"Copying the AI runtime…"]) return 21;
            seenProgress(nil, 0x94);
            spin(0.05);
            if (controller.installationProgress.doubleValue != 20 ||
                ![controller.heading.stringValue isEqual:@"Copying the AI runtime…"]) return 22;
            seenProgress(ZOInstallerCopyItemLabel(0xe9), 0xe9);
            spin(0.05);
            if (!controller.installationProgress.indeterminate ||
                ![controller.heading.stringValue isEqual:@"Checking the copied files…"]) return 23;
            stage(controller, 6);
            finish(controller, 0);
            return controller.installationProgress.hidden && [controller.install.title isEqual:@"Done"] ? 0 : 24;
        }
        if ([mode isEqual:@"stages"]) {
            ZOOfficialWindow *controller = window();
            line(@"ready", controller);
            controller = started(NO);
            if (!seenCancel.freshOnly || checks != 0) return 25;
            line(@"clicked", controller);
            for (NSNumber *code in @[@1, @2, @8, @3, @7, @4, @5, @6]) {
                stage(controller, code.unsignedCharValue);
                line([NSString stringWithFormat:@"stage-%@", code], controller);
            }
            checkRow = offer;
            finish(controller, 0);
            line(@"done", controller);
            printf("installs=%lu checks=%lu sent=%s\n", installs, checks, sent().UTF8String);
            return 0;
        }
        if ([mode isEqual:@"cancel"]) {
            // Before stage 5 one click cancels at once: one byte, no question; exit 3 offers Install.
            ZOOfficialWindow *controller = started(NO);
            stage(controller, 4);
            click(controller);
            printf("clicked sent=%s requested=%d\n", sent().UTF8String, seenCancel.requested);
            line(@"cancelling", controller);
            click(controller);
            printf("again sent=%s\n", sent().UTF8String);
            [seenCancel observe:40];
            stage(controller, 4);
            line(@"accepted", controller);
            checkRow = offer;
            finish(controller, 3);
            line(@"outcome", controller);
            printf("installs=%lu checks=%lu\n", installs, checks);
            return 0;
        }
        if ([mode isEqual:@"past-undo"]) {
            // From stage 5 the greyed Cancel sends nothing, there is no text, and the install finishes.
            ZOOfficialWindow *controller = started(NO);
            stage(controller, 5);
            line(@"past-undo", controller);
            click(controller);
            BOOL direct = [seenCancel requestCancel];
            printf("clicked sent=%s requested=%d direct=%d\n", sent().UTF8String, seenCancel.requested, direct);
            line(@"after-click", controller);
            stage(controller, 6);
            line(@"verifying", controller);
            checkRow = offer;
            finish(controller, 0);
            line(@"done", controller);
            printf("checks=%lu\n", checks);
            return 0;
        }
        if ([mode isEqual:@"race"]) {
            // A click before the window saw stage 5, read by nobody (the issuer had passed its last poll): the
            // install continues and finishes; the screen follows the stages and never says it was too late.
            ZOOfficialWindow *controller = started(NO);
            stage(controller, 4);
            click(controller);
            printf("clicked sent=%s\n", sent().UTF8String);
            stage(controller, 5);
            line(@"stage-5", controller);
            stage(controller, 6);
            finish(controller, 0);
            line(@"done", controller);
            return 0;
        }
        if ([mode isEqual:@"quit"]) {
            // Quit before stage 5 does what Cancel does; from stage 5, during Finish and Remove it is greyed and
            // does nothing, with no text; it comes back when the action ends.
            ZOOfficialWindow *controller = window();
            printf("idle quit=%s reply=%lu\n", quit(controller), [controller applicationShouldTerminate:NSApp]);
            controller = started(NO);
            stage(controller, 4);
            printf("before quit=%s\n", quit(controller));
            NSApplicationTerminateReply reply = [controller applicationShouldTerminate:NSApp];
            printf("quit-cancel reply=%lu sent=%s requested=%d\n", reply, sent().UTF8String, seenCancel.requested);
            line(@"cancelling", controller);
            reply = [controller applicationShouldTerminate:NSApp];
            printf("quit-again reply=%lu sent=%s\n", reply, sent().UTF8String);
            checkRow = offer;
            // Lead decision (206 Q1): a Quit-started Cancel then closes the installer; the button keeps it open.
            printf("quit-cancelled closed=%d\n", closesAfter(controller, 3));
            printf("quit-after reply=%lu\n", [controller applicationShouldTerminate:NSApp]);
            controller = started(NO);
            stage(controller, 4);
            click(controller);
            printf("button-cancelled closed=%d\n", closesAfter(controller, 3));
            line(@"button-cancelled", controller);
            controller = started(NO);
            stage(controller, 4);
            [controller applicationShouldTerminate:NSApp];
            stage(controller, 5);
            printf("quit-raced closed=%d\n", closesAfter(controller, 0));
            controller = started(NO);
            stage(controller, 4);
            [controller applicationShouldTerminate:NSApp];
            [seenCancel observe:40];
            checkRow = offer;
            printf("quit-unfinished closed=%d\n", closesAfter(controller, 76));
            line(@"quit-unfinished", controller);
            controller = started(NO);
            stage(controller, 5);
            reply = [controller applicationShouldTerminate:NSApp];
            printf("quit-past-undo quit=%s reply=%lu sent=%s requested=%d\n", quit(controller), reply,
                   sent().UTF8String, seenCancel.requested);
            line(@"past-undo", controller);
            stage(controller, 6);
            reply = [controller applicationShouldTerminate:NSApp];
            printf("quit-verifying quit=%s reply=%lu sent=%s\n", quit(controller), reply, sent().UTF8String);
            finish(controller, 0);
            printf("quit-done quit=%s reply=%lu\n", quit(controller), [controller applicationShouldTerminate:NSApp]);
            controller = started(YES);
            line(@"finishing", controller);
            printf("quit-finish reply=%lu\n", [controller applicationShouldTerminate:NSApp]);
            finishResult = YES;
            finish(controller, 0);
            printf("quit-finished quit=%s finishes=%lu\n", quit(controller), finishes);
            controller = window();
            controller.offered = YES;
            controller.removing = YES;
            controller.removeScope = scope;
            [controller remove:nil];
            dispatch_semaphore_wait(installReady, DISPATCH_TIME_FOREVER);
            spin(0.05);
            line(@"removing", controller);
            printf("quit-remove reply=%lu\n", [controller applicationShouldTerminate:NSApp]);
            removeResult = YES;
            checkRow = offer;
            finish(controller, 0);
            printf("quit-removed quit=%s removes=%lu\n", quit(controller), removes);
            return 0;
        }
        if ([mode isEqual:@"keep-data"]) {
            // Lead decision (206 review finding 1, Owner L299): the "Your data is kept." install reads no Cancel and
            // sends no stages, so Cancel and Quit are greyed for the whole install, with no text, like Finish.
            if (pipeEnds[0] >= 0) { close(pipeEnds[0]); close(pipeEnds[1]); }
            if (pipe(pipeEnds) != 0) exit(3);
            fcntl(pipeEnds[0], F_SETFL, O_NONBLOCK);
            ZOOfficialWindow *controller = window();
            checkRow = ZOInstallerPublicCheckDisplay([@"{\"protocol\":1,\"state\":\"check-install-keep-data\"}\n"
                dataUsingEncoding:NSASCIIStringEncoding], 0);
            [controller check:nil];
            settle(controller);
            line(@"offered", controller);
            [controller install:nil];
            dispatch_semaphore_wait(installReady, DISPATCH_TIME_FOREVER);
            spin(0.05);
            line(@"installing", controller);
            click(controller);
            NSApplicationTerminateReply reply = [controller applicationShouldTerminate:NSApp];
            if (seenCancel.freshOnly) return 26;
            printf("keep-data click+quit reply=%lu sent=%s transport=%d\n", reply, sent().UTF8String, seenCancel != nil);
            line(@"still-installing", controller);
            checkRow = installed;
            finish(controller, 0);
            line(@"done", controller);
            printf("keep-data installs=%lu\n", installs);
            return 0;
        }
        if ([mode isEqual:@"retry"]) {
            // A declined Fresh approval offers Try Again directly. Finish and Remove still check their recovery state.
            struct { NSString *name; BOOL finishing; int status; NSDictionary *row; } rows[] = {
                {@"declined", NO, 3, offer}, {@"declined-other", NO, 3, fenced}, {@"refused", NO, 76, offer},
                {@"refused-installed", NO, 76, installed}, {@"unknown", NO, -1, offer},
                {@"finish-refused", YES, 0, finishRow}, {@"finish-other", YES, 0, offer}};
            for (size_t index = 0; index < sizeof rows / sizeof rows[0]; ++index) {
                NSUInteger before = checks;
                finishResult = NO;
                ZOOfficialWindow *controller = started(rows[index].finishing);
                checkRow = rows[index].row;
                finish(controller, rows[index].status);
                line(rows[index].name, controller);
                printf("checks=%lu\n", checks - before);
            }
            ZOOfficialWindow *controller = started(NO);
            checkRow = offer;
            finish(controller, 3);
            NSUInteger before = installs;
            [NSApp sendAction:controller.install.action to:controller.install.target from:controller.install];
            dispatch_semaphore_wait(installReady, DISPATCH_TIME_FOREVER);
            spin(0.05);
            line(@"try-again", controller);
            printf("installs=%lu\n", installs - before);
            finish(controller, 0);
            for (NSDictionary *after in @[removeRow, offer]) {
                controller = window();
                controller.offered = YES;
                controller.removing = YES;
                controller.removeScope = scope;
                [controller remove:nil];
                dispatch_semaphore_wait(installReady, DISPATCH_TIME_FOREVER);
                removeResult = NO;
                checkRow = after;
                before = checks;
                finish(controller, 0);
                line(after == removeRow ? @"remove-refused" : @"remove-other", controller);
                printf("checks=%lu\n", checks - before);
            }
            return 0;
        }
        if ([mode isEqual:@"check-required"]) {
            ZOOfficialWindow *controller = started(NO);
            checkRow = finishRow;
            finish(controller, 9);
            line(@"refused", controller);
            printf("checks=%lu\n", checks);
            [controller check:nil];
            settle(controller);
            line(@"checked", controller);
            printf("checks=%lu\n", checks);
            return 0;
        }
        if ([mode isEqual:@"outcomes"]) {
            // Each exit status with and without a Cancel, and Check rows that do not offer the expected action.
            NSArray *rows = @[@[@0, @NO, @NO, offer], @[@0, @YES, @NO, offer], @[@3, @YES, @YES, offer],
                              @[@3, @YES, @YES, fenced], @[@6, @NO, @NO, finishRow], @[@6, @NO, @NO, offer],
                              @[@76, @YES, @YES, offer]];
            for (NSArray *row in rows) {
                ZOOfficialWindow *controller = started(NO);
                NSUInteger before = checks;
                if ([row[1] boolValue]) click(controller);
                if ([row[2] boolValue]) [seenCancel observe:40];
                checkRow = row[3];
                finish(controller, [row[0] intValue]);
                line([NSString stringWithFormat:@"status-%@-%@-%@", row[0], [row[1] boolValue] ? @"cancel" : @"plain",
                      [row[3][@"action"] ?: @"none" description]], controller);
                printf("checks=%lu\n", checks - before);
            }
            return 0;
        }
        if ([mode isEqual:@"withheld"]) {
            // A Cancel before the frame: the runner never sends it, and the outcome is "cancelled".
            sendFrame = NO;
            if (pipe(pipeEnds) != 0) return 3;
            fcntl(pipeEnds[0], F_SETFL, O_NONBLOCK);
            ZOOfficialWindow *controller = window();
            controller.offered = YES;
            installStatus = 3;
            [controller install:nil];
            line(@"before-frame", controller);
            [NSApp sendAction:controller.stop.action to:controller.stop.target from:controller.stop];
            printf("withheld requested=%d\n", controller.installCancel.requested);
            checkRow = offer;
            dispatch_semaphore_signal(installGate);
            settle(controller);
            settle(controller);
            line(@"outcome", controller);
            return 0;
        }
        if ([mode isEqual:@"menu"]) {
            // The app menu has one Quit item with Command-Q, validated by the window.
            ZOOfficialWindow *controller = window();
            NSMenuItem *item = controller.quitItem;
            printf("title=%s key=%s modifiers=%lu target=%d action=%s in-menu=%d\n", item.title.UTF8String,
                   item.keyEquivalent.UTF8String, (unsigned long)item.keyEquivalentModifierMask,
                   item.target == controller, NSStringFromSelector(item.action).UTF8String,
                   [NSApp.mainMenu.itemArray.firstObject.submenu.itemArray containsObject:item]);
            return 0;
        }
    }
    return 2;
}
