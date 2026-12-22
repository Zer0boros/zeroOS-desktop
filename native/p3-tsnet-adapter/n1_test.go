package adapter

import (
	"context"
	"testing"

	"tailscale.com/ipn"
)

// N1: with no recorded cause, a failed Run is 20 before the ready frame and
// 22 only after it (service/run.go uses FailureCode).
func TestN1FailureCodeByPhase(t *testing.T) {
	x := tier1Setup(t)
	if c := x.a.FailureCode(); c != CodeBaselineRefused {
		t.Fatalf("pre-ready fallback %d", c)
	}
	x.a.mu.Lock()
	x.a.ready = true
	x.a.mu.Unlock()
	if c := x.a.FailureCode(); c != CodePostReadyRefusal {
		t.Fatalf("post-ready fallback %d", c)
	}
}

// N1: an Engine.Serve error after ready (listener Accept fails) records 22
// explicitly instead of leaving the code unset.
func TestN1ServeErrorAfterReadyIsCoded(t *testing.T) {
	x := tier1Setup(t)
	done := run(x.a, context.Background())
	x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
	x.w2.updates <- baseline()
	waitCall(t, x.r, "ready")
	x.r.listener.Close()
	ended(t, done)
	if c := x.a.Code(); c != CodePostReadyRefusal {
		t.Fatalf("serve error code %d", c)
	}
}
