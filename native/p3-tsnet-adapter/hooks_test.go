package adapter

import "time"

// Test-only seams: the injectable M1 deadline and a direct ready-hook swap.
func setDeadline(a *Adapter, d time.Duration) { a.deadline = d }
func setReadyHook(a *Adapter, f func() bool)  { a.onReady = f }
