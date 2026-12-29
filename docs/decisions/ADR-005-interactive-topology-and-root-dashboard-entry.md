# ADR-005: Interactive Physical Network Topology, Mobile Dual-Layer Rendering & Root `/` Dashboard Entry

## Status
Accepted

## Date
2026-12-30

## Context
Operating a multi-WAN OpenWrt gateway with dual wired ISPs, Wi-Fi failover, LTE cellular backup, and downstream L2 switches surfaced four UX and architectural gaps:
1. **No physical port-to-host map:** Tabular views showed DHCP leases and switch ports separately, making it difficult to see which devices hung off which physical RJ45 port, where unmanaged L2 switches sat, or how traffic split across multiple WANs.
2. **Mobile pan/pinch blanking under SVG `<foreignObject>`:** Rendering rich HTML cards inside SVG `<foreignObject>` inside a dynamically transforming `<g transform="translate(...) scale(...)">` — compounded by a parent `backdrop-filter: blur(...)` (`glass-panel`), SVG `<pattern>` re-rasterization, unclamped pan offsets, and un-anchored 2-finger-to-1-finger pinch release — caused mobile Blink and WebKit GPUs to drop composited tiles and blank the canvas during touch pan and pinch-zoom. Additionally, 3-second telemetry polls re-triggered `fitToView()` whenever `graph.width`/`graph.height` shifted slightly.
3. **Single-WAN assumptions & inaccurate `mwan3` shares:** A single shared ISP cloud node hid secondary ISP identity, public IP, latency, and packet loss. Furthermore, OpenWrt's `ubus call mwan3 status` truncates fractional active policy shares to `0%`/`100%` on uneven weights (such as `60% / 40%`), causing `WAN 2` to appear inactive (`0%`) in the UI while actively carrying traffic.
4. **Gateway root URL ergonomics:** Visiting `http://<ROUTER_IP>/` landed on `/cgi-bin/luci/` instead of the dashboard, exposing LuCI paths by default even though users wanted the dashboard as the primary landing page while preserving direct `/cgi-bin/luci/...` access.

## Decision
1. **Dual-Layer Mobile-Safe Topology Canvas (`src/components/TopologyView.tsx` + `src/utils/topologyLayout.ts`):**
   - **Zero `<foreignObject>`:** Separate rendering into two pixel-locked layers sharing identical `(0, 0)` origin, `viewport.x`, `viewport.y`, and `viewport.scale`:
     - **Layer 1 (Pure Vector `<svg>`):** Renders only cubic Bézier `<path>` edges and dynamically sized 1-line or 2-line `<rect>`/`<text>` edge pills inside `<g data-topology-stage="edges" transform="translate(...) scale(...)">`.
     - **Layer 2 (GPU-Composited HTML `<div>`):** Renders all node cards as absolutely positioned DOM elements inside `<div data-topology-stage="nodes" style="transform: translate3d(...) scale(...)">`.
   - **Mobile GPU & Gesture Stability:**
     - Replace SVG `<pattern>` dot grid with CSS `radial-gradient` (`background-size` / `background-position`), remove `backdrop-filter` from the canvas wrapper, and pause `.topology-edge-flow` SVG dash animations while `isDragging` is true (plus `@media (prefers-reduced-motion: reduce)` guard).
     - Enforce `touch-action: none` + `overscroll-behavior: contain` on both the canvas wrapper and `<svg>`, plus non-passive `touchmove` and Safari `gesturestart`/`gesturechange` `preventDefault()` guards (exempting `[data-topology-ui="true"]` inspector scrolling).
     - Track active pointers across `onPointerDown`, `onPointerMove`, `onPointerUp`, `onPointerCancel`, `onLostPointerCapture`, and a `window` `pointerup`/`pointercancel` fallback; smoothly re-anchor `dragOriginRef` to the remaining finger when transitioning from 2 fingers to 1 finger; guard `dist < 4` and `Number.isFinite(...)`; clamp `scale` to `0.25..2.5` and pan `(x, y)` so the graph bounding box always overlaps the visible canvas.
     - Decouple `fitToView()` from `graph.width`/`graph.height` via `graphSizeRef` so 3-second telemetry polls never reset user pan/zoom, and guard `ResizeObserver` against `0×0` mobile address-bar transitions.
2. **1-to-1 Per-WAN Internet Sources, Unified Labels & Live Per-Port Edge Speeds:**
   - Extend `openwrt/native/dashboard-probe.c` with `wan-sources [--force]` to discover enabled IPv4 WANs dynamically from `/etc/config/mwan3` and `/etc/config/network`, bind ICMP (`1.1.1.1`/`1.0.0.1`) and parallel GeoIP sockets via `SO_MARK` (`mmx_mask`) + `SO_BINDTODEVICE` + source IP bind (60s ICMP / 5m GeoIP cache), and write `/tmp/dashboard-wan-sources.json` (with Lua `curl --interface` / `mwan3 use` fallback on non-`x86_64`).
   - Add `compute_mwan3_policy_shares()` in `openwrt/www/cgi-bin/dashboard-api` to derive exact active-tier percentages from `/etc/config/mwan3` member weights and live online status so balanced uplinks (e.g., `60%` / `40%`) both report `active: true` and exact `sharePct`.
   - Standardize WAN labels across `Mwan3Card`, `NetworkView`, and `TopologyView` via `formatWanLabel()` (`wan`/`wan1` -> `WAN 1`, `wanb`/`wan2` -> `WAN 2`, `wan3` -> `WAN 3`, `wan4`/`wwan0`/cellular -> `LTE`, generic fallback otherwise).
   - Render 1-to-1 aligned upstream Internet Source cards (`Source i -> WAN i -> Gateway`) in spacious `244×100` cards with dedicated non-overlapping rows for status pills, metrics, and throughput, and display live 2-line per-port TX/RX rates (`formatEdgeRate(rxBps, txBps)`, e.g., `T1 · 60% / ↓151K ↑2.3M`, `GE3 · 1G / ↓2.3M ↑218K`) on active edges.
3. **Gateway Root `/` -> `/dashboard/` Entry Point:**
   - Set `base: '/dashboard/'` in `vite.config.ts` so all lazy chunks (including `TopologyView-*.js`) load from `/dashboard/assets/...` regardless of trailing slash.
   - Update `deploy/install-openwrt.{ps1,sh}` to back up any existing `/www/index.html` once to `/www/index.html.luci.bak`, write a zero-flash dark (`#090d16`) redirect from `/` to `/dashboard/` (preserving query/hash), register `/www/index.html` in `/etc/sysupgrade.conf`, and leave `/cgi-bin/luci/...` untouched.

## Alternatives Considered

### Single `<svg>` With `<foreignObject>` Node Cards
- **Pros:** One DOM subtree and single SVG transform for both edges and HTML cards.
- **Cons:** Triggered repeatable mobile Blink/WebKit tile blanking when combined with `backdrop-filter` and touch pinch/pan transforms.
- **Rejected:** Dual-layer vector `<svg>` + `translate3d` HTML nodes guarantees pixel-exact alignment with zero `<foreignObject>` tags (`0` blanking under mobile touch emulation).

### Third-Party Graph Libraries (React Flow, Cytoscape.js, D3 Force)
- **Pros:** Built-in pan/zoom and drag behaviors.
- **Cons:** Adds `150–400 KB+` to the router-hosted bundle, introduces non-deterministic force layouts that shift nodes between polls, and fights custom dark-first frosted-glass styling.
- **Rejected:** A deterministic 3-zone layout engine (`topologyLayout.ts`) + lightweight custom pointer state machine ships in `~22 KB` gzipped as a lazy chunk.

### Serving SPA Assets Directly From `/www/` (Root `/`)
- **Pros:** Eliminates the redirect hop from `/` to `/dashboard/`.
- **Cons:** Risk of colliding with OpenWrt `uhttpd` root files (`luci-static`, `cgi-bin`) and breaking `sysupgrade` separation between OpenWrt stock files and dashboard assets.
- **Rejected:** Keeping assets isolated in `/www/dashboard/` with a tiny `698 B` zero-flash `/www/index.html` redirect is reversible (via `/www/index.html.luci.bak`) and preserves clean `/cgi-bin/luci/` routing.

## Guardrails & Verification
- **Zero `<foreignObject>` invariant:** Verified `0` `<foreignObject` tags in `src/components/TopologyView.tsx`.
- **Live mobile & desktop headless Chromium verification:** Verified `390×844` touch drag-pan + 2-finger pinch-zoom + 1-finger release + 4-second live poll tick (finite clamped `tx`/`ty`/`scale`, graph overlapping viewport, `0` console/page errors) and `1440×900` desktop rendering (`0` badge overlaps, `0` edge pill collisions, `http://<ROUTER_IP>/` cleanly landing on `/dashboard/`).

## Consequences
- **Positive:** Mobile and desktop users can pan, pinch-zoom, rotate (`LR` ↔ `TB`), and inspect multi-WAN ISPs, LTE RF telemetry, L2 switches, mini servers, cameras, and clients with live per-port TX/RX speeds and zero mobile canvas blanking.
- **Positive:** Every active balanced WAN displays its own public IP, ISP, ASN, latency, loss, and exact routing share instead of collapsing behind a single ISP card.
- **Trade-off:** Dual-layer alignment relies on both Layer 1 `<svg><g>` and Layer 2 `<div>` using identical `(0, 0)` origin and identical `(viewport.x, viewport.y, viewport.scale)` values; layout edits must keep both transforms synchronized.
- **Trade-off:** Per-WAN GeoIP probing depends on external reachability (`ip-api.com`, cached 5 min); offline or standby uplinks gracefully fall back to cellular operator names or local status labels.
