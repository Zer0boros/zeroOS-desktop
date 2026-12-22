#import <AppKit/AppKit.h>
#include <fcntl.h>
#ifndef INSTALLER_FRESH
#define INSTALLER_FRESH 0
#endif

// The worker is the same sealed issuer executable. The window supplies only an
// action and the short-lived offer returned by that worker. It never accepts paths.
@interface ZOFinderWindow : NSObject <NSApplicationDelegate>
@property(strong) NSWindow *window;
@property(strong) NSTextField *heading;
@property(strong) NSTextView *detail;
@property(strong) NSButton *primary;
@property(strong) NSButton *check;
@property(strong) NSButton *cancel;
@property(strong) NSFileHandle *cancelInput;
@property(strong) NSAlert *cancelAlert;
@property BOOL cancelSent;
@property BOOL cancelAccepted;
@property BOOL cancelClosed;
@property(strong) NSProgressIndicator *progress;
@property(strong) NSTextField *elapsed;
@property(strong) NSTimer *clock;
@property NSTimeInterval started;
@property(copy) NSString *action;
@property(copy) NSString *token;
@property BOOL working;
@end

@implementation ZOFinderWindow
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSURL *iconURL = [NSBundle.mainBundle URLForResource:@"zeroOS-icon" withExtension:@"svg"];
    NSImage *icon = iconURL ? [[NSImage alloc] initWithContentsOfURL:iconURL] : nil;
    if (icon) NSApp.applicationIconImage = icon;
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,550,280)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.releasedWhenClosed = NO;
    self.window.title = INSTALLER_FRESH ? @"Install zeroOS" : @"zeroOS Update";
    NSView *view = self.window.contentView;
    self.heading = [NSTextField wrappingLabelWithString:@""];
    self.heading.font = [NSFont boldSystemFontOfSize:21];
    NSScrollView *details = [NSScrollView new];
    details.drawsBackground = NO;
    details.hasVerticalScroller = YES;
    details.autohidesScrollers = YES;
    self.detail = [[NSTextView alloc] initWithFrame:NSMakeRect(0,0,498,140)];
    self.detail.editable = NO;
    self.detail.drawsBackground = NO;
    self.detail.textContainer.lineFragmentPadding = 0;
    self.detail.font = [NSFont systemFontOfSize:14];
    self.detail.textColor = NSColor.labelColor;
    self.detail.autoresizingMask = NSViewWidthSizable;
    self.detail.verticallyResizable = YES;
    self.detail.textContainer.widthTracksTextView = YES;
    details.documentView = self.detail;
    self.progress = [NSProgressIndicator new];
    self.progress.indeterminate = NO;
    self.progress.style = NSProgressIndicatorStyleBar;
    [self.progress setAccessibilityLabel:INSTALLER_FRESH ? @"Installation progress" : @"Update progress"];
    self.elapsed = [NSTextField labelWithString:@""];
    self.elapsed.textColor = NSColor.secondaryLabelColor;
    self.primary = [NSButton buttonWithTitle:@"Update" target:self action:@selector(performPrimary:)];
    self.check = [NSButton buttonWithTitle:@"Check again" target:self action:@selector(checkAgain:)];
    NSButton *close = [NSButton buttonWithTitle:@"Close" target:self action:@selector(closeWindow:)];
    self.cancel = [NSButton buttonWithTitle:@"Cancel update" target:self action:@selector(confirmCancel:)];
    self.cancel.hidden = YES;
    NSStackView *buttons = [NSStackView stackViewWithViews:@[self.check,self.primary,self.cancel,close]];
    buttons.spacing = 8;
    for (NSView *child in @[self.heading,details,self.progress,self.elapsed,buttons]) {
        child.translatesAutoresizingMaskIntoConstraints = NO;
        [view addSubview:child];
    }
    [NSLayoutConstraint activateConstraints:@[
        [self.heading.topAnchor constraintEqualToAnchor:view.topAnchor constant:26],
        [self.heading.leadingAnchor constraintEqualToAnchor:view.leadingAnchor constant:26],
        [self.heading.trailingAnchor constraintEqualToAnchor:view.trailingAnchor constant:-26],
        [details.topAnchor constraintEqualToAnchor:self.heading.bottomAnchor constant:12],
        [details.leadingAnchor constraintEqualToAnchor:self.heading.leadingAnchor],
        [details.trailingAnchor constraintEqualToAnchor:self.heading.trailingAnchor],
        [self.progress.topAnchor constraintEqualToAnchor:details.bottomAnchor constant:8],
        [self.progress.leadingAnchor constraintEqualToAnchor:self.heading.leadingAnchor],
        [self.progress.trailingAnchor constraintEqualToAnchor:self.heading.trailingAnchor],
        [self.elapsed.leadingAnchor constraintEqualToAnchor:self.heading.leadingAnchor],
        [self.elapsed.centerYAnchor constraintEqualToAnchor:buttons.centerYAnchor],
        [buttons.topAnchor constraintEqualToAnchor:self.progress.bottomAnchor constant:12],
        [buttons.bottomAnchor constraintEqualToAnchor:view.bottomAnchor constant:-20],
        [buttons.trailingAnchor constraintEqualToAnchor:self.heading.trailingAnchor]
    ]];
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self run:@"check" token:@""];
}

- (void)closeWindow:(id)sender { [self.window close]; }
- (void)checkAgain:(id)sender { [self run:@"check" token:@""]; }
- (void)performPrimary:(id)sender { [self run:self.action token:self.token]; }
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }

- (void)confirmCancel:(id)sender {
    if (!self.cancelInput || self.cancelSent || self.cancelClosed || self.cancelAlert) return;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Are you sure you want to cancel this update?";
    alert.informativeText = @"The current step must finish first. Restoring the previous version can take a few minutes.";
    [alert addButtonWithTitle:@"Keep updating"];
    [alert addButtonWithTitle:@"Cancel update"];
    self.cancelAlert = alert;
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse response) {
        self.cancelAlert = nil;
        if (response != NSAlertSecondButtonReturn || !self.cancelInput || self.cancelClosed) return;
        const unsigned char cancel = 1;
        if ([self.cancelInput writeData:[NSData dataWithBytes:&cancel length:1] error:nil]) {
            self.cancelSent = YES;
            self.cancel.enabled = NO;
            self.detail.string = @"Cancellation requested. The current step needs to finish first. If macOS is asking for approval, use Cancel on that prompt.";
        }
    }];
}

- (void)closeCancellation {
    self.cancel.enabled = NO;
    self.cancelClosed = YES;
    if (self.cancelAlert) [self.window endSheet:self.cancelAlert.window returnCode:NSModalResponseAbort];
}

- (void)run:(NSString *)action token:(NSString *)token {
    NSArray *actions = INSTALLER_FRESH ? @[@"check",@"install"] : @[@"check",@"update",@"open"];
    if (self.working || ![actions containsObject:action]) return;
    self.working = YES;
    self.cancelSent = self.cancelAccepted = self.cancelClosed = NO;
    self.primary.hidden = YES;
    self.check.hidden = YES;
    self.action = nil;
    self.token = nil;
    BOOL updating = [action isEqualToString:@"update"], installing = [action isEqualToString:@"install"];
    NSArray *forward = @[@"approved",@"space-checked",@"stopping",@"old-stopped",@"quiet-verified",
        @"checkpoint-pending",@"checkpointed",@"apps-swapping",@"apps-swapped",@"migrated",
        @"maintenance-armed",@"maintenance-entered",@"checks-passed",@"doors-opening",@"doors-open",@"committed"];
    NSArray *reverse = @[@"rollback-started",@"data-restored",@"apps-restored",@"old-verified",@"rolled-back"];
    NSUInteger lastFrame = INSTALLER_FRESH ? (installing ? 6 : 3) : (updating ? 7 : 4);
    self.heading.stringValue = installing ? @"Installing zeroOS" : updating ? @"Updating zeroOS" : @"Checking the installation";
    self.progress.hidden = self.elapsed.hidden = NO;
    self.progress.maxValue = updating ? 6 + forward.count + 1 : lastFrame + 1;
    self.progress.doubleValue = 0;
    self.detail.string = installing
        ? @"Preparing your new workspace, then installing and checking zeroOS and ZER0. Keep this window open until Setup finishes."
        : INSTALLER_FRESH ? @"Verifying this installer and checking that the normal installation destinations are empty."
        : @"Checking the downloaded update. This can take several minutes.";
    self.started = NSProcessInfo.processInfo.systemUptime;
    self.elapsed.stringValue = @"Elapsed 0:00";
    self.clock = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer) {
        NSInteger seconds = (NSInteger)(NSProcessInfo.processInfo.systemUptime - self.started);
        self.elapsed.stringValue = [NSString stringWithFormat:@"Elapsed %ld:%02ld", (long)(seconds / 60), (long)(seconds % 60)];
    }];
    NSURL *binary = NSBundle.mainBundle.executableURL;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        NSTask *task = [NSTask new];
        task.executableURL = binary;
        task.arguments = @[[@"--finder-" stringByAppendingString:action]];
        task.environment = @{@"PATH":@"/usr/bin:/bin", @"LC_ALL":@"C"};
        NSPipe *output = [NSPipe pipe], *input = [NSPipe pipe];
        task.standardOutput = output;
        task.standardError = [NSFileHandle fileHandleWithNullDevice];
        task.standardInput = input;
        NSDictionary *result = nil;
        if ([task launchAndReturnError:nil]) {
            NSString *request = updating
                ? [NSString stringWithFormat:@"zeroos-update/1 %@\n", token]
                : [@"progress\n" stringByAppendingString:token];
            NSData *offer = [request dataUsingEncoding:NSASCIIStringEncoding];
            NSFileHandle *inputWriter = input.fileHandleForWriting;
            BOOL cancelPipeReady = updating && fcntl(inputWriter.fileDescriptor, F_SETNOSIGPIPE, 1) == 0;
            BOOL sentOffer = offer.length && [inputWriter writeData:offer error:nil];
            if (cancelPipeReady && sentOffer) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    self.cancelInput = inputWriter;
                    self.cancel.hidden = NO;
                    self.cancel.enabled = YES;
                });
            } else {
                [inputWriter closeAndReturnError:nil];
            }
            // Progress frames precede the final JSON. Never derive actions from progress.
            NSArray *labels = INSTALLER_FRESH
                ? @[@"Checking the installer's signature.", @"Verifying the apps and release files.",
                    @"Checking this computer and its installation destinations.", @"Setting up a new workspace.",
                    @"Installing zeroOS and ZER0.", @"Verifying the installed apps."]
                : @[@"Verifying the new package.", @"Verifying the previous package.",
                @"Checking previous update results.", @"Checking the installed apps and update requirements.",
                @"Verifying the files for installation.", @"Applying the update. macOS may ask for approval.",
                @"Verifying the installed result."];
            NSMutableData *data = [NSMutableData data];
            BOOL oversized = NO;
            NSMutableData *frame = [NSMutableData data];
            NSUInteger progressCursor = 0, reverseCursor = 0, lastStage = 0;
            BOOL aborted = NO, accepted = NO, closed = NO, badFrame = NO, newerVersion = NO;
            for (;;) {
                NSData *chunk = output.fileHandleForReading.availableData;
                if (!chunk.length) break;
                const unsigned char *bytes = chunk.bytes;
                NSUInteger offset = 0;
                while (!oversized && !data.length && offset < chunk.length) {
                    if (updating && (frame.length || bytes[offset] == 0)) {
                        const unsigned char byte = bytes[offset++];
                        [frame appendBytes:&byte length:1];
                        if (frame.length > 128) {
                            badFrame = oversized = YES;
                            break;
                        }
                        if (byte != '\n') continue;
                        NSString *line = [[NSString alloc] initWithBytes:(const unsigned char *)frame.bytes + 1
                            length:frame.length - 2 encoding:NSASCIIStringEncoding];
                        [frame setLength:0];
                        NSArray<NSString *> *fields = [line componentsSeparatedByString:@" "];
                        if (fields.count != 3 || ![fields[0] isEqualToString:@"zeroos-update/1"]) {
                            newerVersion |= [fields.firstObject hasPrefix:@"zeroos-update/"] &&
                                ![fields.firstObject isEqualToString:@"zeroos-update/1"];
                            badFrame = YES;
                            continue;
                        }
                        if (badFrame || lastStage != 6) {
                            badFrame = YES;
                            continue;
                        }
                        NSString *value = fields[2];
                        if ([fields[1] isEqualToString:@"event"]) {
                            if ([value isEqualToString:@"cancel-closed"] && !closed && !accepted &&
                                    progressCursor == 14 && reverseCursor == 0) {
                                closed = YES;
                                dispatch_async(dispatch_get_main_queue(), ^{
                                    [self closeCancellation];
                                    self.detail.string = self.cancelSent
                                        ? @"Cancellation arrived too late. Finishing the update." : @"Finishing the update.";
                                });
                            } else if ([value isEqualToString:@"cancel-accepted"] && !closed && !accepted &&
                                       (aborted || reverseCursor == 1)) {
                                accepted = YES;
                                dispatch_async(dispatch_get_main_queue(), ^{
                                    self.cancelAccepted = YES;
                                    self.cancel.enabled = NO;
                                    self.detail.string = aborted
                                        ? @"Cancellation accepted. Checking the result." : @"Restoring the previous version.";
                                });
                            } else {
                                badFrame = YES;
                            }
                            continue;
                        }
                        if (![fields[1] isEqualToString:@"stage"]) {
                            badFrame = YES;
                            continue;
                        }
                        if (!aborted && !reverseCursor && progressCursor < forward.count &&
                                [value isEqualToString:forward[progressCursor]]) {
                            progressCursor++;
                        } else if (!aborted && !reverseCursor && progressCursor > 0 && progressCursor <= 6 &&
                                   [value isEqualToString:@"aborted"]) {
                            aborted = YES;
                        } else if (!aborted && progressCursor >= 7 && progressCursor <= 14 &&
                                   reverseCursor < reverse.count && [value isEqualToString:reverse[reverseCursor]]) {
                            reverseCursor++;
                        } else {
                            badFrame = YES;
                        }
                        if (badFrame) continue;
                        NSUInteger current = progressCursor, rollback = reverseCursor;
                        BOOL restoring = rollback != 0;
                        dispatch_async(dispatch_get_main_queue(), ^{
                            self.progress.maxValue = 6 + (restoring ? current + reverse.count : forward.count) + 1;
                            self.progress.doubleValue = 6 + current + rollback;
                            if (self.cancelSent && !self.cancelAccepted && !self.cancelClosed) return;
                            if (restoring) self.detail.string = @"Restoring the previous version.";
                            else if (current >= 14) self.detail.string = @"Finishing the update.";
                            else if (current >= 8) self.detail.string = @"Installing and verifying the updated apps.";
                            else if (current >= 5) self.detail.string = @"Preparing the rollback checkpoint.";
                            else self.detail.string = @"Preparing the update.";
                        });
                        continue;
                    }
                    if (bytes[offset] != lastStage + 1 || bytes[offset] > lastFrame) break;
                    NSUInteger stage = bytes[offset++];
                    lastStage = stage;
                    NSUInteger visibleStage = updating && stage == 7 && progressCursor ? 6 + progressCursor : stage;
                    dispatch_async(dispatch_get_main_queue(), ^{
                        self.progress.doubleValue = visibleStage;
                        self.detail.string = labels[stage - 1];
                    });
                }
                NSUInteger remaining = chunk.length - offset;
                if (remaining > 16384 - data.length) oversized = YES;
                if (!oversized && remaining) [data appendBytes:bytes + offset length:remaining];
            }
            [task waitUntilExit];
            if (newerVersion) {
                result = @{@"title":@"Update progress format unavailable",
                    @"detail":@"This installer can't read this update's progress format. Check again with the matching installer."};
            } else if (task.terminationStatus==0 && !oversized && !badFrame && !frame.length && data.length) {
                result = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            }
        }
        dispatch_async(dispatch_get_main_queue(), ^{ [self show:result]; });
    });
}

- (void)show:(NSDictionary *)row {
    self.working = NO;
    BOOL cancelWasClosed = self.cancelClosed;
    [self closeCancellation];
    [self.cancelInput closeAndReturnError:nil];
    self.cancelInput = nil;
    self.cancel.hidden = YES;
    [self.clock invalidate];
    self.clock = nil;
    self.progress.hidden = self.elapsed.hidden = YES;
    if (![row isKindOfClass:NSDictionary.class] || ![row[@"title"] isKindOfClass:NSString.class] ||
        ![row[@"detail"] isKindOfClass:NSString.class]) {
        self.heading.stringValue = @"The installer could not confirm its result";
        self.detail.string = INSTALLER_FRESH
            ? @"Keep zeroOS closed and check again. Use the complete installer prepared for this computer account."
            : @"Keep zeroOS closed and check again. Use the complete update folder prepared for this computer.";
        self.check.hidden = NO;
        return;
    }
    NSDictionary *copy = row;
    if (self.cancelSent && self.cancelAccepted && [row[@"cancelled"] isKindOfClass:NSDictionary.class]) {
        NSDictionary *cancelled = row[@"cancelled"];
        if ([cancelled[@"title"] isKindOfClass:NSString.class] && [cancelled[@"detail"] isKindOfClass:NSString.class])
            copy = cancelled;
    }
    self.heading.stringValue = copy[@"title"];
    NSString *detail = copy[@"detail"];
    if (self.cancelSent && !self.cancelAccepted && (cancelWasClosed || [row[@"state"] isEqual:@"installed"]))
        detail = [@"Cancellation arrived too late. " stringByAppendingString:detail];
    NSString *receipt = row[@"receipt"];
    self.detail.string = [receipt isKindOfClass:NSString.class]
        ? [NSString stringWithFormat:@"%@\n\nReceipt %@",detail,receipt] : detail;
    self.action = row[@"action"];
    self.token = row[@"token"];
    BOOL update = [self.action isEqualToString:@"update"], open = [self.action isEqualToString:@"open"];
    BOOL install = [self.action isEqualToString:@"install"];
    self.primary.hidden = !(INSTALLER_FRESH ? install : (update || open)) || ![self.token isKindOfClass:NSString.class];
    self.primary.title = install ? @"Install" : open ? @"Open zeroOS" : @"Update";
    self.check.hidden = [row[@"state"] isEqualToString:@"opened"];
}
@end

int runInstallerFinder(void) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        ZOFinderWindow *controller = [ZOFinderWindow new];
        app.delegate = controller;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [app run];
        // AppKit's delegate reference is weak. Keep it alive through the event loop.
        (void)controller.window;
        return 0;
    }
}
