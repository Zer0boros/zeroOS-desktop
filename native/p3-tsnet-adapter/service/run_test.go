//go:build darwin

package service

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"tailscale.com/ipn"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

type runtimeFake struct {
	starts, closes                                         atomic.Int32
	startEntered, startRelease, closeEntered, closeRelease chan struct{}
	closeError                                             error
}

func (f *runtimeFake) Start() error {
	f.starts.Add(1)
	if f.startEntered != nil {
		close(f.startEntered)
	}
	if f.startRelease != nil {
		<-f.startRelease
	}
	return adapter.ErrUnavailable
}
func (f *runtimeFake) LocalClient() (adapter.Client, error) { panic("fixture unexpected LocalClient") }
func (f *runtimeFake) Listen(string, string) (net.Listener, error) {
	panic("fixture unexpected Listen")
}
func (f *runtimeFake) Close() error {
	f.closes.Add(1)
	if f.closeEntered != nil {
		close(f.closeEntered)
	}
	if f.closeRelease != nil {
		<-f.closeRelease
	}
	return f.closeError
}
func configPacket(c Config) []byte {
	pub, _ := c.Selection.SelfKey.MarshalText()
	return packet([]string{c.Selection.ServiceID, c.Selection.TailnetID, c.Selection.SelfStableID, string(pub), c.Directory, c.Hostname, c.ControlURL})
}
func waitChannel(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(2 * time.Second):
		t.Fatal("fixture wait")
	}
}
func serveTest(t *testing.T, r *Runner, c Config, ctx context.Context) (net.Conn, <-chan error) {
	t.Helper()
	parent, child := net.Pipe()
	done := make(chan error, 1)
	go func() { done <- r.Run(ctx, child, c.Selection.UnixPath) }()
	parent.SetDeadline(time.Now().Add(2 * time.Second))
	var hello [9]byte
	if _, err := io.ReadFull(parent, hello[:]); err != nil || string(hello[:]) != "ZP3BOOT1\n" {
		parent.Close()
		t.Fatal("hello", err)
	}
	if _, err := parent.Write(configPacket(c)); err != nil {
		parent.Close()
		t.Fatal("frame", err)
	}
	parent.SetDeadline(time.Time{})
	return parent, done
}
func TestRunnerRefusesBeforeStart(t *testing.T) {
	for _, mode := range []string{"bad-frame", "missing-state", "pre-cancelled", "extra-payload"} {
		t.Run(mode, func(t *testing.T) {
			c, _ := stateFixture(t)
			var calls atomic.Int32
			r := NewRunner(func(Config, ipn.StateStore) (adapter.Runtime, error) { calls.Add(1); return &runtimeFake{}, nil })
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if mode == "pre-cancelled" {
				cancel()
			}
			if mode == "missing-state" {
				os.Remove(filepath.Join(c.Directory, "tailscaled.state"))
			}
			parent, child := net.Pipe()
			defer parent.Close()
			done := make(chan error, 1)
			go func() { done <- r.Run(ctx, child, c.Selection.UnixPath) }()
			if mode != "pre-cancelled" {
				parent.SetDeadline(time.Now().Add(time.Second))
				var h [9]byte
				if _, err := io.ReadFull(parent, h[:]); err != nil {
					t.Fatal(err)
				}
				p := configPacket(c)
				switch mode {
				case "bad-frame":
					p[0] = 'X'
				case "extra-payload":
					p = append(p, 0)
					p[11]++
				}
				_, _ = parent.Write(p)
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("refusal returned success")
				}
			case <-time.After(2 * time.Second):
				t.Fatal("refusal timeout")
			}
			if calls.Load() != 0 {
				t.Fatal("factory reached")
			}
		})
	}
}
func TestRunnerDelayedSettlement(t *testing.T) {
	c, _ := stateFixture(t)
	f := &runtimeFake{startEntered: make(chan struct{}), startRelease: make(chan struct{}), closeEntered: make(chan struct{}), closeRelease: make(chan struct{})}
	r := NewRunner(func(Config, ipn.StateStore) (adapter.Runtime, error) { return f, nil })
	parent, done := serveTest(t, r, c, context.Background())
	waitChannel(t, f.startEntered)
	// A second Run cannot cancel or revive the first.
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if r.Run(cancelled, nil, c.Selection.UnixPath) == nil {
		t.Fatal("second Run")
	}
	parent.Close()
	if held, err := openState(c); err == nil {
		held.release()
		t.Fatal("lock released during Start")
	}
	select {
	case <-done:
		t.Fatal("reported retirement during Start")
	default:
	}
	close(f.startRelease)
	waitChannel(t, f.closeEntered)
	if held, err := openState(c); err == nil {
		held.release()
		t.Fatal("lock released during Close")
	}
	close(f.closeRelease)
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("settlement timeout")
	}
	held, err := openState(c)
	if err != nil {
		t.Fatal("guard after clean stop")
	}
	held.release()
	if f.starts.Load() != 1 || f.closes.Load() != 1 {
		t.Fatal("lifecycle counts")
	}
}
func TestRunnerExtraByteAndCancellation(t *testing.T) {
	for _, mode := range []string{"extra", "cancel", "eof"} {
		t.Run(mode, func(t *testing.T) {
			c, _ := stateFixture(t)
			f := &runtimeFake{startEntered: make(chan struct{}), startRelease: make(chan struct{})}
			r := NewRunner(func(Config, ipn.StateStore) (adapter.Runtime, error) { return f, nil })
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			parent, done := serveTest(t, r, c, ctx)
			defer parent.Close()
			waitChannel(t, f.startEntered)
			switch mode {
			case "extra":
				parent.Write([]byte{1})
			case "cancel":
				cancel()
			case "eof":
				parent.Close()
			}
			close(f.startRelease)
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Fatal("did not cancel")
			}
			if f.closes.Load() != 1 {
				t.Fatal("not retired")
			}
		})
	}
}
func TestParentChannelRefusesNonSocket(t *testing.T) {
	c, _ := stateFixture(t)
	f, err := os.Open(filepath.Join(c.Directory, "tailscaled.state"))
	if err != nil {
		t.Fatal(err)
	}
	if conn, err := ParentChannel(f); err == nil {
		conn.Close()
		t.Fatal("file accepted")
	}
	if _, err := f.Stat(); !errors.Is(err, os.ErrClosed) {
		t.Fatal("original descriptor not closed")
	}
}
func TestUnconfirmedChild(t *testing.T) {
	encoded := os.Getenv("P3_SERVICE_TEST_CHILD")
	if encoded == "" {
		return
	}
	var c Config
	if json.Unmarshal([]byte(encoded), &c) != nil {
		os.Exit(3)
	}
	f := &runtimeFake{closeError: adapter.ErrRetirement}
	r := NewRunner(func(Config, ipn.StateStore) (adapter.Runtime, error) { return f, nil })
	parent, done := serveTest(t, r, c, context.Background())
	defer parent.Close()
	if err := <-done; err != adapter.ErrRetirement {
		os.Exit(4)
	}
	runtime.GC()
	runtime.GC()
	fmt.Println("HELD")
	var b [1]byte
	os.Stdin.Read(b[:])
	os.Exit(0)
}
func TestUnconfirmedLockRetainedUntilProcessExit(t *testing.T) {
	c, _ := stateFixture(t)
	encoded, _ := json.Marshal(c)
	cmd := exec.Command(os.Args[0], "-test.run=^TestUnconfirmedChild$")
	cmd.Env = append(os.Environ(), "P3_SERVICE_TEST_CHILD="+string(encoded))
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if cmd.Start() != nil {
		t.Fatal("child start")
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	ready := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(out).ReadString('\n'); ready <- line }()
	select {
	case line := <-ready:
		if line != "HELD\n" {
			t.Fatal("child did not retain")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("child wait")
	}
	if held, err := openState(c); err == nil {
		held.release()
		t.Fatal("unconfirmed guard released")
	}
	in.Write([]byte{1})
	in.Close()
	if cmd.Wait() != nil {
		t.Fatal("child exit")
	}
	held, err := openState(c)
	if err != nil {
		t.Fatal("guard not freed at process exit")
	}
	held.release()
}
