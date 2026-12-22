//go:build ts_omit_logtail && ts_omit_peerapiserver

// Package edge binds the exact pinned SDK to the inactive adapter. Qualification
// compiles this package only; no real method has been executed by these tests.
package edge

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"tailscale.com/client/local"
	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

const HostedControlURL = "https://controlplane.tailscale.com"

var hostnamePattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

// Config is supplied by trusted setup/custody, not read from argv, environment,
// default state, or a new config provider. Store must be explicitly supplied.
// AuthKey is optional for already-provisioned supplied state. Supplying it does
// not authorize enrollment or publication; those remain separate operations.
type Config struct {
	Directory, Hostname, ControlURL string
	Store                           ipn.StateStore
	AuthKey                         string
}
type runtime struct {
	server             *tsnet.Server
	attempted, started bool
}
type client struct{ local *local.Client }

func New(s adapter.Selection, c Config) (adapter.Runtime, error) {
	if !s.Valid() || !filepath.IsAbs(c.Directory) || filepath.Clean(c.Directory) != c.Directory || len(c.Directory) > 4096 || strings.ContainsRune(c.Directory, 0) || !hostnamePattern.MatchString(c.Hostname) || c.ControlURL != HostedControlURL || c.Store == nil || !adapter.ValidEnrollmentKey(c.AuthKey) {
		return nil, adapter.ErrUnavailable
	}
	discard := func(string, ...any) {}
	return &runtime{server: &tsnet.Server{
		Dir: c.Directory, Store: c.Store, Hostname: c.Hostname, ControlURL: c.ControlURL,
		AuthKey: c.AuthKey, AdvertiseTags: []string{"tag:zeroos-server-" + s.ServiceID},
		Logf: discard, UserLogf: discard, RunWebClient: false, Tun: nil,
	}}, nil
}
func (r *runtime) Start() error {
	// Explicitly refuse upstream credential/control/interactive overrides. Never
	// read their values, mutate the environment, or return an SDK error containing
	// a URL/key. The eventual process owner must preserve an isolated environment.
	for _, name := range []string{"TS_AUTHKEY", "TS_AUTH_KEY", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE", "TS_CONTROL_URL", "TSNET_FORCE_LOGIN"} {
		if _, present := os.LookupEnv(name); present {
			return adapter.ErrUnavailable
		}
	}
	// Pinned Start may internally request interactive login on NeedsLogin. This
	// edge does not claim to disable that; admission requires the selected running
	// identity. A real starter/enrollment setup must resolve this before live use.
	r.attempted = true
	if r.server.Start() != nil {
		return adapter.ErrUnavailable
	}
	r.started = true
	return nil
}
func (r *runtime) LocalClient() (adapter.Client, error) {
	if !r.started {
		return nil, adapter.ErrUnavailable
	}
	c, err := r.server.LocalClient()
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	return &client{local: c}, nil
}
func (r *runtime) Listen(network, address string) (net.Listener, error) {
	if !r.started || network != "tcp" || address != ":443" {
		return nil, adapter.ErrUnavailable
	}
	l, err := r.server.Listen(network, address)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	return l, nil
}
func (r *runtime) Close() error {
	if !r.attempted {
		return nil
	}
	if r.server.Close() != nil {
		return adapter.ErrRetirement
	}
	return nil
}
func (c *client) WatchIPNBus(ctx context.Context, mask ipn.NotifyWatchOpt) (adapter.Watch, error) {
	if mask != adapter.WatchMask {
		return nil, adapter.ErrUnavailable
	}
	w, err := c.local.WatchIPNBus(ctx, mask)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	return &watch{inner: w}, nil
}
func (c *client) WhoIsProto(ctx context.Context, proto, addr string) (*apitype.WhoIsResponse, error) {
	if proto != "tcp" {
		return nil, adapter.ErrUnavailable
	}
	p, err := c.local.WhoIsProto(ctx, proto, addr)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	return p, nil
}

type watch struct{ inner *local.IPNBusWatcher }

func (w *watch) Next() (*ipn.Notify, error) {
	n, err := w.inner.Next()
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	return &n, nil
}
func (w *watch) Close() error {
	if w.inner.Close() != nil {
		return adapter.ErrRetirement
	}
	return nil
}
