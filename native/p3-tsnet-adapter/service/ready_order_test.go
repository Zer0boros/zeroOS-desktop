//go:build darwin

package service

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/views"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

type readyWatch struct {
	updates chan *ipn.Notify
	done    chan struct{}
	once    sync.Once
}

func (w *readyWatch) Next() (*ipn.Notify, error) {
	select {
	case n := <-w.updates:
		return n, nil
	case <-w.done:
		return nil, io.EOF
	}
}
func (w *readyWatch) Close() error { w.once.Do(func() { close(w.done) }); return nil }

type readyListener struct {
	done chan struct{}
	once sync.Once
}

func (l *readyListener) Accept() (net.Conn, error) { <-l.done; return nil, net.ErrClosed }
func (l *readyListener) Close() error              { l.once.Do(func() { close(l.done) }); return nil }
func (l *readyListener) Addr() net.Addr            { return &net.TCPAddr{} }

type readyClient struct {
	mu      sync.Mutex
	watches []*readyWatch
	n       int
}

func (c *readyClient) WatchIPNBus(context.Context, ipn.NotifyWatchOpt) (adapter.Watch, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.n >= len(c.watches) {
		return nil, errors.New("synthetic")
	}
	c.n++
	return c.watches[c.n-1], nil
}
func (c *readyClient) WhoIsProto(context.Context, string, string) (*apitype.WhoIsResponse, error) {
	return nil, errors.New("synthetic")
}

type readyRuntime struct{ client *readyClient }

func (r *readyRuntime) Start() error                         { return nil }
func (r *readyRuntime) LocalClient() (adapter.Client, error) { return r.client, nil }
func (r *readyRuntime) Listen(string, string) (net.Listener, error) {
	return &readyListener{done: make(chan struct{})}, nil
}
func (r *readyRuntime) Close() error { return nil }

func readyBaseline(c Config) *ipn.Notify {
	s := c.Selection
	running := ipn.Running
	tags := views.SliceOf([]string{"tag:zeroos-server-" + s.ServiceID})
	return &ipn.Notify{SessionID: "synthetic-session", State: &running, InitialStatus: &ipnstate.Status{
		BackendState: "Running", HaveNodeKey: true, CurrentTailnet: &ipnstate.TailnetStatus{StableID: tailcfg.StableTailnetID(s.TailnetID)},
		Self: &ipnstate.PeerStatus{NodeID: 1, ID: tailcfg.StableNodeID(s.SelfStableID), PublicKey: s.SelfKey, Tags: &tags},
	}}
}

// M5 contract: fd 4 carries ZP3BOOT1\n (child), then the config frame
// (parent), then exactly ZP3READY1\n (child) once, followed by the 69169 B4
// initial health frame. The child stays open; parent close is a clean stop.
func TestM5BootConfigReadyOrderAndHealth(t *testing.T) {
	c, _ := stateFixture(t)
	running := ipn.Running
	w1 := &readyWatch{updates: make(chan *ipn.Notify, 1), done: make(chan struct{})}
	w2 := &readyWatch{updates: make(chan *ipn.Notify, 1), done: make(chan struct{})}
	w1.updates <- &ipn.Notify{State: &running}
	w2.updates <- readyBaseline(c)
	r := NewRunner(func(Config, ipn.StateStore) (adapter.Runtime, error) {
		return &readyRuntime{client: &readyClient{watches: []*readyWatch{w1, w2}}}, nil
	})
	parent, child := net.Pipe()
	defer parent.Close()
	done := make(chan adapter.Code, 1)
	go func() { done <- r.RunCode(context.Background(), child, c.Selection.UnixPath) }()
	parent.SetDeadline(time.Now().Add(2 * time.Second))
	var hello [9]byte
	if _, err := io.ReadFull(parent, hello[:]); err != nil || string(hello[:]) != "ZP3BOOT1\n" {
		t.Fatal("boot", err)
	}
	if _, err := parent.Write(configPacket(c)); err != nil {
		t.Fatal("config", err)
	}
	var ready [10]byte
	if _, err := io.ReadFull(parent, ready[:]); err != nil || string(ready[:]) != "ZP3READY1\n" {
		t.Fatalf("ready %q %v", ready, err)
	}
	healthFrame := HealthFrame(adapter.ReadyHealth)
	health := make([]byte, len(healthFrame))
	if _, err := io.ReadFull(parent, health); err != nil || string(health) != healthFrame {
		t.Fatalf("initial health %q %v", health, err)
	}
	parent.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	var extra [1]byte
	if n, err := parent.Read(extra[:]); n != 0 || !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("unexpected bytes or close after initial health: %d %v", n, err)
	}
	parent.Close()
	select {
	case code := <-done:
		if code != adapter.CodeClean {
			t.Fatalf("code %d", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("stop")
	}
}

// M2 (service stages): config 11, state-lock 12, nil parent 10, no READY.
func TestM2ServiceStageCodes(t *testing.T) {
	for _, mode := range []string{"config", "state-lock", "parent"} {
		t.Run(mode, func(t *testing.T) {
			c, _ := stateFixture(t)
			r := NewRunner(func(Config, ipn.StateStore) (adapter.Runtime, error) {
				return &readyRuntime{client: &readyClient{}}, nil
			})
			if mode == "parent" {
				if code := r.RunCode(context.Background(), nil, c.Selection.UnixPath); code != adapter.CodeParentChannel {
					t.Fatalf("code %d", code)
				}
				return
			}
			if mode == "state-lock" {
				os.Remove(filepath.Join(c.Directory, "tailscaled.state"))
			}
			parent, child := net.Pipe()
			defer parent.Close()
			done := make(chan adapter.Code, 1)
			go func() { done <- r.RunCode(context.Background(), child, c.Selection.UnixPath) }()
			parent.SetDeadline(time.Now().Add(2 * time.Second))
			var h [9]byte
			io.ReadFull(parent, h[:])
			p := configPacket(c)
			if mode == "config" {
				p[0] = 'X'
			}
			parent.Write(p)
			select {
			case code := <-done:
				want := map[string]adapter.Code{"config": adapter.CodeConfig, "state-lock": adapter.CodeStateLock}[mode]
				if code != want {
					t.Fatalf("code %d want %d", code, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("timeout")
			}
		})
	}
}
