// Included only in the unified official issuer. The issuer and presenter share a main thread.
#import "InstallerPlacementSession.h"

static PlacementSession placementSession;
@interface ZOPlacementPresentation : NSObject
@property(nonatomic, strong) NSPanel *panel;
@property(nonatomic, strong) NSTextField *label;
@property(nonatomic, strong) NSButton *cancel;
@end

@implementation ZOPlacementPresentation
- (void)confirmCancel:(id)sender {
    if (sender != self.cancel || !self.panel.visible || placementSession.phase != placementOpen) return;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Cancel this installation?";
    [alert addButtonWithTitle:@"Continue Installation"];
    [alert addButtonWithTitle:@"Cancel Installation"];
    if ([alert runModal] == NSAlertSecondButtonReturn) {
        placementConfirmedCancel(&placementSession);
        self.cancel.enabled = NO;
    }
}
- (void)show {
    [NSApplication sharedApplication];
    self.panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 390, 108)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    self.panel.releasedWhenClosed = NO;
    self.panel.title = @"Install zeroOS";
    self.label = [NSTextField labelWithString:@"Preparing the verified installation…"];
    self.label.frame = NSMakeRect(20, 63, 350, 24);
    [self.panel.contentView addSubview:self.label];
    self.cancel = [NSButton buttonWithTitle:@"Cancel…" target:self action:@selector(confirmCancel:)];
    self.cancel.frame = NSMakeRect(260, 12, 110, 30);
    [self.panel.contentView addSubview:self.cancel];
    [self.panel center];
    [self.panel makeKeyAndOrderFront:nil];
    [self.panel displayIfNeeded];
}
@end

static ZOPlacementPresentation *placementUI;
__attribute__((visibility("default"))) int zeroos_installer_placement_progress(const char *frame) {
    if (![NSThread isMainThread]) return 0;
    @autoreleasepool {
        size_t binding = strlen(placementSession.binding);
        if (!binding || !frame || strnlen(frame, 128) >= 128 || strncmp(frame, placementSession.binding, binding)) return 0;
        const char *verb = frame + binding;
        if (!strcmp(verb, "poll") && placementSession.phase == placementOpen && placementUI.panel.visible) {
            for (NSUInteger i = 0; i < 32; i++) {
                NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate distantPast]
                    inMode:NSDefaultRunLoopMode dequeue:YES];
                if (!event) break;
                [NSApp sendEvent:event];
            }
        }
        int result = placementExchange(&placementSession, frame);
        if (result != 1) return result;
        if (!strcmp(verb, "begin")) {
            placementUI = [ZOPlacementPresentation new];
            [placementUI show];
        } else if (!strcmp(verb, "accept") || !strcmp(verb, "close")) {
            placementUI.cancel.hidden = YES;
            placementUI.label.stringValue = !strcmp(verb, "close") ? @"Finishing installation…" : @"Installation cancelled.";
            [placementUI.panel displayIfNeeded];
        } else if (placementSession.phase == placementReported && placementUI.panel.visible) {
            NSAlert *resultAlert = [NSAlert new];
            if (!strcmp(verb, "installed")) resultAlert.messageText = @"zeroOS and ZER0 were installed.";
            else if (!strcmp(verb, "space")) resultAlert.messageText = @"There is insufficient free space to install.";
            else if (!strcmp(verb, "cancelled")) resultAlert.messageText = @"Installation cancelled.";
            else resultAlert.messageText = @"Installation stopped before the apps were placed.";
            [placementUI.panel orderOut:nil];
            [resultAlert runModal];
        } else if (!strcmp(verb, "finish")) {
            [placementUI.panel close];
            placementUI = nil;
        }
        return result;
    }
}
