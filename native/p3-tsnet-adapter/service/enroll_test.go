//go:build darwin

package service

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/views"
	"testing"
	"time"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

type enrollFake struct {
	store                                        ipn.StateStore
	data                                         map[ipn.StateKey][]byte
	status                                       *ipnstate.Status
	notify                                       []*ipn.Notify
	starts, closes                               atomic.Int32
	entered, release, closeEntered, closeRelease chan struct{}
	closeErr, startErr                           error
	onStart                                      func()
}

func (f *enrollFake) Start() error {
	f.starts.Add(1)
	if f.entered != nil {
		close(f.entered)
	}
	if f.release != nil {
		<-f.release
	}
	if f.onStart != nil {
		f.onStart()
	}
	for k, v := range f.data {
		if f.store.WriteState(k, v) != nil {
			return adapter.ErrUnavailable
		}
	}
	return f.startErr
}
func (f *enrollFake) Close() error {
	f.closes.Add(1)
	if f.closeEntered != nil {
		close(f.closeEntered)
	}
	if f.closeRelease != nil {
		<-f.closeRelease
	}
	return f.closeErr
}
func (f *enrollFake) Status(context.Context) (*ipnstate.Status, error) { return f.status, nil }

type enrollWatch struct {
	ctx    context.Context
	events []*ipn.Notify
}

func (w *enrollWatch) Next() (*ipn.Notify, error) {
	if len(w.events) > 0 {
		n := w.events[0]
		w.events = w.events[1:]
		return n, nil
	}
	<-w.ctx.Done()
	return nil, w.ctx.Err()
}
func (w *enrollWatch) Close() error { return nil }
func (f *enrollFake) Watch(ctx context.Context) (adapter.Watch, error) {
	return &enrollWatch{ctx, f.notify}, nil
}
func enrollFixture(t *testing.T) (EnrollmentConfig, *enrollFake) {
	t.Helper()
	base, e := os.MkdirTemp("/private/tmp", "p3-enroll-")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { os.RemoveAll(base) })
	storeID := "store café / β\n"
	hash := sha256.Sum256([]byte(storeID))
	slot := filepath.Join(base, ".zeroos-p3", hex.EncodeToString(hash[:]))
	dir := filepath.Join(slot, "node")
	if os.MkdirAll(dir, 0700) != nil {
		t.Fatal("directory")
	}
	c := EnrollmentConfig{Schema: 1, Directory: dir, StoreID: storeID, ServiceID: "srvabcdefghijklmnop", Generation: "12345678-1234-4123-8123-123456789abc", TailnetID: "tailnet-fixture", Hostname: "zeroos-srvabcdefghijklmnop", AuthKey: "tskey-auth-SYNTHETIC_ONLY_NOT_A_CREDENTIAL"}
	reserved := jsonBytes(enrollmentReservation{1, c.StoreID, c.ServiceID, c.Generation, c.TailnetID, c.Hostname})
	c.ReservationBase64 = base64.RawURLEncoding.EncodeToString(reserved)
	if !c.valid() {
		t.Fatal("config")
	}
	os.WriteFile(filepath.Join(slot, "intent.json"), jsonBytes(map[string]any{"schema": 1, "storeId": c.StoreID, "serverId": c.ServiceID, "generation": c.Generation}), 0600)
	selected, data := stateFixture(t)
	prefs := ipn.NewPrefs()
	if ipn.PrefsFromBytes(data["profile-test"], prefs) != nil {
		t.Fatal("prefs")
	}
	prefs.Hostname = c.Hostname
	data["profile-test"] = jsonBytes(prefs)
	tags := views.SliceOf([]string{"tag:zeroos-server-" + c.ServiceID})
	state := ipn.Running
	f := &enrollFake{data: data, status: &ipnstate.Status{BackendState: "Running", HaveNodeKey: true, CurrentTailnet: &ipnstate.TailnetStatus{StableID: tailcfg.StableTailnetID(c.TailnetID)}, Self: &ipnstate.PeerStatus{NodeID: 1, ID: tailcfg.StableNodeID(selected.Selection.SelfStableID), PublicKey: selected.Selection.SelfKey, Tags: &tags, HostName: c.Hostname}}, notify: []*ipn.Notify{{State: &state}}}
	return c, f
}
func enrollmentPacket(c EnrollmentConfig) []byte {
	raw := jsonBytes(c)
	h := make([]byte, 12)
	copy(h, "ZP3ENR1\n")
	binary.BigEndian.PutUint32(h[8:], uint32(len(raw)))
	return append(h, raw...)
}
func startEnroll(t *testing.T, c EnrollmentConfig, f *enrollFake) (net.Conn, <-chan error) {
	t.Helper()
	parent, child := net.Pipe()
	runner := NewEnrollmentRunner(func(_ EnrollmentConfig, s ipn.StateStore) (EnrollmentRuntime, error) { f.store = s; return f, nil })
	done := make(chan error, 1)
	go func() { done <- runner.Run(context.Background(), child) }()
	parent.SetDeadline(time.Now().Add(2 * time.Second))
	if _, e := parent.Write(enrollmentPacket(c)); e != nil {
		t.Fatal(e)
	}
	return parent, done
}
func runEnroll(t *testing.T, c EnrollmentConfig, f *enrollFake) ([]byte, error) {
	t.Helper()
	p, done := startEnroll(t, c, f)
	defer p.Close()
	raw, _ := io.ReadAll(p)
	return raw, <-done
}
func TestEnrollmentOwnsFreshStateAndPublicResult(t *testing.T) {
	c, f := enrollFixture(t)
	starting, login, auth := ipn.Starting, ipn.NeedsLogin, ipn.NeedsMachineAuth
	f.notify = append([]*ipn.Notify{{State: &starting}, {State: &login}, {State: &auth}}, f.notify...)
	raw, e := runEnroll(t, c, f)
	if e != nil {
		t.Fatal(e)
	}
	var result EnrollmentResult
	if json.Unmarshal(raw, &result) != nil || result.Schema != 1 || result.Node.TailnetID != c.TailnetID || result.Node.Hostname != c.Hostname || result.Reservation.Device == "" || result.Reservation.Inode == "" {
		t.Fatal("closed public result")
	}
	if bytes.Contains(raw, []byte(c.AuthKey)) {
		t.Fatal("secret response")
	}
	marker := filepath.Join(filepath.Dir(c.Directory), "node-enrollment.json")
	b, _ := os.ReadFile(marker)
	if !bytes.Equal(b, c.reservation) {
		t.Fatal("exact reservation bytes")
	}
	sum := sha256.Sum256(b)
	if result.Reservation.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatal("reservation receipt")
	}
	if f.starts.Load() != 1 || f.closes.Load() != 1 {
		t.Fatal("lifecycle")
	}
	selected, _, _ := enrollmentSelection(c, f.status)
	if CheckState(selected) != nil {
		t.Fatal("durable state")
	}
	for _, name := range []string{marker, filepath.Join(c.Directory, "tailscaled.state")} {
		b, _ := os.ReadFile(name)
		if bytes.Contains(b, []byte(c.AuthKey)) {
			t.Fatal("persisted auth key")
		}
	}
	before, _ := os.ReadFile(filepath.Join(c.Directory, "tailscaled.state"))
	again := *f
	again.starts = atomic.Int32{}
	again.closes = atomic.Int32{}
	if _, e = runEnroll(t, c, &again); e == nil || again.starts.Load() != 0 {
		t.Fatal("attempt replay")
	}
	after, _ := os.ReadFile(filepath.Join(c.Directory, "tailscaled.state"))
	if !bytes.Equal(before, after) {
		t.Fatal("replay wrote state")
	}
	os.Remove(filepath.Join(c.Directory, "tailscaled.state"))
	if _, e = runEnroll(t, c, &again); e == nil || again.starts.Load() != 0 {
		t.Fatal("lost-state replay")
	}
}
func TestEnrollmentProtocolRefusesClosedOrOversizedInput(t *testing.T) {
	c, _ := enrollFixture(t)
	for _, mode := range []string{"duplicate", "extra", "empty-key", "oauth-key", "wrong-reservation", "noncanonical", "wrong-generation", "oversized", "wrong-header", "truncated"} {
		t.Run(mode, func(t *testing.T) {
			x := c
			switch mode {
			case "empty-key":
				x.AuthKey = ""
			case "oauth-key":
				x.AuthKey = "tskey-client-synthetic"
			case "wrong-reservation":
				x.TailnetID = "elsewhere"
			case "noncanonical":
				x.ReservationBase64 += "="
			case "wrong-generation":
				x.Generation = "bad"
			}
			p := enrollmentPacket(x)
			raw := p[12:]
			switch mode {
			case "duplicate":
				raw = append([]byte(`{"schema":1,`), raw[1:]...)
			case "extra":
				raw = append([]byte(`{"extra":1,`), raw[1:]...)
			case "oversized":
				raw = bytes.Repeat([]byte(" "), 8193)
			case "wrong-header":
				p[0] = 'X'
			case "truncated":
				p = p[:len(p)-1]
			}
			if mode == "duplicate" || mode == "extra" || mode == "oversized" {
				binary.BigEndian.PutUint32(p[8:12], uint32(len(raw)))
				p = append(p[:12], raw...)
			}
			if _, e := DecodeEnrollment(bytes.NewReader(p)); e == nil {
				t.Fatal("accepted invalid frame")
			}
		})
	}
	p := enrollmentPacket(c)
	if _, e := DecodeEnrollment(bytes.NewReader(p)); e != nil {
		t.Fatal(e)
	}
}
func TestEnrollmentRefusesEvidenceAndSavedMismatch(t *testing.T) {
	for _, mode := range []string{"tailnet", "tag", "two-tags", "key", "expired", "expiry", "hostname", "auth-url", "browse", "unauthorized", "saved-hostname", "saved-node", "saved-key", "start-error"} {
		t.Run(mode, func(t *testing.T) {
			c, f := enrollFixture(t)
			switch mode {
			case "tailnet":
				f.status.CurrentTailnet.StableID = "wrong"
			case "tag":
				tags := views.SliceOf([]string{"tag:wrong"})
				f.status.Self.Tags = &tags
			case "two-tags":
				tags := views.SliceOf([]string{"tag:zeroos-server-" + c.ServiceID, "tag:other"})
				f.status.Self.Tags = &tags
			case "key":
				f.status.Self.PublicKey = key.NodePublic{}
			case "expired":
				f.status.Self.Expired = true
			case "expiry":
				old := time.Now().Add(-time.Second)
				f.status.Self.KeyExpiry = &old
			case "hostname":
				f.status.Self.HostName = "wrong"
			case "auth-url":
				f.status.AuthURL = "https://synthetic.invalid/login"
			case "browse":
				u := "https://synthetic.invalid/login"
				f.notify[0].BrowseToURL = &u
			case "unauthorized":
				f.notify[0].SelfChange = &tailcfg.Node{MachineAuthorized: false}
			case "saved-hostname", "saved-node", "saved-key":
				prefs := ipn.NewPrefs()
				ipn.PrefsFromBytes(f.data["profile-test"], prefs)
				if mode == "saved-hostname" {
					prefs.Hostname = "wrong"
				} else if mode == "saved-node" {
					prefs.Persist.NodeID = "wrong"
				} else {
					prefs.Persist.PrivateNodeKey = key.NewNode()
				}
				f.data["profile-test"] = jsonBytes(prefs)
			case "start-error":
				f.startErr = adapter.ErrUnavailable
			}
			raw, e := runEnroll(t, c, f)
			if e == nil || len(raw) != 0 || f.starts.Load() != 1 || f.closes.Load() != 1 {
				t.Fatal("refusal/retirement", e)
			}
			if _, e = os.Stat(filepath.Join(filepath.Dir(c.Directory), "node-enrollment.json")); e != nil {
				t.Fatal("lost attempt")
			}
		})
	}
}
func TestEnrollmentWaitsForStartAndCloseWithoutOverlap(t *testing.T) {
	c, f := enrollFixture(t)
	f.entered = make(chan struct{})
	f.release = make(chan struct{})
	f.closeEntered = make(chan struct{})
	f.closeRelease = make(chan struct{})
	p, done := startEnroll(t, c, f)
	waitChannel(t, f.entered)
	p.Close()
	if f.closes.Load() != 0 {
		t.Fatal("concurrent Close")
	}
	if g, e := captureStateGuard(Config{Directory: c.Directory}); e == nil {
		g.held.release()
		t.Fatal("lock lost during Start")
	}
	close(f.release)
	waitChannel(t, f.closeEntered)
	select {
	case <-done:
		t.Fatal("returned during Close")
	default:
	}
	if g, e := captureStateGuard(Config{Directory: c.Directory}); e == nil {
		g.held.release()
		t.Fatal("lock lost during Close")
	}
	close(f.closeRelease)
	if e := <-done; e == nil {
		t.Fatal("cancel success")
	}
	if g, e := captureStateGuard(Config{Directory: c.Directory}); e != nil {
		t.Fatal("clean retirement guard")
	} else {
		g.held.release()
	}
}
func TestEnrollmentReservationAndParentCustody(t *testing.T) {
	for _, mode := range []string{"reservation", "intent", "parent", "guard"} {
		t.Run(mode, func(t *testing.T) {
			c, f := enrollFixture(t)
			f.onStart = func() {
				name := filepath.Join(filepath.Dir(c.Directory), "node-enrollment.json")
				if mode == "intent" {
					name = filepath.Join(filepath.Dir(c.Directory), "intent.json")
				}
				if mode == "guard" {
					name = filepath.Join(c.Directory, "p3-runtime.lock")
				}
				if mode == "parent" {
					os.Rename(c.Directory, c.Directory+".retained")
					os.Mkdir(c.Directory, 0700)
					return
				}
				b, _ := os.ReadFile(name)
				os.Rename(name, name+".retained")
				os.WriteFile(name, b, 0600)
			}
			raw, e := runEnroll(t, c, f)
			if e == nil || len(raw) != 0 || f.closes.Load() != 1 {
				t.Fatal("custody drift admitted")
			}
		})
	}
}

func TestEnrollmentUnconfirmedChild(t *testing.T) {
	encoded := os.Getenv("P3_ENROLLMENT_TEST_CHILD")
	if encoded == "" {
		return
	}
	var c EnrollmentConfig
	if json.Unmarshal([]byte(encoded), &c) != nil {
		os.Exit(3)
	}
	c.AuthKey = "tskey-auth-SYNTHETIC_UNCONFIRMED"
	f := &enrollFake{startErr: adapter.ErrUnavailable, closeErr: adapter.ErrRetirement}
	raw, e := runEnroll(t, c, f)
	if e != adapter.ErrRetirement || len(raw) != 0 {
		os.Exit(4)
	}
	runtime.GC()
	runtime.GC()
	fmt.Println("HELD")
	var b [1]byte
	os.Stdin.Read(b[:])
	os.Exit(0)
}
func TestEnrollmentUnconfirmedGuardSurvivesUntilProcessDeath(t *testing.T) {
	c, _ := enrollFixture(t)
	public := c
	public.AuthKey = ""
	encoded, _ := json.Marshal(public)
	cmd := exec.Command(os.Args[0], "-test.run=^TestEnrollmentUnconfirmedChild$")
	cmd.Env = append(os.Environ(), "P3_ENROLLMENT_TEST_CHILD="+string(encoded))
	in, e := cmd.StdinPipe()
	if e != nil {
		t.Fatal(e)
	}
	out, e := cmd.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	exited := false
	t.Cleanup(func() {
		if !exited {
			cmd.Process.Kill()
			cmd.Wait()
		}
	})
	ready := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(out).ReadString('\n'); ready <- line }()
	select {
	case line := <-ready:
		if line != "HELD\n" {
			t.Fatal("missing retained guard")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("child did not report")
	}
	if held, e := captureStateGuard(Config{Directory: c.Directory}); e == nil {
		held.held.release()
		t.Fatal("unconfirmed enrollment released guard")
	}
	if _, e = in.Write([]byte{1}); e != nil {
		t.Fatal(e)
	}
	in.Close()
	if e = cmd.Wait(); e != nil {
		t.Fatal(e)
	}
	exited = true
	held, e := captureStateGuard(Config{Directory: c.Directory})
	if e != nil {
		t.Fatal("guard retained after positive exit", e)
	}
	held.held.release()
}
