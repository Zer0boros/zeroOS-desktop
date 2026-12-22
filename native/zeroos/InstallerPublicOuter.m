#import <AppKit/AppKit.h>
#import "InstallerPublicCheck.h"
#import "InstallerPublicPresenter.h"

@interface ZOOfficialWindow : NSObject <NSApplicationDelegate, NSMenuItemValidation>
@property(strong) NSWindow *window;
@property(strong) NSTextField *heading;
@property(strong) NSTextField *detail;
@property(strong) NSProgressIndicator *installationProgress;
@property(strong) NSButton *check;
@property(strong) NSButton *install;
@property BOOL working;
@property BOOL installing;
@property BOOL offered;
@property BOOL finishing;
@property NSUInteger actionSequence;
// 205 S3 B4b: the Update offer, its Cancel button and the Cancel byte of the running Update.
@property(strong) NSButton *stop;
@property BOOL updating;
@property(strong) ZOInstallerUpdateCancel *updateCancel;
// Gate 2026-12-07-205-installer-remove §4.5, §7: the Remove offer and the exact scope its Check row carried.
@property BOOL removing;
@property(copy) NSString *removeScope;
// F6 (gate 2026-12-07-205-install-cancel §4.4, §7): the running Install's one Cancel byte, and a running Finish.
@property(strong) ZOInstallerInstallCancel *installCancel;
@property BOOL finishRunning;
// 206 (Owner L301): the app menu's Quit, greyed out while Cancel is.
@property(strong) NSMenuItem *quitItem;
// Lead decision (206 Q1): a Quit before stage 5 cancels, then closes the installer when the install has stopped.
@property BOOL quitAfterCancel;
// 206 review finding 1 (lead, Owner L299): the offered Install cannot be cancelled ("Your data is kept.").
@property BOOL installUncancellable;
- (void)buildWindow;
- (void)buildMenu;
- (void)check:(id)sender;
- (void)update:(id)sender;
- (void)remove:(id)sender;
- (void)cancelUpdate:(id)sender;
- (BOOL)confirmUpdate;
- (BOOL)confirmCancel;
- (void)cancelInstall:(id)sender;
@end

// The Update view (switched off in 206, unchanged) keeps its own line.
static NSString *const ZOFinishingSafely = @"It is too late to cancel. The update is finishing safely.";

@implementation ZOOfficialWindow
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    [self buildMenu];
    [self buildWindow];
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}
- (void)buildMenu {
    // 206 (Owner L301): one app menu with Quit (Command-Q); validateMenuItem: greys it out while Cancel is.
    NSMenu *bar = [NSMenu new];
    NSMenuItem *app = [NSMenuItem new];
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Install zeroOS"];
    self.quitItem = [[NSMenuItem alloc] initWithTitle:@"Quit Install zeroOS" action:@selector(quit:) keyEquivalent:@"q"];
    self.quitItem.target = self;
    [menu addItem:self.quitItem];
    app.submenu = menu;
    [bar addItem:app];
    NSApp.mainMenu = bar;
}
- (void)buildWindow {
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,500,206)
        styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    self.window.releasedWhenClosed = NO;
    self.window.title = @"Install zeroOS";
    // 206 (L291 e): the title is the whole message; it may wrap to three lines.
    self.heading = [NSTextField wrappingLabelWithString:@"Install zeroOS"];
    self.heading.font = [NSFont boldSystemFontOfSize:20];
    self.heading.frame = NSMakeRect(24,104,452,82);
    // Only the Update view (switched off in 206) still writes a detail line.
    self.detail = [NSTextField wrappingLabelWithString:@""];
    self.detail.frame = NSMakeRect(24,62,452,40);
    self.installationProgress = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(24,52,452,8)];
    self.installationProgress.style = NSProgressIndicatorStyleBar;
    self.installationProgress.maxValue = 100;
    self.installationProgress.hidden = YES;
    self.check = [NSButton buttonWithTitle:@"Check" target:self action:@selector(check:)];
    self.install = [NSButton buttonWithTitle:@"Install" target:self action:@selector(install:)];
    self.check.frame = NSMakeRect(286,18,90,32);
    self.install.frame = NSMakeRect(384,18,92,32);
    self.offered = YES;
    // The running Update's Cancel takes the place of the hidden action button.
    self.stop = [NSButton buttonWithTitle:@"Cancel" target:self action:@selector(cancelUpdate:)];
    self.stop.frame = self.install.frame;
    self.stop.hidden = YES;
    for (NSView *view in @[self.heading,self.detail,self.installationProgress,self.check,self.install,self.stop]) [self.window.contentView addSubview:view];
    NSDictionary *unsupported = ZOInstallerUnsupportedHostDisplay(NSProcessInfo.processInfo.operatingSystemVersion);
    if (unsupported) {
        [self show:unsupported];
        self.offered = NO;
        self.install.hidden = YES;
    }
}
- (void)busy:(NSString *)heading {
    ++self.actionSequence;
    self.working = YES;
    self.offered = NO;
    self.check.enabled = NO;
    self.install.hidden = YES;
    self.heading.stringValue = heading;
    self.detail.stringValue = @"";
    [self.installationProgress stopAnimation:nil];
    self.installationProgress.hidden = YES;
    [self.window standardWindowButton:NSWindowCloseButton].enabled = !self.installing;
    [self refreshCancel];
}
- (ZOInstallerProgress)progressForAction {
    NSUInteger action = self.actionSequence;
    return ^(NSString *stage, uint8_t event){
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.working || self.actionSequence != action) return;
            if (self.installing && !self.installationProgress.hidden) {
                NSInteger percent = ZOInstallerCopyProgressPercent(event);
                if (event == 0xe5 || percent > 0) {
                    [self.installationProgress stopAnimation:nil];
                    self.installationProgress.indeterminate = NO;
                    self.installationProgress.doubleValue = percent;
                } else if (event == 0xe9 || event == 6) {
                    self.installationProgress.indeterminate = YES;
                    [self.installationProgress startAnimation:nil];
                }
            }
            // An Update stage byte without a line (finishing safely) changes only the Cancel state.
            if (stage) {
                self.heading.stringValue = stage;
                self.detail.stringValue = @"";
            }
            [self refreshCancel];
        });
    };
}
- (void)check:(id)sender {
    [self checkShowing:nil];
}
- (void)show:(NSDictionary *)row {
    self.heading.stringValue = row[@"title"] ?: @"";
    self.detail.stringValue = row[@"detail"] ?: @"";
}
// F6 §4.4, 206 §10: after an outcome that names an expected action, Check runs and the outcome title is shown only
// when Check offers that action; otherwise the Check row is shown. Never claims more than Check. A "retry" outcome
// labels the offered action Try Again (Owner L299: a dismissed or failed approval prompt gets a Try Again).
- (void)checkShowing:(NSDictionary *)outcome {
    if (self.working) return;
    [self busy:@"Checking this installation…"];
    ZOInstallerProgress progress = [self progressForAction];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        NSDictionary *row = ZOOfficialFinderCheck(progress);
        dispatch_async(dispatch_get_main_queue(), ^{
            [self show:row];
            // The one action button offers Install, Finish for an interrupted installation, or Update (B4b)
            // for an available or interrupted update.
            self.finishing = [row[@"action"] isEqual:@"finish"];
            self.installUncancellable = [row[@"action"] isEqual:@"install"] && [row[@"cancel"] isEqual:@"none"];
            self.updating = [row[@"action"] isEqual:@"update"];
            self.removing = [row[@"action"] isEqual:@"remove"];
            self.removeScope = self.removing ? row[@"scope"] : nil;
            self.offered = self.finishing || self.updating || self.removing || [row[@"action"] isEqual:@"install"];
            self.install.title = self.updating ? @"Update" : self.finishing ? @"Finish" : self.removing ? @"Remove"
                               : @"Install";
            self.install.action = self.updating ? @selector(update:) : self.removing ? @selector(remove:)
                                : @selector(install:);
            self.install.hidden = !self.offered;
            if (outcome && [row[@"action"] isEqual:outcome[@"expect"]]) {
                [self show:outcome];
                if (outcome[@"retry"]) self.install.title = @"Try Again";
            }
            self.check.enabled = YES;
            self.working = NO;
            [self.window standardWindowButton:NSWindowCloseButton].enabled = YES;
        });
    });
}
- (void)install:(id)sender {
    if (self.working || !self.offered || self.updating || self.removing) return;
    BOOL finishing = self.finishing;
    // F6: a fresh Install carries its one Cancel byte; Finish has no Cancel (gate §3 non-goals). The keep-data
    // Install keeps its transport but offers no Cancel: Cancel and Quit stay greyed, with no text (gate §10.5).
    ZOInstallerInstallCancel *transport = finishing ? nil : [ZOInstallerInstallCancel new];
    ZOInstallerInstallCancel *cancel = self.installUncancellable ? nil : transport;
    BOOL freshOnly = cancel != nil;
    transport.freshOnly = freshOnly;
    self.installCancel = cancel;
    self.finishRunning = finishing;
    self.quitAfterCancel = NO;
    if (cancel) self.stop.action = @selector(cancelInstall:);
    self.installing = YES;
    [self busy:finishing ? @"Finishing the installation…" : @"Preparing to install…"];
    self.installationProgress.indeterminate = YES;
    self.installationProgress.hidden = NO;
    [self.installationProgress startAnimation:nil];
    [self refreshCancel];
    ZOInstallerProgress progress = [self progressForAction];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        BOOL finished = NO;
        int status = -1;
        if (finishing) finished = ZOOfficialFinderFinish(progress);
        else status = ZOOfficialFinderInstallWithCancel(progress, transport);
        dispatch_async(dispatch_get_main_queue(), ^{
            [self.installationProgress stopAnimation:nil];
            self.installationProgress.hidden = YES;
            self.installing = NO;
            self.working = NO;
            self.finishRunning = NO;
            self.installCancel = nil;
            self.stop.action = @selector(cancelUpdate:);
            [self refreshCancel];
            // After a Quit: cancelled, or installed because the Cancel raced stage 5, closes the installer (and so
            // quits it). Any other result stays open and says what to do.
            BOOL quitting = self.quitAfterCancel;
            self.quitAfterCancel = NO;
            if (quitting && !finishing && (status == 0 || (status == 3 && cancel.requested))) {
                [self.window close];
                return;
            }
            NSDictionary *row = finishing ? (ZOInstallerFinishResultDisplay(finished) ?: @{@"result": @"installed"})
                              : ZOInstallerInstallResultDisplay(status, cancel.requested, cancel.accepted);
            if ([row[@"result"] isEqual:@"installed"]) {
                [self showCompletedInstallation];
                return;
            }
            [self.window standardWindowButton:NSWindowCloseButton].enabled = YES;
            if (freshOnly) {
                if (status == 3) {
                    self.offered = YES;
                    self.install.title = cancel.requested ? @"Install" : @"Try Again";
                    self.install.hidden = NO;
                } else if (status == 6) {
                    row = @{@"title": @"The installation stopped before the end. Click Check to finish."};
                } else if (status == ZOInstallerStatusCheckRequired) {
                    row = @{@"title": @"This computer needs a check before installation. Click Check."};
                } else if (status == ZOInstallerStatusVerificationFailed) {
                    row = @{@"title": @"Installer verification failed. See the zeroOS FAQ on GitHub."};
                } else if (!cancel.accepted) {
                    row = @{@"title": @"The installation did not finish. Click Check or visit the zeroOS FAQ on GitHub."};
                }
            } else if (row[@"expect"]) {
                [self checkShowing:row];
                return;
            }
            [self show:row];
            self.check.enabled = YES;
        });
    });
}
// F6 install cancel window: begin
// 206 amendment §10 (Owner L299, L301): before stage 5 one click cancels at once, with no question. From stage 5
// the same button is greyed out (shown, never hidden) with no text, nothing is sent and the install finishes.
- (void)cancelInstall:(id)sender {
    ZOInstallerInstallCancel *cancel = self.installCancel;
    if (!self.working || !cancel.open) return;
    // The window decides nothing: before the frame the frame is withheld, after it one byte goes to the issuer,
    // and from stage 5 nothing is sent.
    [cancel requestCancel];
    [self refreshCancel];
}
- (void)refreshInstallCancel {
    // Install, Finish and Remove: Cancel is shown while one runs and can be clicked only while it still cancels.
    ZOInstallerInstallCancel *cancel = self.installCancel;
    BOOL running = self.working && self.installing;
    self.stop.hidden = !running;
    self.stop.enabled = running && cancel.open;
    if (!running) return;
    // A Cancel the issuer may still read; once stage 5 is seen the stages show again (the install finishes).
    if (cancel.requested && !cancel.pastUndo) {
        self.heading.stringValue = @"Cancelling the installation…";
        self.detail.stringValue = @"";
    }
}
// Quit is greyed out exactly while an action runs that Cancel cannot stop (Owner L301). Before stage 5 it does
// what Cancel does.
- (BOOL)quitGreyed {
    return self.installing && !(self.working && self.installCancel.open);
}
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    return item.action != @selector(quit:) || ![self quitGreyed];
}
// F6 install cancel window: end
// Gate 2026-12-07-205-installer-remove §4.5 step 5, §7: Remove, then Check again and show its result.
- (void)remove:(id)sender {
    if (self.working || !self.offered || !self.removing || !self.removeScope) return;
    NSString *scope = self.removeScope;
    self.installing = YES;
    [self busy:@"Removing…"];
    ZOInstallerProgress progress = [self progressForAction];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        BOOL removed = ZOOfficialFinderRemove(scope, progress);
        dispatch_async(dispatch_get_main_queue(), ^{
            self.installing = NO;
            self.working = NO;
            self.removing = NO;
            self.removeScope = nil;
            [self refreshCancel];
            if (removed) {
                [self check:nil];
                return;
            }
            // 206: Check runs; Try Again when it offers Remove again, otherwise its own row.
            [self.window standardWindowButton:NSWindowCloseButton].enabled = YES;
            [self checkShowing:ZOInstallerRemoveResultDisplay(NO)];
        });
    });
}
- (void)showCompletedInstallation {
    [self show:ZOInstallerInstalledDisplay()];
    [self showDone];
}
- (void)showDone {
    self.check.hidden = YES;
    self.install.title = @"Done";
    self.install.action = @selector(done:);
    self.install.keyEquivalent = @"\r";
    self.install.hidden = NO;
    [self.window standardWindowButton:NSWindowCloseButton].enabled = YES;
}
// 205 S3 B4b update window: begin
// Lead decision (R4): one Update button, one confirm, a confirmed Cancel honoured only before the first app move,
// and the route's stages and outcome. The issuer asks for its own approval and closes zeroOS and ZER0 itself.
- (BOOL)confirmUpdate {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Update zeroOS?";
    alert.informativeText = @"zeroOS will close during the update.";
    [alert addButtonWithTitle:@"Update"];
    [alert addButtonWithTitle:@"Cancel"];
    return [alert runModal] == NSAlertFirstButtonReturn;
}
- (void)update:(id)sender {
    if (self.working || !self.offered || !self.updating) return;
    if (![self confirmUpdate] || self.working || !self.offered || !self.updating) return;
    ZOInstallerUpdateCancel *cancel = [ZOInstallerUpdateCancel new];
    self.updateCancel = cancel;
    self.installing = YES;
    [self busy:@"Preparing to update…"];
    ZOInstallerProgress progress = [self progressForAction];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        NSDictionary *row = ZOOfficialFinderUpdate(progress, cancel);
        dispatch_async(dispatch_get_main_queue(), ^{
            self.installing = NO;
            self.working = NO;
            self.updating = NO;
            self.updateCancel = nil;
            [self refreshCancel];
            [self show:row];
            // Done only when the route ended at clean OFF with a version selected; otherwise Check again.
            if ([row[@"result"] isEqual:@"updated"] || [row[@"result"] isEqual:@"restored"]) {
                [self showDone];
                return;
            }
            // Nothing was changed (76): the same Update button again, as the texts say. Each click is a new,
            // fully re-checked attempt with its own confirm; the issuer's locked admission decides, not this view.
            if ([row[@"result"] isEqual:@"unchanged"]) {
                self.updating = YES;
                self.offered = YES;
                self.install.title = @"Update";
                self.install.action = @selector(update:);
                self.install.hidden = NO;
            }
            self.check.enabled = YES;
            [self.window standardWindowButton:NSWindowCloseButton].enabled = YES;
        });
    });
}
- (BOOL)confirmCancel {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Cancel the update?";
    alert.informativeText = @"The current version of zeroOS stays installed.";
    [alert addButtonWithTitle:@"Continue Update"];
    [alert addButtonWithTitle:@"Cancel Update"];
    return [alert runModal] == NSAlertSecondButtonReturn;
}
- (void)cancelUpdate:(id)sender {
    ZOInstallerUpdateCancel *cancel = self.updateCancel;
    if (!self.working || !cancel.open) return;
    if (![self confirmCancel] || cancel != self.updateCancel || !self.working) return;
    // The window decides nothing: the byte is sent only if the stage is still before the first app move.
    if ([cancel requestCancel]) {
        self.heading.stringValue = @"Cancelling the update…";
        self.detail.stringValue = @"";
    }
    [self refreshCancel];
}
- (void)refreshCancel {
    if (!self.updateCancel) {
        [self refreshInstallCancel];
        return;
    }
    ZOInstallerUpdateCancel *cancel = self.updateCancel;
    self.stop.hidden = !(self.working && cancel.open);
    if (self.working && cancel.finishing) self.detail.stringValue = ZOFinishingSafely;
}
// 205 S3 B4b update window: end
- (void)done:(id)sender {
    [self.window close];
}
- (void)quit:(id)sender {
    [NSApp terminate:sender];
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
    if (!self.installing) return NSTerminateNow;
    // 206 amendment §10 (Owner L301): before stage 5 Quit does exactly what Cancel does; then the installer closes
    // once the install has stopped (lead decision, 206 Q1), unless the result needs the person to act. While Cancel
    // is greyed out (from stage 5, after a Cancel, during Finish, Remove or an Update) Quit is greyed out too and
    // does nothing, with no text. A Mac Shut Down does not wait: macOS cancels it, and the person shuts down again.
    if (![self quitGreyed]) {
        self.quitAfterCancel = YES;
        [self cancelInstall:nil];
    }
    return NSTerminateCancel;
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return YES; }
@end

int main(int argc, const char **argv) {
    if (argc != 1) return 2;
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        ZOOfficialWindow *delegate = [ZOOfficialWindow new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
