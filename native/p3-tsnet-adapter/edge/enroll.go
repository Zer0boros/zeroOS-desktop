//go:build darwin && ts_omit_logtail && ts_omit_peerapiserver

package edge

import (
	"context"
	"os"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
	adapter "zeroos.invalid/p3-tsnet-adapter"
	"zeroos.invalid/p3-tsnet-adapter/service"
)

type enrollmentRuntime struct {
	server             *tsnet.Server
	attempted, started bool
}

func NewEnrollment(c service.EnrollmentConfig, store ipn.StateStore) (service.EnrollmentRuntime, error) {
	if store == nil || !c.Valid() {
		return nil, adapter.ErrUnavailable
	}
	discard := func(string, ...any) {}
	return &enrollmentRuntime{server: &tsnet.Server{Dir: c.Directory, Store: store, Hostname: c.Hostname, ControlURL: HostedControlURL, AuthKey: c.AuthKey, AdvertiseTags: []string{"tag:zeroos-server-" + c.ServiceID}, Ephemeral: false, Logf: discard, UserLogf: discard, RunWebClient: false, Tun: nil}}, nil
}
func (r *enrollmentRuntime) Start() error {
	for _, name := range []string{"TS_AUTHKEY", "TS_AUTH_KEY", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE", "TS_CONTROL_URL", "TSNET_FORCE_LOGIN"} {
		if _, present := os.LookupEnv(name); present {
			return adapter.ErrUnavailable
		}
	}
	r.attempted = true
	if r.server.Start() != nil {
		return adapter.ErrUnavailable
	}
	r.started = true
	return nil
}
func (r *enrollmentRuntime) Watch(ctx context.Context) (adapter.Watch, error) {
	if !r.started {
		return nil, adapter.ErrUnavailable
	}
	c, e := r.server.LocalClient()
	if e != nil {
		return nil, adapter.ErrUnavailable
	}
	w, e := c.WatchIPNBus(ctx, ipn.NotifyInitialState|ipn.NotifyInitialStatus)
	if e != nil {
		return nil, adapter.ErrUnavailable
	}
	return &watch{inner: w}, nil
}
func (r *enrollmentRuntime) Status(ctx context.Context) (*ipnstate.Status, error) {
	if !r.started {
		return nil, adapter.ErrUnavailable
	}
	c, e := r.server.LocalClient()
	if e != nil {
		return nil, adapter.ErrUnavailable
	}
	s, e := c.StatusWithoutPeers(ctx)
	if e != nil {
		return nil, adapter.ErrUnavailable
	}
	return s, nil
}
func (r *enrollmentRuntime) Close() error {
	if !r.attempted {
		return nil
	}
	if r.server.Close() != nil {
		return adapter.ErrRetirement
	}
	return nil
}
