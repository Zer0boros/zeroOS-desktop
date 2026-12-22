package adapter

import (
	"strings"

	"tailscale.com/health"
	"tailscale.com/tsconst"
)

// 69169 B4: the phone-link health report. Classified ONLY from the SDK's fixed
// WarnableCode keys, never from warning text, so no SDK prose, address, node
// name or account can cross to the parent. Three closed fields.
type Health struct {
	Control string // ok | unreachable
	DERP    string // ok | degraded | unknown
	Net     string // up | down
}

const (
	HealthOK          = "ok"
	HealthUnreachable = "unreachable"
	HealthDegraded    = "degraded"
	HealthUnknown     = "unknown"
	HealthUp          = "up"
	HealthDown        = "down"
)

// ReadyHealth is the report at READY before any health change was observed:
// the strict Running/netmap baseline just passed (control reached, network up);
// relay state is not known until the SDK reports health. WatchMask is
// unchanged (no NotifyInitialHealthState), so later reports come from the
// SDK's own health-change notifications.
var ReadyHealth = Health{Control: HealthOK, DERP: HealthUnknown, Net: HealthUp}

var (
	controlCodes = []health.WarnableCode{tsconst.HealthWarnableNotInMapPoll, tsconst.HealthWarnableMapResponseTimeout, tsconst.HealthWarnableLoginState, tsconst.HealthWarnableTLSConnectionFailed}
	derpCodes    = []health.WarnableCode{tsconst.HealthWarnableNoDERPHome, tsconst.HealthWarnableNoDERPConnection, tsconst.HealthWarnableDERPTimedOut, tsconst.HealthWarnableDERPRegionError}
)

// ClassifyHealth maps one complete health.State (absent code = healthy) to the
// closed report. A nil state is not a report (false).
func ClassifyHealth(s *health.State) (Health, bool) {
	if s == nil {
		return Health{}, false
	}
	has := func(codes []health.WarnableCode) bool {
		for _, c := range codes {
			if _, ok := s.Warnings[c]; ok {
				return true
			}
		}
		return false
	}
	h := Health{Control: HealthOK, DERP: HealthOK, Net: HealthUp}
	if has(controlCodes) {
		h.Control = HealthUnreachable
	}
	for c := range s.Warnings {
		// Control-pushed health messages: control is reachable but reports a
		// problem; it is not ok for the phone link.
		if strings.HasPrefix(string(c), "control-health.") {
			h.Control = HealthUnreachable
		}
	}
	if has(derpCodes) {
		h.DERP = HealthDegraded
	}
	if _, ok := s.Warnings[tsconst.HealthWarnableNetworkStatus]; ok {
		h.Net = HealthDown
	}
	return h, true
}

// ValidHealth reports whether every field is one of its closed tokens.
func ValidHealth(h Health) bool {
	return (h.Control == HealthOK || h.Control == HealthUnreachable) &&
		(h.DERP == HealthOK || h.DERP == HealthDegraded || h.DERP == HealthUnknown) &&
		(h.Net == HealthUp || h.Net == HealthDown)
}
