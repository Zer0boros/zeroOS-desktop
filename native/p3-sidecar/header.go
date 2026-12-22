// Package relay is an inactive transport core. Only trusted composition supplies evidence.
package relay

import (
	"encoding/binary"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var ErrUnavailable = errors.New("P3 relay unavailable")
var nodeKeyPattern = regexp.MustCompile("^nodekey:[a-f0-9]{64}$")
var tagPattern = regexp.MustCompile("^tag:[a-z0-9-]{1,64}$")
var servicePattern = regexp.MustCompile("^srv[a-z2-7]{16}$")

// Peer is a copied observation, never caller-provided request identity.
type Peer struct {
	StableID   string
	NodeKey    string
	Tags       []string
	Authorized bool
	ExpiresAt  time.Time // zero means the evidence owner reports no key expiry
}

func validHeaderPeer(p Peer) bool {
	if len(p.StableID) == 0 || len(p.StableID) > 64 || !utf8.ValidString(p.StableID) || !nodeKeyPattern.MatchString(p.NodeKey) {
		return false
	}
	for _, r := range p.StableID {
		if r < 32 || r >= 127 && r <= 159 {
			return false
		}
	}
	if len(p.Tags) == 0 || len(p.Tags) > 102 {
		return false
	}
	seen := make(map[string]bool, len(p.Tags))
	for _, tag := range p.Tags {
		if !tagPattern.MatchString(tag) || seen[tag] {
			return false
		}
		seen[tag] = true
	}
	return len(strings.Join(p.Tags, ",")) <= 512
}

// EncodeHeader emits the existing exact four-TLV H1 frame; it grants no authority.
func EncodeHeader(id [16]byte, p Peer) ([]byte, error) {
	if !validHeaderPeer(p) {
		return nil, ErrUnavailable
	}
	values := [][]byte{id[:], []byte(p.StableID), []byte(p.NodeKey), []byte(strings.Join(p.Tags, ","))}
	size := 0
	for _, v := range values {
		size += 3 + len(v)
	}
	if size > 1024 {
		return nil, ErrUnavailable
	}
	out := make([]byte, 16+size)
	copy(out, []byte{13, 10, 13, 10, 0, 13, 10, 81, 85, 73, 84, 10, 0x21, 0})
	binary.BigEndian.PutUint16(out[14:16], uint16(size))
	offset := 16
	for i, v := range values {
		out[offset] = byte(0xe0 + i)
		binary.BigEndian.PutUint16(out[offset+1:offset+3], uint16(len(v)))
		copy(out[offset+3:], v)
		offset += 3 + len(v)
	}
	return out, nil
}
