#import <Foundation/Foundation.h>

// Build 208 ships through Fresh Install. Match the issuer switch in installer_public_chooser.py.
// Test harnesses can compile each branch explicitly.
#ifndef ZO_APPS_UPDATE_ENABLED
#define ZO_APPS_UPDATE_ENABLED 0
#endif

// Public outer window only. Its launcher must verify the nested issuer
// before sending the request and bound the response before presenting it.
NSData *ZOInstallerPublicCheckRequest(void);
NSDictionary<NSString *, NSString *> *ZOInstallerPublicCheckDisplay(NSData *reply, int workerStatus);
NSDictionary<NSString *, NSString *> *ZOInstallerInstalledDisplay(void);
typedef void (^ZOInstallerStage)(uint8_t stage);
// Mapped Fresh copy events occupy the high-byte range. The existing stage and result frames are separate.
NSInteger ZOInstallerCopyProgressPercent(uint8_t code);
NSString *ZOInstallerCopyItemLabel(uint8_t code);
// 205 S3 B4a: the engine stage named by an apps-only Update progress byte
// (scripts/installer_update_progress.APPS_UPDATE_STAGE_CODES), or nil. No Check/Install byte (1-8) is one.
NSString *ZOInstallerUpdateStageName(uint8_t code);
// 205 S3 B4c: the closed final outcome line of --finder-update with its exit status (76: nothing was changed;
// 5: another installer's interrupted attempt, naming that installer), or nil. Text only; no action.
// ZOInstallerUpdateResultDisplay (B4b, below) is the window's complete outcome view and uses this for 76 and 5.
NSDictionary<NSString *, NSString *> *ZOInstallerUpdateOutcomeDisplay(NSData *reply, int workerStatus);

// The public Check launcher takes this unlaunched, fixed configuration. Its
// first callback must verify the outer/package/issuer under retained custody;
// the second must verify the newly spawned running peer before any request.
NSTask *ZOInstallerPublicCheckConfiguration(void);
NSDictionary<NSString *, NSString *> *ZOInstallerExchangePublicCheck(
    NSTask *settings, BOOL (^verifyBeforeLaunch)(NSURL *), BOOL (^verifyRunningIssuer)(pid_t));
// A production Check can take longer while verifying the actual product payload.
NSDictionary<NSString *, NSString *> *ZOInstallerExchangeVerifiedCheck(
    BOOL (^verifyBeforeLaunch)(NSURL *), BOOL (^verifyRunningIssuer)(pid_t), ZOInstallerStage progress);
BOOL ZOInstallerExchangePublicInstall(BOOL (^verifyBeforeLaunch)(NSURL *), BOOL (^verifyRunningIssuer)(pid_t),
                                      ZOInstallerStage progress);
// F6 (gate 2026-12-07-205-install-cancel §4.4, 206 amendment §10): the one Cancel byte of one Install. Thread-safe:
// the runner sends the frame and observes the stages, the window asks. Before the frame a Cancel only withholds the
// frame; after it, one byte is written on the request pipe until stage 5 ("Installing the apps and runtime…", the
// point of no return) arrives. From stage 5 nothing is sent and the install always finishes (Owner L301).
@interface ZOInstallerInstallCancel : NSObject
@property BOOL freshOnly;           // This request cannot run keep-data installation or recovery.
@property(readonly) BOOL open;       // Cancel may be clicked: before stage 5, nothing requested or accepted yet
@property(readonly) BOOL pastUndo;   // stage 5 was seen: Cancel is greyed out and sends nothing
@property(readonly) BOOL finishing;  // stage 6 was seen
@property(readonly) BOOL requested;  // the Owner's Cancel was sent (or withheld the frame)
@property(readonly) BOOL withheld;   // Cancel kept the request from being sent.
@property(readonly) BOOL accepted;   // the issuer reported the Cancel accepted (byte 40)
- (BOOL)requestCancel;               // YES only when it took effect (frame withheld or the one byte written)
- (BOOL)send:(NSData *)frame on:(int)fd;  // the runner's frame, written only if no Cancel came first
- (void)observe:(uint8_t)code;
- (void)detach;
@end
enum { ZOInstallerStatusCheckRequired = 9, ZOInstallerStatusVerificationFailed = 10 };
NSDictionary<NSString *, NSString *> *ZOInstallerUnsupportedHostDisplay(NSOperatingSystemVersion version);
// The Install's exit status (0 installed, 3 cancelled or not approved, 6 stopped before the seal, 76 refused) or -1
// when unknown. A Cancel before the frame returns 3 without starting the installation. 206: the window never sends
// a Cancel from stage 5 and the issuer reads none after its last poll, so 6 is no longer produced by an Install.
int ZOInstallerExchangePublicInstallStatus(BOOL (^verifyBeforeLaunch)(NSURL *), BOOL (^verifyRunningIssuer)(pid_t),
                                           ZOInstallerStage progress, ZOInstallerInstallCancel *cancel);
// The outcome title of one Install exit status (§7, 206 §10). "expect" names the action Check must offer for the
// title to be shown; otherwise the window shows Check's own row. "retry" asks the window to label that action
// "Try Again" (the approval prompt was dismissed or failed, or the action did not finish). "result" is "installed"
// for 0, with no title of its own. Never nil.
NSDictionary<NSString *, NSString *> *ZOInstallerInstallResultDisplay(int workerStatus, BOOL cancelRequested,
                                                                       BOOL cancelAccepted);
// 206: the same view for a Finish or a Remove that did not complete; nil when it did.
NSDictionary<NSString *, NSString *> *ZOInstallerFinishResultDisplay(BOOL finished);
NSDictionary<NSString *, NSString *> *ZOInstallerRemoveResultDisplay(BOOL removed);
// Finish sends only its fixed frame to the verified issuer, which asks for its own approval.
BOOL ZOInstallerExchangePublicFinish(BOOL (^verifyBeforeLaunch)(NSURL *), BOOL (^verifyRunningIssuer)(pid_t),
                                     ZOInstallerStage progress);
// Gate 2026-12-07-205-installer-remove §4.5: Remove sends only its frame with the exact scope D that Check
// returned (64 lowercase hex); the issuer recomputes D and asks for its own approval (code 4).
BOOL ZOInstallerExchangePublicRemove(NSString *scope, BOOL (^verifyBeforeLaunch)(NSURL *),
                                     BOOL (^verifyRunningIssuer)(pid_t), ZOInstallerStage progress);

// 205 S3 B4b: the native runner of the existing Finder Update route (--finder-update, zeroos-finder-update/1;
// the issuer asks for its own approval, kind 3). It never quits or signals an app; the issuer owns the route.
NSData *ZOInstallerPublicUpdateRequest(void);
// The plain progress line for an Update stage byte (16-35) or the accepted Cancel (40), or nil.
NSString *ZOInstallerUpdateStageLabel(uint8_t code);
// Cancel is honoured only while the last recorded stage is approved ... runtime-placed, before the first app move.
BOOL ZOInstallerUpdateCancelHonoured(uint8_t lastStage);
// The single Cancel byte of one Update. Thread-safe: the runner observes the stages, the window asks.
@interface ZOInstallerUpdateCancel : NSObject
@property(readonly) BOOL open;       // the Cancel button may be shown
@property(readonly) BOOL finishing;  // a Cancel came after the first app move: "finishing safely"
@property(readonly) BOOL accepted;   // the issuer reported the Cancel accepted (byte 40)
- (BOOL)requestCancel;               // YES only when the one byte was written within the Cancel window
- (void)attach:(int)fd;              // the runner's request pipe, kept open after the frame
- (void)observe:(uint8_t)code;
- (void)detach;
@end
// The final view of one Update: exit status (0, 3, 4, 76, 5), its closed reply line (empty for 0, 3, 4 and a
// plain 76) and whether the issuer accepted a Cancel. "result" is "updated" or "restored" when the route ended
// at clean OFF with a version selected, "unchanged" for 76 (nothing was changed; the gate's texts say "click
// Update again"), otherwise absent. Never nil.
NSDictionary<NSString *, NSString *> *ZOInstallerUpdateResultDisplay(NSData *reply, int workerStatus, BOOL cancelAccepted);
NSDictionary<NSString *, NSString *> *ZOInstallerExchangePublicUpdate(BOOL (^verifyBeforeLaunch)(NSURL *),
    BOOL (^verifyRunningIssuer)(pid_t), ZOInstallerStage progress, ZOInstallerUpdateCancel *cancel);
