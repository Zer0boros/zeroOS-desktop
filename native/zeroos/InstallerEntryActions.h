#ifndef ZEROOS_INSTALLER_ENTRY_ACTIONS_H
#define ZEROOS_INSTALLER_ENTRY_ACTIONS_H

#include <stdbool.h>
#include <stddef.h>
#include <string.h>

typedef enum {
    InstallerEntryLegacyFresh = 1u << 0,
    InstallerEntryLegacyUpdate = 1u << 1,
    InstallerEntryOwnerQualification = 1u << 2,
    InstallerEntryUnifiedOfficial = 1u << 3,
} InstallerEntryMode;

typedef enum {
    InstallerFreshApproveInstall = 1,
    InstallerFreshApproveFinish = 2,
    InstallerFreshApproveUpdate = 3, // 205 S3 B4a: the apps-only Update (installer_official_actions)
    InstallerFreshApproveRemove = 4, // Gate 2026-12-07-205-installer-remove §4.5: one Remove, bound to scope D
} InstallerFreshApproval;

static inline bool installerEntryAllows(InstallerEntryMode mode, const char *action) {
    if (!action || (mode != InstallerEntryLegacyFresh && mode != InstallerEntryLegacyUpdate &&
            mode != InstallerEntryOwnerQualification && mode != InstallerEntryUnifiedOfficial)) return false;
    static const struct {
        const char *argument;
        unsigned modes;
    } supported[] = {
        { "--finder-check", InstallerEntryLegacyFresh | InstallerEntryLegacyUpdate | InstallerEntryUnifiedOfficial },
        { "--finder-install", InstallerEntryLegacyFresh | InstallerEntryUnifiedOfficial },
        { "--finder-update", InstallerEntryLegacyUpdate | InstallerEntryUnifiedOfficial },
        { "--finder-open", InstallerEntryLegacyUpdate | InstallerEntryUnifiedOfficial },
        { "--finder-finish", InstallerEntryUnifiedOfficial },
        { "--finder-remove", InstallerEntryUnifiedOfficial },
        { "--installed-cutover", InstallerEntryLegacyUpdate | InstallerEntryOwnerQualification | InstallerEntryUnifiedOfficial },
        { "--installed-cutover-outcome", InstallerEntryLegacyUpdate | InstallerEntryOwnerQualification | InstallerEntryUnifiedOfficial },
        { "--verify-provisioning-profile", InstallerEntryLegacyFresh | InstallerEntryLegacyUpdate |
            InstallerEntryOwnerQualification | InstallerEntryUnifiedOfficial },
        { "--owner-authority-check", InstallerEntryOwnerQualification },
    };
    for (size_t index = 0; index < sizeof supported / sizeof supported[0]; index++) {
        if (!strcmp(action, supported[index].argument)) return (supported[index].modes & mode) != 0;
    }
    return false;
}

static inline const char *installerFreshApprovalReason(InstallerFreshApproval action) {
    switch (action) {
        case InstallerFreshApproveInstall: return "Approve the verified zeroOS installation";
        case InstallerFreshApproveFinish: return "Approve finishing this zeroOS installation";
        case InstallerFreshApproveUpdate: return "Approve the verified zeroOS update";
        case InstallerFreshApproveRemove: return "Approve removing the parts of an earlier zeroOS installation";
    }
    return NULL;
}

// The one macOS floor (205 X31): the arm64 MLX binaries in the runtime declare this minimum.
// Python copies (installer_official_actions.MACOS_FLOOR, both build scripts' PUBLIC_MACOS_FLOOR)
// are checked against these values by scripts/installer-public-macos.test.py.
#define ZEROOS_MACOS_FLOOR_MAJOR 26
#define ZEROOS_MACOS_FLOOR_MINOR 2
#define ZEROOS_MACOS_FLOOR_STRING_(value) #value
#define ZEROOS_MACOS_FLOOR_STRING(value) ZEROOS_MACOS_FLOOR_STRING_(value)
#define ZEROOS_MACOS_FLOOR_TEXT ZEROOS_MACOS_FLOOR_STRING(ZEROOS_MACOS_FLOOR_MAJOR) "." ZEROOS_MACOS_FLOOR_STRING(ZEROOS_MACOS_FLOOR_MINOR)

static inline bool installerPublicHostSupported(long majorVersion, long minorVersion) {
    return majorVersion > ZEROOS_MACOS_FLOOR_MAJOR
        || (majorVersion == ZEROOS_MACOS_FLOOR_MAJOR && minorVersion >= ZEROOS_MACOS_FLOOR_MINOR);
}

// The outer Check needs its read-only worker and provisioning check so it can
// verify the delivery and explain an older host. All other official entry
// points refuse before the issuer opens its runtime, files, or approval UI.
static inline bool installerPublicActionRequiresSupportedHost(const char *action) {
    return strcmp(action, "--finder-check") != 0 && strcmp(action, "--verify-provisioning-profile") != 0;
}

#endif
