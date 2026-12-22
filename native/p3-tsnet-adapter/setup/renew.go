// Leaf renewal under the existing CA (option A). Portable on purpose (no build tag): it uses only the standard
// library, so its tests run on any host. It never creates a CA, never changes ca.pem, ca-key.pem, leaf.pem,
// leaf-key.pem, intent.json or bundle.json, and never writes key material anywhere but the 0600 renewal file.
package setup

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// LeafRenewalName holds one CERTIFICATE block then one PRIVATE KEY block. It is replaced atomically via
// LeafRenewalTemp (same directory, rename(2)), so a reader sees the old pair or the new pair, never a mix.
const LeafRenewalName = "leaf-renewal.pem"
const LeafRenewalTemp = "leaf-renewal.pem.tmp"
const leafHost = "zeroos.home.arpa"
const leafLifetime = 90 * 24 * time.Hour

var renewUnavailable = errors.New("P3 leaf renewal unavailable")

func caTemplate(serial *big.Int, now time.Time) *x509.Certificate {
	return &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "zeroOS P3 service CA"}, NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(3650 * 24 * time.Hour), IsCA: true, BasicConstraintsValid: true, MaxPathLen: 0, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign, SignatureAlgorithm: x509.ECDSAWithSHA256}
}

// leafTemplate is the single leaf profile for setup and renewal: same subject, SAN, key usage and lifetime.
func leafTemplate(serial *big.Int, now time.Time) *x509.Certificate {
	return &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "zeroOS P3 service"}, NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(leafLifetime), BasicConstraintsValid: true, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, DNSNames: []string{leafHost}, SignatureAlgorithm: x509.ECDSAWithSHA256}
}

func randomSerial() (*big.Int, error) {
	limit := new(big.Int).Lsh(big.NewInt(1), 128)
	for {
		n, e := rand.Int(rand.Reader, limit)
		if e != nil {
			return nil, e
		}
		if n.Sign() > 0 {
			return n, nil
		}
	}
}

func ownedPrivate(info os.FileInfo, dir bool) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	mode := os.FileMode(0600)
	if dir {
		mode = 0700
	}
	return ok && info.Mode().Perm() == mode && info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0 && st.Uid == uint32(os.Geteuid()) && ((dir && info.IsDir()) || (!dir && info.Mode().IsRegular() && st.Nlink == 1))
}

func readPrivate(dir, name string, max int64) ([]byte, error) {
	f, e := os.OpenFile(filepath.Join(dir, name), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if e != nil {
		return nil, renewUnavailable
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !ownedPrivate(st, false) || st.Size() < 1 || st.Size() > max {
		return nil, renewUnavailable
	}
	b, e := io.ReadAll(io.LimitReader(f, max+1))
	if e != nil || int64(len(b)) != st.Size() {
		return nil, renewUnavailable
	}
	return b, nil
}

func onePEM(b []byte, kind string) ([]byte, error) {
	p, rest := pem.Decode(b)
	if p == nil || p.Type != kind || len(bytes.TrimSpace(rest)) != 0 {
		return nil, renewUnavailable
	}
	return p.Bytes, nil
}

func zero(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

// RenewLeaf signs a fresh leaf (new P-256 key, same profile) with the slot's existing CA and installs it as
// LeafRenewalName. The CA certificate, its key and the phone's CA-SPKI pin are unchanged.
func RenewLeaf(dir string, now time.Time) error {
	now = now.UTC().Truncate(time.Second)
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir || len(dir) > 4096 {
		return renewUnavailable
	}
	if real, e := filepath.EvalSymlinks(dir); e != nil || real != dir {
		return renewUnavailable
	}
	if st, e := os.Lstat(dir); e != nil || !ownedPrivate(st, true) {
		return renewUnavailable
	}
	caPEM, e := readPrivate(dir, "ca.pem", 65536)
	if e != nil {
		return e
	}
	caKeyPEM, e := readPrivate(dir, "ca-key.pem", 16384)
	if e != nil {
		return e
	}
	defer zero(caKeyPEM)
	originalPEM, e := readPrivate(dir, "leaf.pem", 65536)
	if e != nil {
		return e
	}
	caDER, e := onePEM(caPEM, "CERTIFICATE")
	if e != nil {
		return e
	}
	ca, e := x509.ParseCertificate(caDER)
	if e != nil || !ca.IsCA || !ca.BasicConstraintsValid || ca.KeyUsage&x509.KeyUsageCertSign == 0 || now.Before(ca.NotBefore) || !now.Before(ca.NotAfter) {
		return renewUnavailable
	}
	keyDER, e := onePEM(caKeyPEM, "PRIVATE KEY")
	if e != nil {
		return e
	}
	defer zero(keyDER)
	parsed, e := x509.ParsePKCS8PrivateKey(keyDER)
	caKey, ok := parsed.(*ecdsa.PrivateKey)
	caPub, pubOK := ca.PublicKey.(*ecdsa.PublicKey)
	if e != nil || !ok || !pubOK || caKey.Curve != elliptic.P256() || !caKey.PublicKey.Equal(caPub) {
		return renewUnavailable
	}
	originalDER, e := onePEM(originalPEM, "CERTIFICATE")
	if e != nil {
		return e
	}
	original, e := x509.ParseCertificate(originalDER)
	if e != nil || original.CheckSignatureFrom(ca) != nil || len(original.DNSNames) != 1 || original.DNSNames[0] != leafHost {
		return renewUnavailable // same CA and same name as the leaf the phones first saw, or nothing
	}
	// D-2: only replace nothing, or a pair this helper could have written (stale or current). A tampered or invalid
	// file is evidence: it is never overwritten here (zeroOS moves it aside first; with no room it stays in place).
	if !replaceable(dir, ca) {
		return renewUnavailable
	}
	leafKey, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		return renewUnavailable
	}
	serial, e := randomSerial()
	if e != nil {
		return renewUnavailable
	}
	template := leafTemplate(serial, now)
	if template.NotAfter.After(ca.NotAfter) {
		template.NotAfter = ca.NotAfter
	}
	leafDER, e := x509.CreateCertificate(rand.Reader, template, ca, &leafKey.PublicKey, caKey)
	if e != nil {
		return renewUnavailable
	}
	leaf, e := x509.ParseCertificate(leafDER)
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	if e != nil {
		return renewUnavailable
	}
	if _, e = leaf.Verify(x509.VerifyOptions{DNSName: leafHost, Roots: roots, CurrentTime: now, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); e != nil {
		return renewUnavailable
	}
	leafPK, e := x509.MarshalPKCS8PrivateKey(leafKey)
	if e != nil {
		return renewUnavailable
	}
	defer zero(leafPK)
	out := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leafDER}), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: leafPK})...)
	defer zero(out)
	if len(out) > 65536+16384 {
		return renewUnavailable
	}
	return installRenewal(dir, out)
}

// replaceable reports whether LeafRenewalName is absent, or exactly one CERTIFICATE then one PRIVATE KEY block: an
// owned 0600 regular file holding a non-CA leaf signed by this CA for leafHost only, serverAuth only, with the
// matching key. Its validity window is deliberately ignored: an expired or not-yet-valid renewal (Mac off past its
// end, or a clock step) is a superseded pair from this same CA and is replaced atomically, never moved aside.
func replaceable(dir string, ca *x509.Certificate) bool {
	st, e := os.Lstat(filepath.Join(dir, LeafRenewalName))
	if errors.Is(e, os.ErrNotExist) {
		return true
	}
	if e != nil || !ownedPrivate(st, false) {
		return false
	}
	b, e := readPrivate(dir, LeafRenewalName, 65536+16384)
	if e != nil {
		return false
	}
	defer zero(b)
	certBlock, rest := pem.Decode(b)
	if certBlock == nil || certBlock.Type != "CERTIFICATE" || len(certBlock.Headers) != 0 {
		return false
	}
	keyBlock, tail := pem.Decode(rest)
	if keyBlock == nil || keyBlock.Type != "PRIVATE KEY" || len(keyBlock.Headers) != 0 || len(bytes.TrimSpace(tail)) != 0 {
		return false
	}
	defer zero(keyBlock.Bytes)
	c, e := x509.ParseCertificate(certBlock.Bytes)
	if e != nil || c.IsCA || bytes.Equal(c.Raw, ca.Raw) || c.CheckSignatureFrom(ca) != nil || len(c.DNSNames) != 1 || c.DNSNames[0] != leafHost ||
		len(c.IPAddresses)+len(c.URIs)+len(c.EmailAddresses) != 0 || len(c.ExtKeyUsage) != 1 || c.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth || len(c.UnknownExtKeyUsage) != 0 {
		return false
	}
	parsed, e := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	key, ok := parsed.(*ecdsa.PrivateKey)
	pub, pubOK := c.PublicKey.(*ecdsa.PublicKey)
	return e == nil && ok && pubOK && key.Curve == elliptic.P256() && key.PublicKey.Equal(pub)
}

func installRenewal(dir string, out []byte) error {
	temp, final := filepath.Join(dir, LeafRenewalTemp), filepath.Join(dir, LeafRenewalName)
	// A temp left by an interrupted run is ours (same slot, 0600 regular file); anything else refuses.
	if st, e := os.Lstat(temp); e == nil {
		if !ownedPrivate(st, false) || os.Remove(temp) != nil {
			return renewUnavailable
		}
	}
	if st, e := os.Lstat(final); e == nil && !ownedPrivate(st, false) {
		return renewUnavailable
	}
	f, e := os.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if e != nil {
		return renewUnavailable
	}
	_, we := f.Write(out)
	se := f.Sync()
	ce := f.Close()
	if we != nil || se != nil || ce != nil || os.Rename(temp, final) != nil {
		os.Remove(temp)
		return renewUnavailable
	}
	d, e := os.Open(dir)
	if e != nil {
		return renewUnavailable
	}
	defer d.Close()
	if d.Sync() != nil {
		return renewUnavailable
	}
	return nil
}
