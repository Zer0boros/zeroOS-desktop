package relay

import "errors"

// Reason is one fixed drop-reason code (B1, build 69169). Codes come only from
// this closed list; no peer key, node name, address, tag value or SDK text is
// ever part of a reason. The Node parent (server/p3DropLog.ts) holds the same
// list and refuses anything else.
type Reason string

const (
	ReasonCapacity      Reason = "capacity"       // relay/lookup/evidence slots full
	ReasonUnavailable   Reason = "unavailable"    // evidence not current
	ReasonTimeout       Reason = "timeout"        // admission or lookup budget spent
	ReasonWhoIs         Reason = "whois"          // WhoIs failed or returned nothing
	ReasonShape         Reason = "shape"          // WhoIs node failed the identity shape check
	ReasonNotAuthorized Reason = "not-authorized" // explicit denial observed for this node
	ReasonExpired       Reason = "expired"        // node expired or key expiry passed
	ReasonTagMismatch   Reason = "tag-mismatch"   // not exactly the service phone tag
	ReasonPeerMissing   Reason = "peer-missing"   // WhoIs node never appeared in netmap evidence
	ReasonKeyMismatch   Reason = "key-mismatch"   // node key differs from netmap evidence
	ReasonIDMismatch    Reason = "id-mismatch"    // stable node ID differs from netmap evidence
	ReasonPeerChanged   Reason = "peer-changed"   // netmap changed under every lookup attempt
	ReasonLease         Reason = "lease"          // lease invalid or revoked before hand-off
	ReasonDial          Reason = "dial"           // local unix dial or header write failed
	ReasonInternal      Reason = "internal"       // random id or header encoding failed
)

// Reasons is the closed allowlist, in a fixed order.
var Reasons = []Reason{ReasonCapacity, ReasonUnavailable, ReasonTimeout, ReasonWhoIs, ReasonShape,
	ReasonNotAuthorized, ReasonExpired, ReasonTagMismatch, ReasonPeerMissing, ReasonKeyMismatch,
	ReasonIDMismatch, ReasonPeerChanged, ReasonLease, ReasonDial, ReasonInternal}

// ValidReason reports whether r is on the closed allowlist.
func ValidReason(r Reason) bool {
	for _, v := range Reasons {
		if r == v {
			return true
		}
	}
	return false
}

// Refusal is a lookup refusal that carries one fixed reason. errors.Is(err,
// ErrUnavailable) stays true, so callers that only test for refusal are unchanged.
type Refusal struct{ Reason Reason }

func (r *Refusal) Error() string        { return "P3 relay refused" }
func (r *Refusal) Is(target error) bool { return target == ErrUnavailable }

// Refuse returns a refusal error for an allowlisted reason (else "internal").
func Refuse(r Reason) error {
	if !ValidReason(r) {
		r = ReasonInternal
	}
	return &Refusal{Reason: r}
}

// ReasonOf returns the fixed reason carried by err, or "unavailable" for any
// other non-nil error (never error text).
func ReasonOf(err error) Reason {
	var r *Refusal
	if errors.As(err, &r) && ValidReason(r.Reason) {
		return r.Reason
	}
	return ReasonUnavailable
}
