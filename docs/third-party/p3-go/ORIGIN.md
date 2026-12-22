P3 Go dependency licence notices (the Go toolchain licence and the notices of the Go modules linked into the
three P3 Go helpers `zeroos-p3`, `zeroos-p3-setup` and `zeroos-p3-enroll`).

`dependency-notices/` holds 48 files: `Go1.27.4-LICENSE`, `inventory.json` and the 46 module files that
`inventory.json` lists with their sha256. They were regenerated for the TS-2026-013 rebuild (Tailscale
v1.104.7 built with Go 1.27.4), not copied by hand: `Go1.27.4-LICENSE` is `go/LICENSE` from the verified
go1.27.4.darwin-arm64.tar.gz, and the module files come from the go.sum/sum.golang.org-verified module cache.
Rule: the notice files (LICENSE, PATENTS, AUTHORS, NOTICE, COPYING names) in the directory of every package
linked into the three helpers and in its ancestor directories up to the module root. The 22 modules whose
version did not change reproduce the previous copy byte for byte; the 8 modules that moved (tailscale.com,
wireguard-go, golang.org/x/crypto, net, sync, sys, term, text) kept the same notice files with identical text,
and the Go licence text is unchanged.

This folder is byte-identical to the evidence record
`docs/reports/engineering/2026-11-29-ts-2026-013-p3-rebuild/evidence/dependency-notices/`. The previous record
(Tailscale v1.104.1, Go 1.27.1) at `docs/reports/engineering/2026-11-05-p3-contract-freeze/evidence/service-main/`
stays in git unchanged as history.

Why it is here: from normal build 69183, `docs/reports/` is kept in git but is no longer copied into the
release (`scripts/desktop_release.py`, `not_shipped`). This folder is the shipped home of these notices.
The evidence record stays in git. `scripts/p3-go-notices.test.py` checks that the two copies stay identical
and that every file listed in `inventory.json` is present with its sha256.

`inventory.json` keeps its own flags: `not_blanket_binary_license_clearance` is true, so this folder is a
notices copy, not a licence clearance of every binary.
