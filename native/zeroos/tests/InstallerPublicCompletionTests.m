#define main installerMain
#import "../InstallerPublicOuter.m"
#undef main

static BOOL succeeds;
static NSUInteger checks, installs, finishes;

NSDictionary<NSString *, NSString *> *ZOOfficialFinderCheck(ZOInstallerProgress progress) {
    ++checks;
    return ZOInstallerInstalledDisplay();
}

BOOL ZOOfficialFinderInstall(ZOInstallerProgress progress) {
    ++installs;
    return succeeds;
}

// F6: the window's Install runs with its Cancel byte; 0 installed, 76 refused.
int ZOOfficialFinderInstallWithCancel(ZOInstallerProgress progress, ZOInstallerInstallCancel *cancel) {
    ++installs;
    return succeeds ? 0 : 76;
}

BOOL ZOOfficialFinderFinish(ZOInstallerProgress progress) {
    ++finishes;
    return succeeds;
}

// Gate 2026-12-07-205-installer-remove §4.5, §7: Remove, then Check again; a failure shows the plain outcome.
static NSUInteger removes;
static NSString *removedScope;
BOOL ZOOfficialFinderRemove(NSString *scope, ZOInstallerProgress progress) {
    ++removes;
    removedScope = scope;
    return succeeds;
}

// 205 S3 B4b: the Update view has its own headless test (InstallerPublicUpdateWindowTests.m); never reached here.
static NSUInteger updates;
NSDictionary<NSString *, NSString *> *ZOOfficialFinderUpdate(ZOInstallerProgress progress, ZOInstallerUpdateCancel *cancel) {
    ++updates;
    return ZOInstallerUpdateResultDisplay(nil, -1, NO);
}

int main(void) {
    @autoreleasepool {
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSArray *modes = @[@"install", @"finish", @"refuse"];
        for (NSString *mode in modes) {
            succeeds = ![mode isEqualToString:@"refuse"];
            ZOOfficialWindow *controller = [ZOOfficialWindow new];
            controller.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,500,186)
                styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
            controller.window.releasedWhenClosed = NO;
            controller.heading = [NSTextField labelWithString:@""];
            controller.detail = [NSTextField labelWithString:@""];
            controller.install = [NSButton buttonWithTitle:@"Install" target:controller action:@selector(install:)];
            controller.check = [NSButton buttonWithTitle:@"Check" target:controller action:@selector(check:)];
            controller.offered = YES;
            controller.finishing = [mode isEqualToString:@"finish"];
            [controller install:nil];
            NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2];
            while (controller.working && deadline.timeIntervalSinceNow > 0) {
                [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            }
            if (!succeeds) {
                // A failed Fresh attempt leaves Check enabled and waits for an explicit click.
                if (controller.working || checks != 0 || !controller.check.enabled || !controller.install.hidden ||
                    ![controller.heading.stringValue containsString:@"Click Check"]) return 2;
                [controller check:nil];
                deadline = [NSDate dateWithTimeIntervalSinceNow:2];
                while (controller.working && deadline.timeIntervalSinceNow > 0) {
                    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
                }
                if (controller.working || checks != 1 || !controller.install.hidden ||
                    ![controller.heading.stringValue isEqualToString:ZOInstallerInstalledDisplay()[@"title"]]) return 2;
                checks = 0;
                [controller.window close];
                continue;
            }
            if (controller.working || checks != 0) return 1;
            if (!controller.check.hidden || controller.install.hidden || !controller.install.enabled ||
                ![controller.install.title isEqualToString:@"Done"] ||
                ![controller.heading.stringValue isEqualToString:ZOInstallerInstalledDisplay()[@"title"]]) return 3;
            __block BOOL closed = NO;
            id observer = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification
                object:controller.window queue:nil usingBlock:^(NSNotification *notification){closed = YES;}];
            BOOL sent = [NSApp sendAction:controller.install.action to:controller.install.target from:controller.install];
            [NSNotificationCenter.defaultCenter removeObserver:observer];
            if (!sent || !closed || checks != 0) return 4;
        }
        if (installs != 2 || finishes != 1 || updates != 0 || removes != 0) return 5;
        NSString *scope = [@"" stringByPaddingToLength:64 withString:@"0123456789abcdef" startingAtIndex:0];
        for (NSString *mode in @[@"removed", @"not-removed"]) {
            succeeds = [mode isEqualToString:@"removed"];
            NSUInteger checksBefore = checks;
            ZOOfficialWindow *controller = [ZOOfficialWindow new];
            controller.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,500,186)
                styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
            controller.window.releasedWhenClosed = NO;
            controller.heading = [NSTextField labelWithString:@""];
            controller.detail = [NSTextField labelWithString:@""];
            controller.install = [NSButton buttonWithTitle:@"Remove" target:controller action:@selector(remove:)];
            controller.check = [NSButton buttonWithTitle:@"Check" target:controller action:@selector(check:)];
            controller.offered = YES;
            controller.removing = YES;
            controller.removeScope = scope;
            [controller install:nil];  // Install never runs for a Remove offer.
            if (installs != 2 || controller.working) return 6;
            [controller remove:nil];
            if (![controller.heading.stringValue isEqualToString:@"Removing…"]) return 7;
            NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2];
            while ((controller.working || checks == checksBefore) && deadline.timeIntervalSinceNow > 0) {
                [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            }
            while (controller.working && deadline.timeIntervalSinceNow > 0) {
                [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            }
            if (controller.working || ![removedScope isEqualToString:scope]) return 8;
            if (succeeds) {
                // Step 5: the window runs Check again and shows its result.
                if (checks != checksBefore + 1 ||
                    ![controller.heading.stringValue isEqualToString:ZOInstallerInstalledDisplay()[@"title"]]) return 9;
            } else if (checks != checksBefore + 1 || !controller.check.enabled || !controller.install.hidden
                       || ![controller.heading.stringValue isEqualToString:ZOInstallerInstalledDisplay()[@"title"]]
                       || controller.detail.stringValue.length) {
                // 206: a Remove that did not finish runs Check; this Check offers no Remove, so its row is shown.
                return 10;
            }
            [controller.window close];
        }
        return removes == 2 ? 0 : 11;
    }
}
