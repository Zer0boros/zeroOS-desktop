package adapter

import (
	"context"
	"errors"
	"net"
	"sync"
	"testing"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
)

// tier1Setup: first watch w1 and re-opened watch w2 are separate; masks and
// readiness calls are recorded in order with runtime calls.
type tier1 struct {
	a      *Adapter
	r      *fakeRuntime
	w1, w2 *fakeWatch
	mu     sync.Mutex
	masks  []ipn.NotifyWatchOpt
	readys int
}

func tier1Setup(t *testing.T) *tier1 {
	t.Helper()
	x := &tier1{w1: newWatch(), w2: newWatch()}
	x.r = &fakeRuntime{listener: newListener(), listenEntered: make(chan struct{})}
	x.r.client = &fakeClient{watch: func(_ context.Context, m ipn.NotifyWatchOpt) (Watch, error) {
		x.mu.Lock()
		defer x.mu.Unlock()
		x.masks = append(x.masks, m)
		x.r.record("watch")
		if len(x.masks) == 1 {
			return x.w1, nil
		}
		if !closed(x.w1.done) {
			t.Error("second watch opened before the first was closed")
		}
		return x.w2, nil
	}}
	a, err := New(selection(), x.r, func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("no target") })
	if err != nil {
		t.Fatal(err)
	}
	setDeadline(a, 2*time.Second)
	if a.OnReady(func() bool { x.mu.Lock(); x.readys++; x.mu.Unlock(); x.r.record("ready"); return true }) != nil {
		t.Fatal("hook")
	}
	x.a = a
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		a.Stop(ctx)
	})
	return x
}
func st(s ipn.State) *ipn.State  { return &s }
func (x *tier1) readyCount() int { x.mu.Lock(); defer x.mu.Unlock(); return x.readys }
func waitCall(t *testing.T, r *fakeRuntime, s string) {
	t.Helper()
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if r.has(s) {
			return
		}
	}
	t.Fatalf("no %q", s)
}

// M1: Starting (and NoState / state-less) then Running passes; listener is not
// up before the baseline on the re-opened watch.
func TestM1StartingThenRunningThenBaseline(t *testing.T) {
	x := tier1Setup(t)
	done := run(x.a, context.Background())
	x.w1.updates <- &ipn.Notify{State: st(ipn.NoState)}
	x.w1.updates <- &ipn.Notify{State: st(ipn.Starting)}
	x.w1.updates <- &ipn.Notify{} // no State, ErrMessage or BrowseToURL: ignored
	x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
	waitCall(t, x.r, "watch")
	for end := time.Now().Add(2 * time.Second); len(x.masks) < 2 && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		x.mu.Lock()
		n := len(x.masks)
		x.mu.Unlock()
		if n >= 2 {
			break
		}
	}
	time.Sleep(50 * time.Millisecond)
	if x.r.has("listen:tcp:443") || x.readyCount() != 0 {
		t.Fatal("listener or ready before baseline")
	}
	x.w2.updates <- baseline()
	wait(t, x.r.listenEntered)
	waitCall(t, x.r, "ready")
	if !x.a.evidence.Current() || x.readyCount() != 1 {
		t.Fatal("not ready exactly once")
	}
	stop(t, x.a)
	ended(t, done)
	if x.a.Code() != CodeClean || x.readyCount() != 1 {
		t.Fatalf("code %d", x.a.Code())
	}
}

// M1 + M2: every fatal pre-baseline input stops with its own code, no listener, no ready.
func TestM1FatalBeforeBaselineCodes(t *testing.T) {
	url := "https://login.invalid/x"
	empty := ""
	for name, tc := range map[string]struct {
		n    *ipn.Notify
		eof  bool
		code Code
	}{
		"NeedsLogin":       {n: &ipn.Notify{State: st(ipn.NeedsLogin)}, code: CodeNeedsLogin},
		"BrowseToURL":      {n: &ipn.Notify{State: st(ipn.Starting), BrowseToURL: &url}, code: CodeNeedsLogin},
		"NeedsMachineAuth": {n: &ipn.Notify{State: st(ipn.NeedsMachineAuth)}, code: CodeNeedsMachineAuth},
		"Stopped":          {n: &ipn.Notify{State: st(ipn.Stopped)}, code: CodeStopped},
		"InUseOtherUser":   {n: &ipn.Notify{State: st(ipn.InUseOtherUser)}, code: CodeStopped},
		"ErrMessage":       {n: &ipn.Notify{State: st(ipn.Starting), ErrMessage: &empty}, code: CodeErrMessage},
		"PeerChangedPatch": {n: &ipn.Notify{PeerChangedPatch: []*tailcfg.PeerChange{{NodeID: 2}}}, code: CodeBaselineRefused},
		"unknown state":    {n: &ipn.Notify{State: st(ipn.State(99))}, code: CodeBaselineRefused},
		"watch EOF":        {eof: true, code: CodeWatch},
	} {
		t.Run(name, func(t *testing.T) {
			x := tier1Setup(t)
			done := run(x.a, context.Background())
			x.w1.updates <- &ipn.Notify{State: st(ipn.Starting)}
			if tc.eof {
				x.w1.Close()
			} else {
				x.w1.updates <- tc.n
			}
			ended(t, done)
			if x.a.Code() != tc.code || x.r.has("listen:tcp:443") || x.readyCount() != 0 || !x.r.has("close") {
				t.Fatalf("code %d want %d", x.a.Code(), tc.code)
			}
		})
	}
}

// M1: the deadline is ONE total budget, not reset by tolerated notifications.
func TestM1DeadlineTotalNotReset(t *testing.T) {
	x := tier1Setup(t)
	setDeadline(x.a, 250*time.Millisecond)
	begin := time.Now()
	done := run(x.a, context.Background())
	go func() {
		for i := 0; i < 40; i++ {
			select {
			case x.w1.updates <- &ipn.Notify{State: st(ipn.Starting)}:
			case <-x.w1.done:
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
	}()
	ended(t, done)
	if el := time.Since(begin); el < 250*time.Millisecond || el > 750*time.Millisecond || x.a.Code() != CodeWaitDeadline || x.r.has("listen:tcp:443") {
		t.Fatalf("elapsed %v code %d", el, x.a.Code())
	}
}

// M1: the deadline covers Listen too (Start() through listen-ok).
func TestM1DeadlineCoversListen(t *testing.T) {
	x := tier1Setup(t)
	setDeadline(x.a, 300*time.Millisecond)
	x.r.listenRelease = make(chan struct{})
	done := run(x.a, context.Background())
	x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
	x.w2.updates <- baseline()
	wait(t, x.r.listenEntered)
	time.Sleep(400 * time.Millisecond)
	close(x.r.listenRelease)
	ended(t, done)
	if x.a.Code() != CodeWaitDeadline || x.readyCount() != 0 {
		t.Fatalf("code %d ready %d", x.a.Code(), x.readyCount())
	}
}

// M1: a flip back from Running before the baseline is a refusal (20); a bad tag
// on a visible peer refuses the baseline (policy, evidence.go unchanged).
func TestM1BaselineRefusals(t *testing.T) {
	for name, n := range map[string]func() *ipn.Notify{
		"flip back": func() *ipn.Notify { b := baseline(); b.State = st(ipn.Starting); return b },
		"bad tag": func() *ipn.Notify {
			b := baseline()
			b.InitialStatus.Peer[pub(2)].Tags = tags("tag:Bad_Tag")
			return b
		},
	} {
		t.Run(name, func(t *testing.T) {
			x := tier1Setup(t)
			done := run(x.a, context.Background())
			x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
			x.w2.updates <- n()
			ended(t, done)
			if x.a.Code() != CodeBaselineRefused || x.r.has("listen:tcp:443") || x.readyCount() != 0 {
				t.Fatalf("code %d", x.a.Code())
			}
		})
	}
}

// M2: remaining adapter stages map to their own codes.
func TestM2StageCodes(t *testing.T) {
	t.Run("start", func(t *testing.T) {
		x := tier1Setup(t)
		x.r.startErr = errors.New("synthetic")
		ended(t, run(x.a, context.Background()))
		if x.a.Code() != CodeStart {
			t.Fatal(x.a.Code())
		}
	})
	t.Run("watch acquisition", func(t *testing.T) {
		x := tier1Setup(t)
		x.r.client.(*fakeClient).watch = func(context.Context, ipn.NotifyWatchOpt) (Watch, error) { return nil, errors.New("synthetic") }
		ended(t, run(x.a, context.Background()))
		if x.a.Code() != CodeWatch {
			t.Fatal(x.a.Code())
		}
	})
	t.Run("listen", func(t *testing.T) {
		x := tier1Setup(t)
		x.r.listenErr = errors.New("synthetic")
		done := run(x.a, context.Background())
		x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
		x.w2.updates <- baseline()
		ended(t, done)
		if x.a.Code() != CodeListen || x.readyCount() != 0 {
			t.Fatal(x.a.Code())
		}
	})
	for name, after := range map[string]func(x *tier1){
		"post-ready refusal":   func(x *tier1) { x.w2.updates <- &ipn.Notify{State: st(ipn.Stopped)} },
		"post-ready watch EOF": func(x *tier1) { x.w2.Close() },
	} {
		t.Run(name, func(t *testing.T) {
			x := tier1Setup(t)
			done := run(x.a, context.Background())
			x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
			x.w2.updates <- baseline()
			waitCall(t, x.r, "ready")
			after(x)
			ended(t, done)
			want := CodePostReadyRefusal
			if name == "post-ready watch EOF" {
				want = CodeWatch
			}
			if x.a.Code() != want {
				t.Fatalf("code %d want %d", x.a.Code(), want)
			}
		})
	}
	t.Run("ready write failed", func(t *testing.T) {
		x := tier1Setup(t)
		setReadyHook(x.a, func() bool { return false })
		done := run(x.a, context.Background())
		x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
		x.w2.updates <- baseline()
		ended(t, done)
		if x.a.Code() != CodeParentChannel {
			t.Fatal(x.a.Code())
		}
	})
	t.Run("parent cancel is clean", func(t *testing.T) {
		x := tier1Setup(t)
		ctx, cancel := context.WithCancel(context.Background())
		done := run(x.a, ctx)
		x.w1.updates <- &ipn.Notify{State: st(ipn.Starting)}
		time.Sleep(30 * time.Millisecond)
		cancel()
		ended(t, done)
		if x.a.Code() != CodeClean {
			t.Fatal(x.a.Code())
		}
	})
}

// M2: the final table is exactly 0 and 10-23, distinct stage names; 1-2 unused.
func TestM2ExitCodeTable(t *testing.T) {
	want := map[Code]string{0: "clean-stop", 10: "parent-channel", 11: "config", 12: "state-lock", 13: "start", 14: "wait-deadline", 15: "needs-login", 16: "needs-machine-auth", 17: "stopped", 18: "err-message", 19: "watch", 20: "baseline-refused", 21: "listen", 22: "post-ready-refusal", 23: "retirement-unconfirmed"}
	for c := 0; c < 256; c++ {
		if got := Code(c).Stage(); got != want[Code(c)] {
			t.Fatalf("code %d stage %q", c, got)
		}
	}
}

// M5 (adapter side): the ready hook runs once, only after the baseline AND a
// settled :443 Listen, and is never called when either fails.
func TestM5ReadyAfterBaselineAndListenOnce(t *testing.T) {
	x := tier1Setup(t)
	done := run(x.a, context.Background())
	x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
	x.w2.updates <- baseline()
	waitCall(t, x.r, "ready")
	x.r.mu.Lock()
	calls := append([]string(nil), x.r.calls...)
	x.r.mu.Unlock()
	order := []string{"start", "start-settled", "client", "watch", "watch", "listen:tcp:443", "listen-settled", "ready"}
	if len(calls) != len(order) {
		t.Fatalf("calls %v", calls)
	}
	for i := range order {
		if calls[i] != order[i] {
			t.Fatalf("calls %v", calls)
		}
	}
	x.w2.updates <- &ipn.Notify{PeersChanged: []*tailcfg.Node{node(4)}}
	time.Sleep(30 * time.Millisecond)
	stop(t, x.a)
	ended(t, done)
	if x.readyCount() != 1 {
		t.Fatal("ready not exactly once")
	}
	if x.a.OnReady(func() bool { return true }) == nil {
		t.Fatal("hook replaced after run")
	}
}

// Regression (A2): PeerChangedPatch is never requested. Both watches use the
// exact mask, which lacks NotifyPeerPatches (and the obsolete netmap bit).
func TestWatchMaskNeverRequestsPeerPatches(t *testing.T) {
	if WatchMask != ipn.NotifyInitialState|ipn.NotifyInitialStatus|ipn.NotifyPeerChanges {
		t.Fatal("mask changed")
	}
	if WatchMask&ipn.NotifyPeerPatches != 0 || WatchMask&ipn.ObsoleteNotifyInitialNetMap != 0 {
		t.Fatal("patches requested")
	}
	x := tier1Setup(t)
	done := run(x.a, context.Background())
	x.w1.updates <- &ipn.Notify{State: st(ipn.Running)}
	x.w2.updates <- baseline()
	waitCall(t, x.r, "ready")
	stop(t, x.a)
	ended(t, done)
	x.mu.Lock()
	defer x.mu.Unlock()
	if len(x.masks) != 2 || x.masks[0] != WatchMask || x.masks[1] != WatchMask {
		t.Fatalf("masks %v", x.masks)
	}
}

// A2: a full PeersChanged for an existing peer that only changes endpoint,
// DERP or online state keeps its lease; a changed key or tag revokes it
// (TestEveryAuthorityChangeRevokes).
func TestA2EndpointDerpOnlineChangeAccepted(t *testing.T) {
	e := testEvidence(t)
	l := lease(t, e, "two")
	p := node(2)
	online := true
	p.Online = &online
	p.HomeDERP = 7
	if !e.apply(&ipn.Notify{PeersChanged: []*tailcfg.Node{p}}) || !l.Current() || closed(l.Invalidated) {
		t.Fatal("benign full update revoked")
	}
}
