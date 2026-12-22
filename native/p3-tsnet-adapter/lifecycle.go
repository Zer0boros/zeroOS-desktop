package adapter

import (
	"context"
	"net"
	"sync"
	"time"

	"tailscale.com/ipn"
	relay "zeroos.invalid/p3-sidecar"
)

// Adapter owns exactly one supplied runtime. It has no restart or adoption path.
type Adapter struct {
	selection  Selection
	runtime    Runtime
	dial       Dial
	evidence   *evidence
	mu         sync.Mutex
	state      uint8 // idle, running, terminal
	ctx        context.Context
	cancel     context.CancelFunc
	done       chan struct{}
	retirement error
	deadline   time.Duration      // M1 total budget; StartupDeadline unless a test injects one
	onReady    func() bool        // M5 hook, called at most once after baseline AND listen
	onDrop     func(relay.Reason) // 69169 B1: fixed drop reasons, only while serving
	onHealth   func(Health)       // 69169 B4: closed health report, only after ready, on change
	health     Health             // last classified health (ReadyHealth until the SDK reports)
	sentHealth Health             // last report handed to onHealth
	ready      bool               // ready hook succeeded; later losses are post-ready (22)
	code       Code               // M2: first recorded cause wins
	coded      bool
}

func New(s Selection, r Runtime, d Dial) (*Adapter, error) {
	if !s.Valid() || r == nil || d == nil {
		return nil, ErrUnavailable
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Adapter{selection: s, runtime: r, dial: d, evidence: newEvidence(s), health: ReadyHealth, ctx: ctx, cancel: cancel, done: make(chan struct{}), deadline: StartupDeadline}, nil
}

// OnReady installs the single readiness hook before Run. It is invoked at most
// once, only after the strict baseline passed and :443 Listen succeeded. A
// false result is a parent-channel failure (code 10) and stops the adapter.
func (a *Adapter) OnReady(f func() bool) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.state != 0 || a.onReady != nil || f == nil {
		return ErrUnavailable
	}
	a.onReady = f
	return nil
}

// OnDrop installs the single drop-reason sink before Run (69169 B1). It gets
// one fixed relay.Reason per refused phone connection, only after the ready
// hook; it must not block and has no lifecycle authority.
func (a *Adapter) OnDrop(f func(relay.Reason)) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.state != 0 || a.onDrop != nil || f == nil {
		return ErrUnavailable
	}
	a.onDrop = f
	return nil
}

// OnHealth installs the single health sink before Run (69169 B4). It gets the
// closed Health report once right after the ready hook and again on every
// change; it must not block and has no lifecycle authority.
func (a *Adapter) OnHealth(f func(Health)) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.state != 0 || a.onHealth != nil || f == nil {
		return ErrUnavailable
	}
	a.onHealth = f
	return nil
}

// observeHealth records a classified report and forwards it when it changed
// and the ready hook already succeeded.
func (a *Adapter) observeHealth(h Health, seen bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if seen {
		a.health = h
	}
	if a.onHealth != nil && a.ready && a.health != a.sentHealth {
		// Called under the lock so reports keep their order; the sink only queues.
		a.sentHealth = a.health
		a.onHealth(a.health)
	}
}

// Code reports the first recorded stop cause. CodeClean when none was recorded
// or the stop was a parent cancellation.
func (a *Adapter) Code() Code {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.code
}

// fail records the cause (first wins, and only while not yet terminal) and stops.
func (a *Adapter) fail(c Code) {
	a.mu.Lock()
	if !a.coded && a.state != 2 {
		a.coded = true
		a.code = c
	}
	a.mu.Unlock()
	a.stop()
}

// lossCode classifies an evidence refusal by phase: before the ready hook it
// is a baseline refusal, after it a post-ready refusal.
func (a *Adapter) lossCode() Code {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.ready {
		return CodePostReadyRefusal
	}
	return CodeBaselineRefused
}
func (a *Adapter) stop() {
	a.mu.Lock()
	idle := a.state == 0
	a.state = 2
	a.coded = true // any later cause is a consequence of this stop
	a.evidence.invalidate()
	a.cancel()
	if idle {
		close(a.done)
	}
	a.mu.Unlock()
}

// Stop revokes immediately. Deadline is an unconfirmed stop, never permission to
// reuse the runtime. Start/Listen cannot be forcibly cancelled by this adapter.
func (a *Adapter) Stop(ctx context.Context) error {
	a.stop()
	select {
	case <-a.done:
		a.mu.Lock()
		defer a.mu.Unlock()
		return a.retirement
	case <-ctx.Done():
		return ctx.Err()
	}
}

// preBaseline classifies one notification on the FIRST watch, before Running.
// Only NoState/Starting and notifications without State/ErrMessage/BrowseToURL
// are tolerated; they are ignored and nothing is retained.
func preBaseline(n *ipn.Notify) (running bool, fatal Code) {
	switch {
	case n == nil:
		return false, CodeBaselineRefused
	case n.ErrMessage != nil:
		return false, CodeErrMessage
	case n.BrowseToURL != nil && *n.BrowseToURL != "":
		return false, CodeNeedsLogin
	case len(n.PeerChangedPatch) > 0:
		// Not requested by WatchMask; fail closed. Re-check on SDK version moves.
		return false, CodeBaselineRefused
	case len(n.PeersChanged)+len(n.PeersRemoved) > MaxPeers:
		return false, CodeBaselineRefused
	case n.State == nil:
		return false, 0
	}
	switch *n.State {
	case ipn.NoState, ipn.Starting:
		return false, 0
	case ipn.Running:
		return true, 0
	case ipn.NeedsLogin:
		return false, CodeNeedsLogin
	case ipn.NeedsMachineAuth:
		return false, CodeNeedsMachineAuth
	case ipn.Stopped, ipn.InUseOtherUser:
		return false, CodeStopped
	}
	return false, CodeBaselineRefused
}

func (a *Adapter) Run(ctx context.Context) error {
	a.mu.Lock()
	if a.state != 0 {
		a.mu.Unlock()
		return ErrUnavailable
	}
	// Claim this one-shot run before inspecting cancellation. A second Run,
	// including a cancelled one, cannot cancel somebody else's active run.
	if ctx.Err() != nil {
		a.state = 2
		a.evidence.invalidate()
		a.cancel()
		close(a.done)
		a.mu.Unlock()
		return ErrUnavailable
	}
	a.state = 1
	a.mu.Unlock()
	stopParent := context.AfterFunc(ctx, a.stop)
	defer stopParent()
	stopEvidence := context.AfterFunc(a.evidence.ctx, func() { a.fail(a.lossCode()) })
	defer stopEvidence()
	var w Watch
	var watchDone chan struct{}
	var closeWatch func()
	var listener net.Listener
	var engine *relay.Engine
	var started bool
	defer func() {
		a.stop()
		if engine != nil {
			engine.Stop(context.Background())
		} else if listener != nil {
			listener.Close()
		}
		if closeWatch != nil {
			closeWatch()
		} else if w != nil {
			w.Close()
		}
		if watchDone != nil {
			<-watchDone
		}
		a.evidence.workers.Wait()
		// Close is never concurrent with Start or Listen, even after cancellation.
		if started && a.runtime.Close() != nil {
			a.mu.Lock()
			a.retirement = ErrRetirement
			a.mu.Unlock()
		}
		close(a.done)
	}()
	if a.ctx.Err() != nil {
		return ErrUnavailable
	}
	// M1: one total deadline from Start() through listen-ok, never reset.
	timer := time.AfterFunc(a.deadline, func() { a.fail(CodeWaitDeadline) })
	defer timer.Stop()
	started = true
	if a.runtime.Start() != nil {
		a.fail(CodeStart)
		return ErrUnavailable
	}
	if a.ctx.Err() != nil {
		return ErrUnavailable
	}
	client, err := a.runtime.LocalClient()
	if err != nil || client == nil {
		a.fail(CodeStart)
		return ErrUnavailable
	}
	if a.ctx.Err() != nil {
		return ErrUnavailable
	}
	a.evidence.client = client
	// Phase 1: wait for Running on a first watch. Nothing from it is retained.
	if !a.waitRunning(client) {
		return ErrUnavailable
	}
	// Phase 2: a fresh watch with the SAME mask, so its first notification
	// carries InitialStatus for the existing strict baseline (evidence.apply),
	// which runs unchanged. A flip back from Running there is a refusal (20).
	w, err = client.WatchIPNBus(a.ctx, WatchMask)
	if err != nil || w == nil {
		a.fail(CodeWatch)
		return ErrUnavailable
	}
	if a.ctx.Err() != nil {
		return ErrUnavailable
	}
	watchDone = make(chan struct{})
	var watchClose sync.Once
	closeWatch = func() { watchClose.Do(func() { w.Close() }) }
	stopWatch := context.AfterFunc(a.ctx, closeWatch)
	defer stopWatch()
	go func() {
		defer close(watchDone)
		for {
			n, err := w.Next()
			if err != nil {
				a.fail(CodeWatch)
				return
			}
			if !a.evidence.apply(n) {
				a.fail(a.lossCode())
				return
			}
			if h, ok := ClassifyHealth(n.Health); ok {
				a.observeHealth(h, true)
			}
		}
	}()
	select {
	case <-a.evidence.ready:
	case <-a.ctx.Done():
		return ErrUnavailable
	}
	if !a.evidence.Current() {
		a.fail(CodeBaselineRefused)
		return ErrUnavailable
	}
	if a.ctx.Err() != nil {
		return ErrUnavailable
	}
	listener, err = a.runtime.Listen("tcp", ":443")
	if a.ctx.Err() != nil {
		return ErrUnavailable
	}
	if err != nil || listener == nil {
		a.fail(CodeListen)
		return ErrUnavailable
	}
	if !a.evidence.Current() {
		a.fail(CodeBaselineRefused)
		return ErrUnavailable
	}
	a.mu.Lock()
	drop := a.onDrop
	a.mu.Unlock()
	engine, err = relay.New(relay.Config{ServiceID: a.selection.ServiceID, UnixPath: a.selection.UnixPath, Listener: listener, Evidence: a.evidence, Dial: a.dial, Drop: drop})
	if err != nil {
		a.fail(CodeListen)
		return ErrUnavailable
	}
	// listen-ok: the deadline ends here. If it already fired, the stop wins.
	if !timer.Stop() || a.ctx.Err() != nil {
		return ErrUnavailable
	}
	a.mu.Lock()
	hook := a.onReady
	a.mu.Unlock()
	if hook != nil {
		if !hook() {
			a.fail(CodeParentChannel)
			return ErrUnavailable
		}
		a.mu.Lock()
		a.ready = true
		a.mu.Unlock()
		a.observeHealth(Health{}, false) // B4: the first report, right after READY
	}
	if !a.evidence.Current() || a.ctx.Err() != nil {
		return ErrUnavailable
	}
	// N1: an Engine.Serve error is only reachable after the ready hook (or with
	// no hook), so it is classified by phase: 22 after ready, 20 before.
	if err := engine.Serve(a.ctx); err != nil {
		if a.ctx.Err() == nil {
			a.fail(a.lossCode())
		}
		return err
	}
	return nil
}

// FailureCode is the code for a failed Run (non-nil result, no cancellation):
// the recorded cause, or, when none was recorded, the phase code (20 before
// the ready frame, 22 after it), never 22 before ready.
func (a *Adapter) FailureCode() Code {
	if c := a.Code(); c != CodeClean {
		return c
	}
	return a.lossCode()
}

// waitRunning consumes the first watch until Running, then closes it. Any
// fatal state/field, watch error/EOF, the deadline or cancellation fails.
func (a *Adapter) waitRunning(client Client) bool {
	first, err := client.WatchIPNBus(a.ctx, WatchMask)
	if err != nil || first == nil {
		if a.ctx.Err() == nil {
			a.fail(CodeWatch)
		}
		return false
	}
	var once sync.Once
	closeFirst := func() { once.Do(func() { first.Close() }) }
	defer closeFirst()
	unwatch := context.AfterFunc(a.ctx, closeFirst)
	defer unwatch()
	for {
		if a.ctx.Err() != nil {
			return false
		}
		n, err := first.Next()
		if a.ctx.Err() != nil {
			return false
		}
		if err != nil {
			a.fail(CodeWatch)
			return false
		}
		running, fatal := preBaseline(n)
		if fatal != 0 {
			a.fail(fatal)
			return false
		}
		if running {
			closeFirst()
			return a.ctx.Err() == nil
		}
	}
}
