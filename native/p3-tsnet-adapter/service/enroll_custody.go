//go:build darwin

package service

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"golang.org/x/sys/unix"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

type EnrollmentReceipt struct {
	Device string `json:"device"`
	Inode  string `json:"inode"`
	SHA256 string `json:"sha256"`
}
type enrollmentFile struct {
	file *os.File
	info os.FileInfo
	raw  []byte
	name string
}

func readEnrollmentFile(name string, max int) (*enrollmentFile, error) {
	before, e := os.Lstat(name)
	if e != nil || !privateFile(before) || before.Size() < 1 || before.Size() > int64(max) {
		return nil, adapter.ErrUnavailable
	}
	fd, e := unix.Open(name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if e != nil {
		return nil, adapter.ErrUnavailable
	}
	f := os.NewFile(uintptr(fd), "enrollment-file")
	info, e := f.Stat()
	if e != nil || !os.SameFile(before, info) {
		f.Close()
		return nil, adapter.ErrUnavailable
	}
	raw, e := io.ReadAll(io.LimitReader(f, int64(max+1)))
	if e != nil || int64(len(raw)) != info.Size() {
		f.Close()
		return nil, adapter.ErrUnavailable
	}
	v := &enrollmentFile{f, info, raw, name}
	if v.current() != nil {
		f.Close()
		return nil, adapter.ErrUnavailable
	}
	return v, nil
}
func (f *enrollmentFile) current() error {
	current, e := os.Lstat(f.name)
	opened, oe := f.file.Stat()
	if e != nil || oe != nil || !privateFile(current) || !privateFile(opened) || !os.SameFile(f.info, current) || !os.SameFile(f.info, opened) || current.Size() != int64(len(f.raw)) || !current.ModTime().Equal(f.info.ModTime()) {
		return adapter.ErrUnavailable
	}
	raw := make([]byte, len(f.raw)+1)
	n, e := f.file.ReadAt(raw, 0)
	if e != nil && e != io.EOF || n != len(f.raw) || !bytes.Equal(raw[:n], f.raw) {
		return adapter.ErrUnavailable
	}
	after, e := os.Lstat(f.name)
	if e != nil || !os.SameFile(f.info, after) || !privateFile(after) || after.Size() != current.Size() || !after.ModTime().Equal(current.ModTime()) {
		return adapter.ErrUnavailable
	}
	return nil
}
func createEnrollmentFile(parent *os.File, name string, raw []byte) (*enrollmentFile, error) {
	fd, e := unix.Openat(int(parent.Fd()), name, unix.O_RDWR|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if e != nil {
		return nil, adapter.ErrUnavailable
	}
	f := os.NewFile(uintptr(fd), name)
	ok := false
	defer func() {
		if !ok {
			f.Close()
		}
	}()
	n, e := f.Write(raw)
	info, se := f.Stat()
	if e != nil || se != nil || n != len(raw) || !privateFile(info) || f.Sync() != nil {
		return nil, adapter.ErrUnavailable
	}
	v := &enrollmentFile{f, info, bytes.Clone(raw), filepath.Join(parent.Name(), name)}
	if v.current() != nil || parent.Sync() != nil {
		return nil, adapter.ErrUnavailable
	}
	ok = true
	return v, nil
}
func (f *enrollmentFile) receipt() EnrollmentReceipt {
	s := f.info.Sys().(*syscall.Stat_t)
	sum := sha256.Sum256(f.raw)
	return EnrollmentReceipt{strconv.FormatUint(uint64(s.Dev), 10), strconv.FormatUint(s.Ino, 10), hex.EncodeToString(sum[:])}
}

type enrollmentCustody struct {
	guard      *stateSnapshot
	config     Config
	slot, node *os.File
	chain      []struct {
		name string
		info os.FileInfo
	}
	intent, reservation *enrollmentFile
}

func (e *enrollmentCustody) close() {
	if e.intent != nil {
		e.intent.file.Close()
	}
	if e.reservation != nil {
		e.reservation.file.Close()
	}
	if e.slot != nil {
		e.slot.Close()
	}
	if e.node != nil {
		e.node.Close()
	}
}
func (e *enrollmentCustody) current() error {
	if snapshotCustodyCurrent(e.config, e.guard) != nil {
		return adapter.ErrUnavailable
	}
	for i, p := range e.chain {
		now, err := os.Lstat(p.name)
		real, re := filepath.EvalSymlinks(p.name)
		st, ok := any(nil).(*syscall.Stat_t)
		if err == nil {
			st, ok = now.Sys().(*syscall.Stat_t)
		}
		if err != nil || re != nil || real != p.name || !ok || !now.IsDir() || st.Uid != uint32(os.Geteuid()) || !os.SameFile(p.info, now) || (i < 2 && !privateDir(p.name)) {
			return adapter.ErrUnavailable
		}
	}
	if e.intent.current() != nil {
		return adapter.ErrUnavailable
	}
	if e.reservation != nil && e.reservation.current() != nil {
		return adapter.ErrUnavailable
	}
	return nil
}
func openEnrollmentCustody(c EnrollmentConfig) (*enrollmentCustody, error) {
	slot := filepath.Dir(c.Directory)
	namespace := filepath.Dir(slot)
	base := filepath.Dir(namespace)
	sum := sha256.Sum256([]byte(c.StoreID))
	if filepath.Base(c.Directory) != "node" || filepath.Base(namespace) != ".zeroos-p3" || filepath.Base(slot) != hex.EncodeToString(sum[:]) || len(base) > 72 {
		return nil, adapter.ErrUnavailable
	}
	e := &enrollmentCustody{config: Config{Directory: c.Directory}}
	ok := false
	defer func() {
		if !ok {
			e.close()
			if e.guard != nil {
				e.guard.held.release()
			}
		}
	}()
	for i, name := range []string{slot, namespace, base} {
		info, err := os.Lstat(name)
		if err != nil {
			return nil, adapter.ErrUnavailable
		}
		if i < 2 && !privateDir(name) {
			return nil, adapter.ErrUnavailable
		}
		e.chain = append(e.chain, struct {
			name string
			info os.FileInfo
		}{name, info})
	}
	var err error
	e.guard, err = captureStateGuard(e.config)
	if err != nil {
		return nil, err
	}
	for _, v := range []struct {
		name string
		to   **os.File
	}{{slot, &e.slot}, {c.Directory, &e.node}} {
		fd, err := unix.Open(v.name, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if err != nil {
			return nil, adapter.ErrUnavailable
		}
		*v.to = os.NewFile(uintptr(fd), v.name)
	}
	e.intent, err = readEnrollmentFile(filepath.Join(slot, "intent.json"), 1024)
	if err != nil {
		return nil, err
	}
	if enrollmentJSON(e.intent.raw, "schema", "storeId", "serverId", "generation") != nil {
		return nil, adapter.ErrUnavailable
	}
	var intent struct {
		Schema     int    `json:"schema"`
		StoreID    string `json:"storeId"`
		ServiceID  string `json:"serverId"`
		Generation string `json:"generation"`
	}
	if json.Unmarshal(e.intent.raw, &intent) != nil || intent.Schema != 1 || intent.StoreID != c.StoreID || intent.ServiceID != c.ServiceID || intent.Generation != c.Generation {
		return nil, adapter.ErrUnavailable
	}
	if e.current() != nil {
		return nil, adapter.ErrUnavailable
	}
	for _, v := range []struct {
		file     *os.File
		expected os.FileInfo
	}{{e.slot, e.chain[0].info}, {e.node, e.guard.parent}} {
		st, err := v.file.Stat()
		if err != nil || !os.SameFile(st, v.expected) {
			return nil, adapter.ErrUnavailable
		}
	}
	entries, err := e.node.ReadDir(2)
	if err != nil && err != io.EOF || len(entries) != 1 || entries[0].Name() != "p3-runtime.lock" {
		return nil, adapter.ErrUnavailable
	}
	e.reservation, err = createEnrollmentFile(e.slot, "node-enrollment.json", c.reservation)
	if err != nil {
		return nil, err
	}
	if e.current() != nil {
		return nil, adapter.ErrUnavailable
	}
	initial, err := createEnrollmentFile(e.node, "tailscaled.state", []byte("{}"))
	if err != nil {
		return nil, err
	}
	defer initial.file.Close()
	if e.current() != nil || initial.current() != nil {
		return nil, adapter.ErrUnavailable
	}
	store, err := newSnapshotStore(initial.name, initial.raw)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	e.guard.held.store = store
	ok = true
	return e, nil
}
