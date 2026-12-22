# ZER0 Concept D icon candidate

`ZER0-icon.svg` adapts the Owner's `Icon.dc.html` dBlue reference: dark blue
rounded tile, reflective orb, partial blue rim and white slashed-zero mark.
The HTML's simulated Review badge and runtime/vendor code are not included.
The zeroOS icon and shared Mark remain unchanged. In-app colors continue to use
ZER0's accepted theme tokens; its existing connection/work cadence is preserved.

`render-icon.swift` uses the system SVG renderer. The existing release builder
renders the master and all ten Retina iconset entries, packs PNG-backed ICNS and
verifies it using the system iconutil decoder. No external assets or fonts.

While running, `DockPresentation` rotates the rim around the fixed artwork for visible,
fresh observed work. The same fresh visible work signal as the in-app orb supplies a closed boolean
through an exact trusted-main-frame presentation bridge. It cannot issue commands,
change permissions or store data. Quit-warning occupancy is never used. Unknown,
hidden, unavailable, idle and reduced-motion states remain static. A single 24 Hz
timer exists only during that animation. The native projection does not distinguish
Chat from Coding, so both use the same 2.4-second orbit; no Review activity is invented.

`tests/DockPreview.swift` is an uninstalled synthetic preview, independent of
SessionHost and product services. Finder/Dock appearance requires Owner approval.
This source candidate is not release, integration or installation approval.

Owner visual PASS for the rotating-rim preview: 2026-10-17. The existing builder
derives `ZER0-dock-base.png` and `ZER0-dock-rim.png` from the single static SVG.
Both are sealed and inventoried app resources; there is no runtime SVG parsing.
The static ICNS and zeroOS icon are unchanged. Missing decorative artwork leaves
the ordinary static application icon; it does not affect service authority.

Theme correction (2026-10-17): the rim is drawn only while animating, so idle, finished,
stale and reduced-motion states show the clean orb. Both images are recolored in memory
from the selected appearance's exact `skin-c`/`skin-b` tokens (the in-app orb rail tokens,
identical in light and dark mode); bundle resources are never written. The Dock reads the
existing `zer0-theme-v1` preference at launch and follows the last accepted change from any
window. When ZER0 is not running macOS shows the static closed-app ICNS (below).

Closed-app icon (2026-10-17, Owner request): `ZER0.icns`, shown by macOS while ZER0 is not running,
renders `ZER0-closed-icon.svg`: the same orb and mark in zeroOS colours with no rim. The running
Dock artwork still derives from `ZER0-icon.svg`, whose blue is the reference for theme recolouring.
