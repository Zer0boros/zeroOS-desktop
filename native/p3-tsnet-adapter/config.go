// Package adapter is inactive. Trusted composition supplies the selected identity;
// no account, state publication, enrollment or process owner is implemented here.
package adapter

import (
	"context"
	"errors"
	"net"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/types/key"
)

const MaxPeers = 1024

// StartupDeadline is ONE total budget from Start() through listen-ok (M1). It
// is never reset by notifications. Tests inject a shorter value per Adapter.
const StartupDeadline = 30 * time.Second

// WatchMask is used for BOTH the pre-baseline watch and the re-opened baseline
// watch. It deliberately omits ipn.NotifyPeerPatches, so per-field
// PeerChangedPatch deltas are not requested (A2); re-check whenever the pinned
// SDK version moves.
const WatchMask = ipn.NotifyInitialState | ipn.NotifyInitialStatus | ipn.NotifyPeerChanges

var ErrUnavailable = errors.New("P3 network evidence unavailable")
var ErrRetirement = errors.New("P3 runtime retirement unconfirmed")
var servicePattern = regexp.MustCompile(`^srv[a-z2-7]{16}$`)
var enrollmentPattern = regexp.MustCompile(`^tskey-auth-[A-Za-z0-9_-]{1,502}$`)

// ValidEnrollmentKey only checks the bounded enrollment-key input class. It
// does not authenticate a key or authorize enrollment. OAuth/query forms refuse.
func ValidEnrollmentKey(value string) bool {
	return value == "" || enrollmentPattern.MatchString(value)
}

var tagPattern = regexp.MustCompile(`^tag:[a-z0-9-]{1,64}$`)

// Selection is copied at construction. It must come from a trusted selected
// service publisher, never the first network peer or an ordinary Tailscale node.
type Selection struct {
	ServiceID, UnixPath, TailnetID, SelfStableID string
	SelfKey                                      key.NodePublic
}

func validText(s string, n int) bool {
	if len(s) == 0 || len(s) > n || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r < 32 || r >= 127 && r <= 159 {
			return false
		}
	}
	return true
}
func (s Selection) Valid() bool {
	return servicePattern.MatchString(s.ServiceID) && filepath.IsAbs(s.UnixPath) &&
		filepath.Clean(s.UnixPath) == s.UnixPath && len(s.UnixPath) <= 103 && !strings.ContainsRune(s.UnixPath, 0) &&
		validText(s.TailnetID, 128) && validText(s.SelfStableID, 64) && !s.SelfKey.IsZero()
}
func (s Selection) serverTag() string { return "tag:zeroos-server-" + s.ServiceID }
func (s Selection) phoneTag() string  { return "tag:zeroos-phone-" + s.ServiceID }

// These providers are trusted, single-owner and prompt-returning on Close.
// Context-bearing calls must settle on cancellation. Start has no cancellation;
// Stop cannot report clean retirement until it actually settles.
type Watch interface {
	Next() (*ipn.Notify, error)
	Close() error
}
type Client interface {
	WatchIPNBus(context.Context, ipn.NotifyWatchOpt) (Watch, error)
	WhoIsProto(context.Context, string, string) (*apitype.WhoIsResponse, error)
}
type Runtime interface {
	Start() error
	LocalClient() (Client, error)
	Listen(string, string) (net.Listener, error)
	Close() error
}
type Dial func(context.Context, string, string) (net.Conn, error)
