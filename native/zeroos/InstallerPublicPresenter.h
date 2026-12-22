#import <Foundation/Foundation.h>

// Each action independently reopens the signed bundle of the running presenter.
typedef void (^ZOInstallerProgress)(NSString *stage, uint8_t event);
NSDictionary<NSString *, NSString *> *ZOOfficialFinderCheck(ZOInstallerProgress progress);
BOOL ZOOfficialFinderInstall(ZOInstallerProgress progress);
BOOL ZOOfficialFinderFinish(ZOInstallerProgress progress);
// 205 S3 B4b: the existing Finder Update route under the same custody. progress receives each stage's plain line,
// or nil when only the Cancel state changed; cancel carries the one Cancel byte. Returns the outcome view.
@class ZOInstallerUpdateCancel;
NSDictionary<NSString *, NSString *> *ZOOfficialFinderUpdate(ZOInstallerProgress progress, ZOInstallerUpdateCancel *cancel);
// Gate 2026-12-07-205-installer-remove §4.5: Remove with the exact scope of the Check row; YES when it completed.
BOOL ZOOfficialFinderRemove(NSString *scope, ZOInstallerProgress progress);
// F6 (gate 2026-12-07-205-install-cancel §4.4): Install with the one Cancel byte; returns the issuer's exit status
// (0 installed, 3 cancelled, 6 stopped before the seal, 76 refused) or -1 when unknown.
@class ZOInstallerInstallCancel;
int ZOOfficialFinderInstallWithCancel(ZOInstallerProgress progress, ZOInstallerInstallCancel *cancel);
