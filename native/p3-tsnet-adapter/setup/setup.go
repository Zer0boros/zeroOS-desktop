//go:build darwin

// Package setup performs local, one-shot preparation/checking only. It imports
// no edge/tsnet constructor and never enrolls, imports, resets or repairs state.
package setup

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/sys/unix"
	"zeroos.invalid/p3-tsnet-adapter/service"
)

var unavailable = errors.New("P3 setup unavailable")
var serviceID = regexp.MustCompile(`^srv[a-z2-7]{16}$`)
var uuid = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`)

// flat rejects duplicate keys (including escaped duplicates) before decoding.
func flat(raw []byte) (map[string]json.RawMessage, error) {
	if !utf8.Valid(raw) {
		return nil, unavailable
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	t, e := d.Token()
	if e != nil || t != json.Delim('{') {
		return nil, unavailable
	}
	m := map[string]json.RawMessage{}
	for d.More() {
		t, e = d.Token()
		k, ok := t.(string)
		if e != nil || !ok {
			return nil, unavailable
		}
		if _, seen := m[k]; seen {
			return nil, unavailable
		}
		var v json.RawMessage
		if d.Decode(&v) != nil {
			return nil, unavailable
		}
		m[k] = v
	}
	if t, e = d.Token(); e != nil || t != json.Delim('}') {
		return nil, unavailable
	}
	if _, e = d.Token(); e != io.EOF {
		return nil, unavailable
	}
	return m, nil
}
func str(m map[string]json.RawMessage, k string) string {
	var s string
	if json.Unmarshal(m[k], &s) != nil {
		return ""
	}
	return s
}
func exact(m map[string]json.RawMessage, names ...string) bool {
	if len(m) != len(names) {
		return false
	}
	for _, n := range names {
		if _, ok := m[n]; !ok {
			return false
		}
	}
	return true
}

// Run consumes bounded stdin through EOF. The parent owns its process deadline.
func Run(r io.Reader) (string, error) {
	return RunWithCapture(r, nil)
}

// RunWithCapture writes secret state only to the caller's separate private sink.
func RunWithCapture(r io.Reader, capture io.Writer) (string, error) {
	raw, e := io.ReadAll(io.LimitReader(r, 8193))
	if e != nil || len(raw) == 0 || len(raw) > 8192 {
		return "", unavailable
	}
	m, e := flat(raw)
	if e != nil {
		return "", unavailable
	}
	switch str(m, "operation") {
	case "prepare":
		if !exact(m, "operation", "directory") || prepare(str(m, "directory")) != nil {
			return "", unavailable
		}
		return "prepared", nil
	case "check-state", "capture-state":
		if !exact(m, "operation", "config") {
			return "", unavailable
		}
		encoded := str(m, "config")
		frame, e := base64.RawURLEncoding.Strict().DecodeString(encoded)
		if e != nil || base64.RawURLEncoding.EncodeToString(frame) != encoded {
			return "", unavailable
		}
		reader := bytes.NewReader(frame)
		c, e := service.DecodeConfig(reader, "/private/tmp/p3-check-state.sock")
		if e != nil || reader.Len() != 0 {
			return "", unavailable
		}
		if str(m, "operation") == "capture-state" {
			if capture == nil || service.CaptureState(c, capture) != nil {
				return "", unavailable
			}
			return "state-captured", nil
		}
		if service.CheckState(c) != nil {
			return "", unavailable
		}
		return "state-checked", nil
	case "renew-leaf":
		// Option A: a fresh leaf from the existing CA; same pin, same serverId, bundle.json untouched.
		if !exact(m, "operation", "directory") || RenewLeaf(str(m, "directory"), time.Now()) != nil {
			return "", unavailable
		}
		return "leaf-renewed", nil
	default:
		return "", unavailable
	}
}
func private(info os.FileInfo, dir bool) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	mode := os.FileMode(0600)
	if dir {
		mode = 0700
	}
	return ok && info.Mode().Perm() == mode && info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0 && st.Uid == uint32(os.Geteuid()) && ((dir && info.IsDir()) || (!dir && info.Mode().IsRegular() && st.Nlink == 1))
}
func intent(fd int) ([]byte, error) {
	n, e := unix.Openat(fd, "intent.json", unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if e != nil {
		return nil, unavailable
	}
	f := os.NewFile(uintptr(n), "intent")
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !private(st, false) || st.Size() < 1 || st.Size() > 1024 {
		return nil, unavailable
	}
	raw, e := io.ReadAll(io.LimitReader(f, 1025))
	if e != nil || len(raw) > 1024 || int64(len(raw)) != st.Size() {
		return nil, unavailable
	}
	m, e := flat(raw)
	if e != nil || !exact(m, "schema", "storeId", "serverId", "generation") || string(m["schema"]) != "1" || !serviceID.MatchString(str(m, "serverId")) || !uuid.MatchString(str(m, "generation")) {
		return nil, unavailable
	}
	store := str(m, "storeId")
	// Identity owns this textual ID: nonempty, at most80 JavaScript UTF-16 units.
	if len(store) == 0 || len(utf16.Encode([]rune(store))) > 80 {
		return nil, unavailable
	}
	return raw, nil
}
func prepare(dir string) error {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir || len(dir) > 4096 {
		return unavailable
	}
	real, e := filepath.EvalSymlinks(dir)
	if e != nil || real != dir {
		return unavailable
	}
	before, e := os.Lstat(dir)
	if e != nil || !private(before, true) {
		return unavailable
	}
	n, e := unix.Open(dir, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if e != nil {
		return unavailable
	}
	parent := os.NewFile(uintptr(n), "setup-slot")
	defer parent.Close()
	opened, e := parent.Stat()
	if e != nil || !os.SameFile(before, opened) {
		return unavailable
	}
	entries, e := parent.ReadDir(2)
	if (e != nil && e != io.EOF) || len(entries) != 1 || entries[0].Name() != "intent.json" {
		return unavailable
	}
	reserved, e := intent(n)
	if e != nil {
		return unavailable
	}
	material, e := generate()
	if e != nil {
		return unavailable
	}
	recheck := func() bool {
		current, e := os.Lstat(dir)
		real, re := filepath.EvalSymlinks(dir)
		i, ie := intent(n)
		return e == nil && re == nil && real == dir && private(current, true) && os.SameFile(before, current) && ie == nil && bytes.Equal(i, reserved)
	}
	if !recheck() {
		return unavailable
	}
	for _, name := range []string{"ca.pem", "ca-key.pem", "leaf.pem", "leaf-key.pem"} {
		fd, e := unix.Openat(n, name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
		if e != nil {
			return unavailable
		}
		f := os.NewFile(uintptr(fd), name)
		_, writeErr := f.Write(material[name])
		syncErr := f.Sync()
		closeErr := f.Close()
		if writeErr != nil || syncErr != nil || closeErr != nil {
			return unavailable
		}
	}
	if parent.Sync() != nil || !recheck() {
		return unavailable
	}
	return nil
}
func generate() (map[string][]byte, error) {
	caKey, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		return nil, e
	}
	leafKey, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		return nil, e
	}
	caSerial, e := randomSerial()
	if e != nil {
		return nil, e
	}
	leafSerial, e := randomSerial()
	if e != nil {
		return nil, e
	}
	now := time.Now().UTC().Truncate(time.Second)
	// One profile for setup and renewal (renew.go); values unchanged (setup_test.go TestPrepareActualTrust).
	ca, leaf := caTemplate(caSerial, now), leafTemplate(leafSerial, now)
	caDER, e := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if e != nil {
		return nil, e
	}
	leafDER, e := x509.CreateCertificate(rand.Reader, leaf, ca, &leafKey.PublicKey, caKey)
	if e != nil {
		return nil, e
	}
	caPK, e := x509.MarshalPKCS8PrivateKey(caKey)
	if e != nil {
		return nil, e
	}
	leafPK, e := x509.MarshalPKCS8PrivateKey(leafKey)
	if e != nil {
		return nil, e
	}
	out := map[string][]byte{"ca.pem": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}), "leaf.pem": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leafDER}), "ca-key.pem": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: caPK}), "leaf-key.pem": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: leafPK})}
	for n, b := range out {
		max := 65536
		if strings.HasSuffix(n, "key.pem") {
			max = 16384
		}
		if len(b) > max {
			return nil, unavailable
		}
	}
	return out, nil
}
