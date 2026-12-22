package adapter

import (
	"context"
	"testing"
	"time"

	"tailscale.com/health"
	"tailscale.com/ipn"
	"tailscale.com/tsconst"
)

func warn(codes ...string) *health.State {
	s := &health.State{Warnings: map[health.WarnableCode]health.UnhealthyState{}}
	for _, c := range codes {
		// Text carries data that must never matter or cross.
		s.Warnings[health.WarnableCode(c)] = health.UnhealthyState{WarnableCode: health.WarnableCode(c), Title: "100.64.0.7 phone.example.invalid", Text: "nodekey:abc user@example.invalid"}
	}
	return s
}

// 69169 B4: classified from codes only, three closed fields.
func TestClassifyHealthCodesOnly(t *testing.T) {
	for name, tc := range map[string]struct {
		s    *health.State
		want Health
	}{
		"nil warnings":   {&health.State{}, Health{HealthOK, HealthOK, HealthUp}},
		"unrelated":      {warn(tsconst.HealthWarnableUpdateAvailable, tsconst.HealthWarnableWarmingUp), Health{HealthOK, HealthOK, HealthUp}},
		"map poll":       {warn(tsconst.HealthWarnableNotInMapPoll), Health{HealthUnreachable, HealthOK, HealthUp}},
		"map timeout":    {warn(tsconst.HealthWarnableMapResponseTimeout), Health{HealthUnreachable, HealthOK, HealthUp}},
		"login":          {warn(tsconst.HealthWarnableLoginState), Health{HealthUnreachable, HealthOK, HealthUp}},
		"tls":            {warn(tsconst.HealthWarnableTLSConnectionFailed), Health{HealthUnreachable, HealthOK, HealthUp}},
		"control-health": {warn("control-health.some-id"), Health{HealthUnreachable, HealthOK, HealthUp}},
		"derp home":      {warn(tsconst.HealthWarnableNoDERPHome), Health{HealthOK, HealthDegraded, HealthUp}},
		"derp region":    {warn(tsconst.HealthWarnableDERPRegionError, tsconst.HealthWarnableDERPTimedOut), Health{HealthOK, HealthDegraded, HealthUp}},
		"network down":   {warn(tsconst.HealthWarnableNetworkStatus, tsconst.HealthWarnableNoDERPConnection), Health{HealthOK, HealthDegraded, HealthDown}},
	} {
		got, ok := ClassifyHealth(tc.s)
		if !ok || got != tc.want || !ValidHealth(got) {
			t.Fatalf("%s: %+v", name, got)
		}
	}
	if _, ok := ClassifyHealth(nil); ok {
		t.Fatal("nil state reported")
	}
	if !ValidHealth(ReadyHealth) || ValidHealth(Health{"ok", "ok", "100.64.0.7"}) || ValidHealth(Health{}) {
		t.Fatal("ValidHealth")
	}
}

func TestOnHealthInstallRules(t *testing.T) {
	a, _, _ := fakeSetup(t)
	if a.OnHealth(nil) == nil || a.OnHealth(func(Health) {}) != nil || a.OnHealth(func(Health) {}) == nil {
		t.Fatal("install rules")
	}
	b, _, _ := fakeSetup(t)
	stop(t, b)
	if b.OnHealth(func(Health) {}) == nil {
		t.Fatal("installed after stop")
	}
}

// Nothing before READY; the first report right after READY; then only changes.
func TestAdapterHealthAfterReadyOnChange(t *testing.T) {
	a, r, w := fakeSetup(t)
	got := make(chan Health, 16)
	ready := make(chan struct{})
	if a.OnReady(func() bool { close(ready); return true }) != nil || a.OnHealth(func(h Health) {
		select {
		case <-ready:
		default:
			t.Error("health before READY")
		}
		got <- h
	}) != nil {
		t.Fatal("hooks")
	}
	done := run(a, context.Background())
	w.updates <- baseline()
	wait(t, r.listenEntered)
	next := func() Health {
		select {
		case h := <-got:
			return h
		case <-time.After(2 * time.Second):
			t.Fatal("no health report")
		}
		return Health{}
	}
	if h := next(); h != ReadyHealth {
		t.Fatalf("first report %+v", h)
	}
	w.updates <- &ipn.Notify{Health: warn(tsconst.HealthWarnableNoDERPHome)}
	if h := next(); h != (Health{HealthOK, HealthDegraded, HealthUp}) {
		t.Fatalf("derp %+v", h)
	}
	w.updates <- &ipn.Notify{Health: warn(tsconst.HealthWarnableNoDERPHome)} // same: no report
	w.updates <- &ipn.Notify{Health: warn(tsconst.HealthWarnableNotInMapPoll)}
	if h := next(); h != (Health{HealthUnreachable, HealthOK, HealthUp}) {
		t.Fatalf("control %+v", h)
	}
	w.updates <- &ipn.Notify{Health: &health.State{}}
	if h := next(); h != (Health{HealthOK, HealthOK, HealthUp}) {
		t.Fatalf("healthy %+v", h)
	}
	select {
	case h := <-got:
		t.Fatalf("unchanged reported %+v", h)
	case <-time.After(50 * time.Millisecond):
	}
	if !a.evidence.Current() {
		t.Fatal("health notify disturbed evidence")
	}
	stop(t, a)
	ended(t, done)
}
