#ifndef INSTALLER_PLACEMENT_SESSION_H
#define INSTALLER_PLACEMENT_SESSION_H
#include <stdio.h>
#include <string.h>

enum PlacementPhase { placementIdle, placementApprovedOnly, placementOpen, placementRequested, placementClosed, placementAccepted, placementReported };
typedef struct {
    char binding[112];
    enum PlacementPhase phase;
    int delivered;
} PlacementSession;

static inline void placementApproved(PlacementSession *s, int action, const char *pin) {
    memset(s, 0, sizeof(*s));
    const char *name = action == 1 ? "place-apps" : action == 2 ? "update-apps-absent" : NULL;
    if (!name || !pin || strnlen(pin, 65) != 64 || strspn(pin, "0123456789abcdef") != 64) return;
    snprintf(s->binding, sizeof(s->binding), "zeroos-placement/1 %s %s ", name, pin);
    s->phase = placementApprovedOnly;
}

static inline void placementConfirmedCancel(PlacementSession *s) {
    if (s->phase == placementOpen) s->phase = placementRequested;
}

// 0 = unavailable, 1 = matched, 2 = confirmed Cancel. A frame cannot arm its own session.
static inline int placementExchange(PlacementSession *s, const char *frame) {
    size_t binding = strlen(s->binding);
    if (!binding || !frame || strnlen(frame, 128) >= 128 || strncmp(frame, s->binding, binding)) return 0;
    const char *verb = frame + binding;
    if (!strcmp(verb, "begin") && s->phase == placementApprovedOnly) s->phase = placementOpen;
    else if (!strcmp(verb, "poll") && s->phase == placementRequested && !s->delivered) {
        s->delivered = 1;
        return 2;
    } else if (!strcmp(verb, "poll") && s->phase == placementOpen) return 1;
    else if (!strcmp(verb, "accept") && s->phase == placementRequested && s->delivered) s->phase = placementAccepted;
    else if (!strcmp(verb, "close") && (s->phase == placementOpen || s->phase == placementRequested)) s->phase = placementClosed;
    else if ((!strcmp(verb, "installed") && s->phase == placementClosed) ||
             (!strcmp(verb, "cancelled") && s->phase == placementAccepted) ||
             ((!strcmp(verb, "space") || !strcmp(verb, "stopped")) && s->phase == placementOpen)) s->phase = placementReported;
    else if (!strcmp(verb, "finish")) memset(s, 0, sizeof(*s));
    else return 0;
    return 1;
}
#endif
