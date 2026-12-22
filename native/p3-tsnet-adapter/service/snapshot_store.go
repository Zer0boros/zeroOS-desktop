//go:build darwin

// Copyright (c) Tailscale Inc & contributors
// SPDX-License-Identifier: BSD-3-Clause
// Derived from tailscale.com v1.104.1 ipn/store/stores.go. See STATE-STORE-NOTICE.md.
// Modified constructor: only decode the already guarded snapshot. No path read,
// MkStateDir or initialization. Upstream cache-before-write semantics retained.
package service

import (
	"bytes"
	"encoding/json"
	"iter"
	"sync"
	"tailscale.com/atomicfile"
	"tailscale.com/ipn"
)

type snapshotStore struct {
	path  string
	mu    sync.RWMutex
	cache map[ipn.StateKey][]byte
}

func newSnapshotStore(path string, raw []byte) (*snapshotStore, error) {
	s := &snapshotStore{path: path, cache: map[ipn.StateKey][]byte{}}
	if err := json.Unmarshal(raw, &s.cache); err != nil {
		return nil, err
	}
	return s, nil
}
func (s *snapshotStore) String() string { return "P3 snapshot state store" }

// ReadState implements the StateStore interface.
func (s *snapshotStore) ReadState(id ipn.StateKey) ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	bs, ok := s.cache[id]
	if !ok {
		return nil, ipn.ErrStateNotExist
	}
	return bs, nil
}

// WriteState implements the StateStore interface.
func (s *snapshotStore) WriteState(id ipn.StateKey, bs []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if bytes.Equal(s.cache[id], bs) {
		return nil
	}
	if bs == nil {
		delete(s.cache, id)
	} else {
		s.cache[id] = bytes.Clone(bs)
	}
	bs, err := json.MarshalIndent(s.cache, "", "  ")
	if err != nil {
		return err
	}
	return atomicfile.WriteFile(s.path, bs, 0600)
}

func (s *snapshotStore) All() iter.Seq2[ipn.StateKey, []byte] {
	return func(yield func(ipn.StateKey, []byte) bool) {
		s.mu.Lock()
		defer s.mu.Unlock()

		for k, v := range s.cache {
			if !yield(k, v) {
				break
			}
		}
	}
}
