//go:build darwin

package service

import (
	"context"
	"io"
	"net"
	"os"
	"sync/atomic"
	"time"

	"tailscale.com/ipn"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

const StartupTimeout = 5 * time.Second

type Factory func(Config, ipn.StateStore) (adapter.Runtime, error)
type Runner struct {
	factory Factory
	ran     atomic.Bool
}

func NewRunner(factory Factory) *Runner { return &Runner{factory: factory} }

// ParentChannel takes ownership of the inherited socket file, including errors.
func ParentChannel(file *os.File) (net.Conn, error) {
	if file == nil {
		return nil, adapter.ErrUnavailable
	}
	conn, err := net.FileConn(file)
	file.Close()
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	if _, ok := conn.(*net.UnixConn); !ok {
		conn.Close()
		return nil, adapter.ErrUnavailable
	}
	return conn, nil
}

// Run is one-shot. It blocks while owned providers are unsettled. On a returned
// ErrRetirement the raw writer-lock fd deliberately remains held until process
// death; the production caller must exit, never retry or claim clean shutdown.
func (r *Runner) Run(ctx context.Context, parent net.Conn, target string) error {
	_, err := r.run(ctx, parent, target)
	return err
}

// RunCode is Run returning the final M2 exit code instead of an error. Code 0
// is a clean stop (parent close, extra parent byte or signal); 23 means the
// writer lock stays held and the caller must exit.
func (r *Runner) RunCode(ctx context.Context, parent net.Conn, target string) adapter.Code {
	code, _ := r.run(ctx, parent, target)
	return code
}

func (r *Runner) run(ctx context.Context, parent net.Conn, target string) (adapter.Code, error) {
	if !r.ran.CompareAndSwap(false, true) {
		return adapter.CodeConfig, adapter.ErrUnavailable
	}
	if parent == nil {
		return adapter.CodeParentChannel, adapter.ErrUnavailable
	}
	defer parent.Close()
	if r.factory == nil {
		return adapter.CodeConfig, adapter.ErrUnavailable
	}
	if ctx.Err() != nil {
		return adapter.CodeClean, adapter.ErrUnavailable
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// fail maps a pre-adapter failure: cancellation is a clean stop.
	fail := func(c adapter.Code) (adapter.Code, error) {
		if ctx.Err() != nil {
			return adapter.CodeClean, adapter.ErrUnavailable
		}
		return c, adapter.ErrUnavailable
	}
	unwatch := context.AfterFunc(ctx, func() { parent.Close() })
	defer unwatch()
	if parent.SetDeadline(time.Now().Add(StartupTimeout)) != nil {
		return fail(adapter.CodeParentChannel)
	}
	if n, err := io.WriteString(parent, "ZP3BOOT1\n"); err != nil || n != 9 {
		return fail(adapter.CodeParentChannel)
	}
	config, err := DecodeConfig(parent, target)
	if err != nil || ctx.Err() != nil {
		return fail(adapter.CodeConfig)
	}
	if parent.SetDeadline(time.Time{}) != nil {
		return fail(adapter.CodeParentChannel)
	}
	// 69169 B1: drop frames share fd 4 but are written only while the relay
	// serves, i.e. after READY. Closed after the parent (defer order).
	drops := newDropWriter(parent)
	defer drops.Close()
	monitor := make(chan struct{})
	go func() { defer close(monitor); var extra [1]byte; _, _ = parent.Read(extra[:]); cancel() }()
	defer func() { parent.Close(); <-monitor }()
	state, err := openState(config)
	if err != nil {
		return fail(adapter.CodeStateLock)
	}
	clean := true
	defer func() {
		if clean {
			state.release()
		}
	}()
	if ctx.Err() != nil {
		return fail(adapter.CodeClean)
	}
	runtime, err := r.factory(config, state.store)
	if err != nil || runtime == nil {
		return fail(adapter.CodeConfig)
	}
	service, err := adapter.New(config.Selection, runtime, (&net.Dialer{}).DialContext)
	if err != nil {
		return fail(adapter.CodeConfig)
	}
	// M5: READY is written once after BOOT and the config frame; 69169 B1 drop
	// frames may follow it, never precede it.
	if service.OnReady(func() bool { return writeReady(parent) }) != nil || service.OnDrop(drops.Report) != nil || service.OnHealth(drops.Health) != nil {
		return fail(adapter.CodeConfig)
	}
	result := service.Run(ctx)
	if service.Stop(context.Background()) != nil {
		clean = false
		return adapter.CodeRetirementUnconfirmed, adapter.ErrRetirement
	}
	if ctx.Err() != nil {
		return adapter.CodeClean, nil
	}
	if result != nil {
		return service.FailureCode(), adapter.ErrUnavailable
	}
	return adapter.CodeClean, nil
}
