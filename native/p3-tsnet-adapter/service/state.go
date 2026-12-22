//go:build darwin

package service

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
	"tailscale.com/ipn"
	"tailscale.com/ipn/store/mem"
	"tailscale.com/types/key"
	adapter "zeroos.invalid/p3-tsnet-adapter"
)

const MaxState = 1 << 20

type selectedState struct {
	store ipn.StateStore
	guard int
}

func (s *selectedState) release() {
	if s.guard >= 0 {
		unix.Close(s.guard)
		s.guard = -1
	}
}
func privateFile(info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && info.Mode().IsRegular() && info.Mode().Perm() == 0600 && info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0 && st.Uid == uint32(os.Geteuid()) && st.Nlink == 1
}
func privateDir(dir string) bool {
	info, err := os.Lstat(dir)
	if err != nil {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	real, err := filepath.EvalSymlinks(dir)
	return err == nil && real == dir && ok && info.IsDir() && info.Mode().Perm() == 0700 && info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0 && st.Uid == uint32(os.Geteuid())
}

// stateSnapshot holds the same existing exclusive writer lock and guarded bytes.
// Only the runtime constructor below may create a write-capable SDK store.
type stateSnapshot struct {
	held   *selectedState
	name   string
	before os.FileInfo
	parent os.FileInfo
	raw    []byte
	shape  map[ipn.StateKey][]byte
}

func captureStateGuard(c Config) (*stateSnapshot, error) {
	return openStateGuard(c, true)
}

func openStateGuard(c Config, create bool) (*stateSnapshot, error) {
	if !privateDir(c.Directory) {
		return nil, adapter.ErrUnavailable
	}
	parent, err := os.Lstat(c.Directory)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	flags := unix.O_RDWR | unix.O_NOFOLLOW | unix.O_CLOEXEC
	if create {
		flags |= unix.O_CREAT
	}
	fd, err := unix.Open(filepath.Join(c.Directory, "p3-runtime.lock"), flags, 0600)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	held := &selectedState{guard: fd}
	ok := false
	defer func() {
		if !ok {
			held.release()
		}
	}()
	var lock unix.Stat_t
	if unix.Fstat(fd, &lock) != nil || lock.Mode&unix.S_IFMT != unix.S_IFREG || lock.Mode&07777 != 0600 || lock.Uid != uint32(os.Geteuid()) || lock.Nlink != 1 || lock.Size != 0 || unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB) != nil {
		return nil, adapter.ErrUnavailable
	}
	snapshot := &stateSnapshot{held: held, name: filepath.Join(c.Directory, "tailscaled.state"), parent: parent}
	if snapshotCustodyCurrent(c, snapshot) != nil {
		return nil, adapter.ErrUnavailable
	}
	ok = true
	return snapshot, nil
}
func readStateSnapshot(c Config) (*stateSnapshot, error) {
	captured, err := captureStateGuard(c)
	if err != nil {
		return nil, err
	}
	snapshot, err := readStateSnapshotHeld(c, captured)
	if err != nil {
		captured.held.release()
	}
	return snapshot, err
}

// The caller retains this same guard; enrollment uses it again only after SDK Close.
func readStateSnapshotHeld(c Config, captured *stateSnapshot) (*stateSnapshot, error) {
	if snapshotCustodyCurrent(c, captured) != nil {
		return nil, adapter.ErrUnavailable
	}

	name := filepath.Join(c.Directory, "tailscaled.state")
	before, err := os.Lstat(name)
	if err != nil || !privateFile(before) || before.Size() < 1 || before.Size() > MaxState {
		return nil, adapter.ErrUnavailable
	}
	stateFD, err := unix.Open(name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, adapter.ErrUnavailable
	}
	file := os.NewFile(uintptr(stateFD), "selected-state")
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(before, opened) || !privateFile(opened) {
		return nil, adapter.ErrUnavailable
	}
	raw, err := io.ReadAll(io.LimitReader(file, MaxState+1))
	if err != nil || len(raw) == 0 || len(raw) > MaxState || int64(len(raw)) != before.Size() {
		return nil, adapter.ErrUnavailable
	}
	var shape map[ipn.StateKey][]byte
	if json.Unmarshal(raw, &shape) != nil || len(shape) == 0 {
		return nil, adapter.ErrUnavailable
	}
	return &stateSnapshot{held: captured.held, name: name, before: before, raw: raw, shape: shape, parent: captured.parent}, nil
}
func openState(c Config) (*selectedState, error) {
	snapshot, err := readStateSnapshot(c)
	if err != nil {
		return nil, err
	}
	return openStateFromSnapshot(c, snapshot)
}
func openStateFromSnapshot(c Config, snapshot *stateSnapshot) (*selectedState, error) {
	ok := false
	defer func() {
		if !ok {
			snapshot.held.release()
		}
	}()
	selected, err := newSnapshotStore(snapshot.name, snapshot.raw)
	if err != nil || !validState(selected, c) || snapshotCurrent(c, snapshot) != nil {
		return nil, adapter.ErrUnavailable
	}
	snapshot.held.store = selected
	ok = true
	return snapshot.held, nil
}
func validState(s ipn.StateStore, c Config) bool {
	current, err := s.ReadState(ipn.CurrentProfileStateKey)
	if err != nil || !plain(string(current), 256) {
		return false
	}
	profiles, err := s.ReadState(ipn.KnownProfilesStateKey)
	if err != nil || len(profiles) == 0 || len(profiles) > MaxState {
		return false
	}
	var known map[ipn.ProfileID]ipn.LoginProfile
	if json.Unmarshal(profiles, &known) != nil || len(known) == 0 || len(known) > 32 {
		return false
	}
	matches := 0
	for id, p := range known {
		if p.Key == ipn.StateKey(current) {
			matches++
			if id == "" || id != p.ID || p.LocalUserID != "" || string(p.NodeID) != c.Selection.SelfStableID || p.ControlURL != HostedControlURL {
				return false
			}
		}
	}
	if matches != 1 {
		return false
	}
	raw, err := s.ReadState(ipn.StateKey(current))
	if err != nil || len(raw) == 0 || len(raw) > MaxState {
		return false
	}
	prefs := ipn.NewPrefs()
	if ipn.PrefsFromBytes(raw, prefs) != nil || prefs.LoggedOut || prefs.ControlURL != HostedControlURL || prefs.Persist == nil || prefs.Persist.PrivateNodeKey.IsZero() || prefs.Persist.AttestationKey != nil {
		return false
	}
	if prefs.Persist.PrivateNodeKey.Public() != c.Selection.SelfKey || string(prefs.Persist.NodeID) != c.Selection.SelfStableID {
		return false
	}
	raw, err = s.ReadState(ipn.MachineKeyStateKey)
	if err != nil {
		return false
	}
	var machine key.MachinePrivate
	return machine.UnmarshalText(raw) == nil && !machine.IsZero()
}

// CaptureState copies the exact validated SDK state under the existing writer lock.
// The caller owns its private recipient, and this helper never starts the SDK.
func CaptureState(c Config, destination io.Writer) error {
	guard, err := openStateGuard(c, false)
	if err != nil {
		return adapter.ErrUnavailable
	}
	defer guard.held.release()
	snapshot, err := readStateSnapshotHeld(c, guard)
	if err != nil {
		return adapter.ErrUnavailable
	}
	defer clear(snapshot.raw)
	if err := checkStateSnapshot(c, snapshot); err != nil {
		return err
	}
	written, err := destination.Write(snapshot.raw)
	if err != nil || written != len(snapshot.raw) {
		return adapter.ErrUnavailable
	}
	return snapshotCurrent(c, snapshot)
}

// CheckState validates existing SDK bytes without constructing SDK FileStore.
// It permits only the existing guard-file creation; it never starts networking.
func CheckState(c Config) error {
	snapshot, err := readStateSnapshot(c)
	if err != nil {
		return adapter.ErrUnavailable
	}
	defer snapshot.held.release()
	return checkStateSnapshot(c, snapshot)
}
func checkStateSnapshot(c Config, snapshot *stateSnapshot) error {
	var memory mem.Store
	if memory.LoadFromJSON(snapshot.raw) != nil || !validState(&memory, c) {
		return adapter.ErrUnavailable
	}
	return snapshotCurrent(c, snapshot)
}
func snapshotCurrent(c Config, snapshot *stateSnapshot) error {
	if snapshotCustodyCurrent(c, snapshot) != nil {
		return adapter.ErrUnavailable
	}
	fd, err := unix.Open(snapshot.name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return adapter.ErrUnavailable
	}
	file := os.NewFile(uintptr(fd), "checked-state")
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !privateFile(opened) || !os.SameFile(snapshot.before, opened) || opened.Size() != snapshot.before.Size() || !opened.ModTime().Equal(snapshot.before.ModTime()) {
		return adapter.ErrUnavailable
	}
	raw, err := io.ReadAll(io.LimitReader(file, MaxState+1))
	after, statErr := os.Lstat(snapshot.name)
	if err != nil || statErr != nil || !bytes.Equal(raw, snapshot.raw) || !os.SameFile(snapshot.before, after) || !privateFile(after) || after.Size() != snapshot.before.Size() || !after.ModTime().Equal(snapshot.before.ModTime()) {
		return adapter.ErrUnavailable
	}
	return snapshotCustodyCurrent(c, snapshot)
}

// The admission fence never reopens or reacquires a displaced writer lock.
func snapshotCustodyCurrent(c Config, snapshot *stateSnapshot) error {
	parent, err := os.Lstat(c.Directory)
	if err != nil || !os.SameFile(snapshot.parent, parent) || !privateDir(c.Directory) || snapshot.held.guard < 0 {
		return adapter.ErrUnavailable
	}
	current, err := os.Lstat(filepath.Join(c.Directory, "p3-runtime.lock"))
	if err != nil || !privateFile(current) || current.Size() != 0 {
		return adapter.ErrUnavailable
	}
	st, ok := current.Sys().(*syscall.Stat_t)
	var held unix.Stat_t
	if !ok || unix.Fstat(snapshot.held.guard, &held) != nil || held.Mode&unix.S_IFMT != unix.S_IFREG || held.Mode&07777 != 0600 || held.Uid != uint32(os.Geteuid()) || held.Nlink != 1 || held.Size != 0 || uint64(held.Dev) != uint64(st.Dev) || uint64(held.Ino) != uint64(st.Ino) {
		return adapter.ErrUnavailable
	}
	return nil
}
