package adapter

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
	relay "zeroos.invalid/p3-sidecar"
)

func TestOnDropInstallRules(t *testing.T) {
	a, _, _ := fakeSetup(t)
	if a.OnDrop(nil) == nil || a.OnDrop(func(relay.Reason) {}) != nil || a.OnDrop(func(relay.Reason) {}) == nil {
		t.Fatal("install rules")
	}
	b, _, _ := fakeSetup(t)
	stop(t, b)
	if b.OnDrop(func(relay.Reason) {}) == nil {
		t.Fatal("installed after stop")
	}
}

// End to end through Adapter -> relay -> evidence with a real-control-shaped
// phone (MachineAuthorized omitted): K drop reports peer-missing, then the
// bus delivers the peer and the same shape is relayed (H).
func TestAdapterRealControlPhoneDropThenAdmit(t *testing.T) {
	a, r, w := fakeSetup(t)
	drops := make(chan relay.Reason, 8)
	if a.OnDrop(func(x relay.Reason) { drops <- x }) != nil {
		t.Fatal("hook")
	}
	phone7 := func() *tailcfg.Node { return realControlPeer(t, 7) }
	r.client.(*fakeClient).who = func(context.Context, string, string) (*apitype.WhoIsResponse, error) {
		return &apitype.WhoIsResponse{Node: phone7()}, nil
	}
	local, inspect := net.Pipe()
	defer inspect.Close()
	a.dial = func(context.Context, string, string) (net.Conn, error) { return local, nil }
	done := run(a, context.Background())
	w.updates <- baseline()
	wait(t, r.listenEntered)

	phone, server := net.Pipe()
	r.listener.incoming <- server
	select {
	case got := <-drops:
		if got != relay.ReasonPeerMissing {
			t.Fatalf("reason %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no drop reason")
	}
	phone.Close()

	w.updates <- &ipn.Notify{PeersChanged: []*tailcfg.Node{phone7()}}
	time.Sleep(20 * time.Millisecond)
	phone, server = net.Pipe()
	defer phone.Close()
	r.listener.incoming <- server
	inspect.SetReadDeadline(time.Now().Add(2 * time.Second))
	prefix := make([]byte, 16)
	if _, err := io.ReadFull(inspect, prefix); err != nil {
		t.Fatal("real-control phone not relayed: ", err)
	}
	if _, err := io.ReadFull(inspect, make([]byte, int(binary.BigEndian.Uint16(prefix[14:])))); err != nil {
		t.Fatal(err)
	}
	select {
	case x := <-drops:
		t.Fatalf("admitted phone reported %q", x)
	default:
	}
	stop(t, a)
	ended(t, done)
}
