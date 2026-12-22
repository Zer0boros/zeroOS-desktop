//go:build darwin

package service

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"path/filepath"
	"regexp"
	"unicode/utf16"
	"unicode/utf8"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

const EnrollmentFrameLimit = 8192
const EnrollmentResponseLimit = 4096

var enrollmentService = regexp.MustCompile(`^srv[a-z2-7]{16}$`)
var enrollmentGeneration = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`)

type EnrollmentConfig struct {
	Schema            int    `json:"schema"`
	Directory         string `json:"directory"`
	StoreID           string `json:"storeId"`
	ServiceID         string `json:"serverId"`
	Generation        string `json:"generation"`
	TailnetID         string `json:"expectedTailnetId"`
	Hostname          string `json:"hostname"`
	ReservationBase64 string `json:"reservationBase64url"`
	AuthKey           string `json:"authKey"`
	reservation       []byte
}
type enrollmentReservation struct {
	Schema     int    `json:"schema"`
	StoreID    string `json:"storeId"`
	ServiceID  string `json:"serverId"`
	Generation string `json:"generation"`
	TailnetID  string `json:"expectedTailnetId"`
	Hostname   string `json:"hostname"`
}

// All inputs here are flat closed objects. Scan before Unmarshal to retain duplicate keys.
func enrollmentJSON(raw []byte, names ...string) error {
	if !utf8.Valid(raw) {
		return adapter.ErrUnavailable
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	v, e := d.Token()
	if e != nil || v != json.Delim('{') {
		return adapter.ErrUnavailable
	}
	seen := map[string]bool{}
	for d.More() {
		v, e = d.Token()
		k, ok := v.(string)
		if e != nil || !ok || seen[k] {
			return adapter.ErrUnavailable
		}
		seen[k] = true
		var value json.RawMessage
		if d.Decode(&value) != nil {
			return adapter.ErrUnavailable
		}
		if k == "schema" && string(value) != "1" {
			return adapter.ErrUnavailable
		}
	}
	if v, e = d.Token(); e != nil || v != json.Delim('}') {
		return adapter.ErrUnavailable
	}
	if _, e = d.Token(); e != io.EOF || len(seen) != len(names) {
		return adapter.ErrUnavailable
	}
	for _, n := range names {
		if !seen[n] {
			return adapter.ErrUnavailable
		}
	}
	return nil
}
func DecodeEnrollment(r io.Reader) (EnrollmentConfig, error) {
	var c EnrollmentConfig
	var header [12]byte
	if _, e := io.ReadFull(r, header[:]); e != nil || string(header[:8]) != "ZP3ENR1\n" {
		return c, adapter.ErrUnavailable
	}
	n := binary.BigEndian.Uint32(header[8:])
	if n == 0 || n > EnrollmentFrameLimit {
		return c, adapter.ErrUnavailable
	}
	raw := make([]byte, n)
	if _, e := io.ReadFull(r, raw); e != nil {
		return c, adapter.ErrUnavailable
	}
	if enrollmentJSON(raw, "schema", "directory", "storeId", "serverId", "generation", "expectedTailnetId", "hostname", "reservationBase64url", "authKey") != nil || json.Unmarshal(raw, &c) != nil || !c.valid() {
		return EnrollmentConfig{}, adapter.ErrUnavailable
	}
	return c, nil
}
func (c *EnrollmentConfig) valid() bool {
	if c.Schema != 1 || !filepath.IsAbs(c.Directory) || filepath.Clean(c.Directory) != c.Directory || !plain(c.Directory, 4096) || c.StoreID == "" || len(utf16.Encode([]rune(c.StoreID))) > 80 || !enrollmentService.MatchString(c.ServiceID) || !enrollmentGeneration.MatchString(c.Generation) || !plain(c.TailnetID, 128) || c.Hostname != "zeroos-"+c.ServiceID || c.AuthKey == "" || len(c.AuthKey) > 512 || !adapter.ValidEnrollmentKey(c.AuthKey) {
		return false
	}
	raw, e := base64.RawURLEncoding.Strict().DecodeString(c.ReservationBase64)
	if e != nil || len(raw) == 0 || len(raw) > 1024 || base64.RawURLEncoding.EncodeToString(raw) != c.ReservationBase64 {
		return false
	}
	if enrollmentJSON(raw, "schema", "storeId", "serverId", "generation", "expectedTailnetId", "hostname") != nil {
		return false
	}
	var reserved enrollmentReservation
	if json.Unmarshal(raw, &reserved) != nil || reserved != (enrollmentReservation{1, c.StoreID, c.ServiceID, c.Generation, c.TailnetID, c.Hostname}) {
		return false
	}
	c.reservation = bytes.Clone(raw)
	return true
}

// Valid is also used by the concrete constructor; it grants no host authority.
func (c EnrollmentConfig) Valid() bool { return c.valid() }
