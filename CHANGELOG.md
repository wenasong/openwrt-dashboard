# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Conventional Commits](https://www.conventionalcommits.org/).

## [1.1.0] - 2026-12-29

### Added
- **Interactive Physical Network Topology View (`TopologyView.tsx` + `topologyLayout.ts`) & FTLC Bridge FDB Mapping**:
  - Zero-fork Linux Bridge FDB parser (`bridgeFdb` from `/sys/class/net/br-lan/brforward`) added to `openwrt/native/dashboard-telemetry.c` (`150 KB` static ELF, `0` AVX/FMA/BMI2, `~11.5 ms`) and wired into `dashboard-api` `read_clients()` (`client.port`, `client.portLabel`), with pure-Lua fallback on non-`x86_64` routers.
  - Lazy-loaded interactive SVG Bézier topology canvas (`Topology` sidebar nav + `Topology →` shortcut in Overview Interface Details) with drag-pan, wheel/pinch zoom, LR ↔ TB rotation, cluster expand/collapse, filters (`All`, `Online`, `Infra Only`, `Untrusted`), Multi-WAN `mwan3` uplinks (Tier 1 Balance, emerald Hot-Standby, LTE signal/RSRP), dynamic physical LAN ports, auto-inferred unmanaged L2 switch nodes, Wi-Fi band grouping, and dark-first glass Node Inspector.
- **Reproducible OpenWrt SNAPSHOT (`r39880-7ae9c34e66`, `6.18.68`) USB Image Builder & Prebuilt Images (`firmware-builder/`)**:
  - `firmware-builder/build-images.sh`, common/board overlays, and prebuilt `<30 MB` bootable USB images under `firmware-builder/images/` with `SHA256SUMS` for **VeloCloud Edge 510** (BIOS MBR, `ttyS1`, PIC `0x24` WDT disable, `PCA9539 0x74` M.2 LTE power-on, `i2c-ismt.ko`) and **VeloCloud Edge 680 / VEP1485** (UEFI GPT, `ttyS0`, `i2c-ismt` WDT `0x22` + CPLD `0x31` WDT disable & SFP+ TX enable, `igb`/`ixgbe`/`sfp`/`mmc`/`sdhci`/`ahci`).
  - Both images pre-bundle all 5 FTLC `0.5.4` Atom-safe C23 binaries (`0` AVX/FMA/BMI2), `mwan3` `smart_balance`, `chrony` Stratum-1-ready NTP, flash/eMMC wear saver (`99-flash-saver.conf`, `noatime,nodiratime,commit=300`, `ro /boot`, RAM `logd`, weekly `fstrim`), and `/usr/sbin/edge-install-emmc` 1-command live-USB-to-eMMC/SSD installer.
- **Smart Load Balance + Hot-Standby `mwan3` tiering & role labels**: `read_mwan3()` detects `smart_balance` active policy members, computes metric-based priority tiers (`Tier 1 · Balance`, `Tier 2 · Hot-Standby`, `Tier 3 · Hot-Standby`) and `role` (`primary` vs `hot-standby`), updates `cellular.mwanRole` dynamically, and `Mwan3Card.tsx` highlights online hot-standby uplinks in emerald green alongside multi-active balanced headers.
- **FTLC (`0.5.4`) C23 native acceleration as the default `x86_64` engine** (`openwrt/native/`, documented in [ADR-004](docs/decisions/ADR-004-ftlc-native-c23-accelerators.md)) with automatic pure-Lua/Python fallback on ARM64/ARM/MIPS/RISC-V routers:
  - **`dashboard-cgi`** (`64 KB` static ELF, `0` AVX/FMA/BMI2): installed at `/www/cgi-bin/dashboard-api` on `x86_64` (with Lua at `/usr/sbin/dashboard-api-lua`), serving warm cached `GET ?action=overview` directly in C (`system.telemetryEngine: "ftlc-c23-cgi"`) in **`21–22 ms` over LAN** (`11.1–13.1 ms` on-router — **~16.5× faster** than pure Lua's `364 ms`) and transparently handing off mutations/`force=1`/stale meta via `execv`.
  - **Expanded `dashboard-telemetry`** (`146 KB` static ELF, `11.11 ms` avg): now also emits `arp`, `dhcpLeases`, `staticLeases`, `dhcpConfig`, and `luciPaths` in a single zero-fork syscall pass (eliminating `uci` and `ip -4 neigh` forks).
  - **Expanded `dashboard-probe`** (`74 KB` static ELF, `45.92 ms` 3-target ISP probe — **~24× faster**): now default across `dashboard-api`, `dashboard-alert-monitor`, and `dashboard-speedtest` (Phase 1 latency/jitter), cutting `action=overview&force=1` avg latency by **2.41×** (`1,667.9 ms` -> `693.3 ms`, min `438.2 ms`).
  - **Realtime GNSS Location & Stratum 1 NTP Server (`dashboard-gpsd` + `chrony` + `GpsNtpCard.tsx`)**: `104 KB` static ELF (`168 kB` VmRSS) NMEA-0183 GNSS daemon (`openwrt/native/dashboard-gpsd.c` + `openwrt/etc/init.d/dashboard-gpsd` + `openwrt/etc/chrony/chrony.conf`) feeding `chrony` SysV SHM unit 0 (`0x4e545030`) for Stratum 1 promotion and rendered on Overview & Network via `GpsNtpCard.tsx` (with default-masked coordinates, satellite constellations, and live `chrony` sources table).
  - **`node-agent`** (`104 KB` static ELF, `160 kB` VmRSS — **~85× less RAM** than Python 3): auto-installed on `x86_64` Linux mini servers by `install-agent.sh` with automatic Python/`ucode` fallback.
  - **Default auto-FTLC deploy & `build:ftlc` script**: `deploy/install-openwrt.ps1` (`-SkipFtlc` opt-out), `deploy/install-openwrt.sh` (`SKIP_FTLC=1` opt-out), and `package.json` (`npm run build:ftlc`) automatically compile and ISA-audit all 5 C23 binaries (`0` AVX/FMA/BMI2 opcodes) on FTLC `0.5.4` (**2.02× faster** compile than `0.4.26`).
- Architecture Decision Record [ADR-004](docs/decisions/ADR-004-ftlc-native-c23-accelerators.md) documenting the FTLC C23 native acceleration architecture, Atom C2358 ISA guardrails, and verified benchmarks.
- Real CPU model, `xC/xT` physical-core/thread topology (`cpuPhysicalCores`, `cpuThreads`), live clock (`cpuFreqMhz`), and curated hardware instruction-set badges (`cpuFeatures`, e.g., `x86-64`, `AES-NI`, `SSE4.2`, `PCLMUL`, `POPCNT`, `RDRAND`, `VT-x`) in `dashboard-api` (`read_cpu_details`) and `OverviewView.tsx`.
- Selectively merged upstream `v0.2.0` features adapted for OpenWrt `24.10`/SNAPSHOT (`x86/64`, `nftables`, Multi-WAN):
  - **Static DHCP Leases, MAC ACL & Device Aliases**: bind/unbind static leases, DHCP whitelist/blacklist modes, and custom device aliases/icons/notes in `NetworkView` & `dashboard-api`.
  - **Per-Client Bandwidth Limiting & Access Control**: native OpenWrt SNAPSHOT `nftables` (`inet dash_client_ctrl`) + `tc-htb` + legacy `iptables` fallback via `openwrt/usr/sbin/dashboard-client-control`, init service, and firewall reload hook, plus switch port / interface toggles.
  - **On-Demand WAN Speedtest**: Multi-WAN-aware router speedtest (`openwrt/usr/sbin/dashboard-speedtest`) with live `SpeedtestGauge` UI & history.
  - **Scheduled Reboot & Wi-Fi/LED Night Schedules**: AP-safe `mac80211` scheduling (`openwrt/usr/sbin/dashboard-schedule-runner`) that preserves STA Wi-Fi uplinks.
  - **Notifications Center & Customizable Alert Templates**: dedicated `NotificationsView` with unread badge, alert timeline, and 17 editable Telegram/ntfy/Discord message templates (`parseMode`, `checkIntervalMin`).
  - **GitHub OTA Updater**: `openwrt/usr/sbin/dashboard-updater` + `dist/version.json` + sidebar version badge targeting strictly `wenasong/openwrt-dashboard` while preserving modern LuCI `menu.d` (`order: 90`) and `dashboard.js`.
  - **Mini Server Agent Guide & Quick-Add Cards**: hardware-agnostic Linux/OpenWrt agent guide card and subtle odd-row add cards across Overview, Mini Servers, and Cameras views.
- Live Multi-WAN (`mwan3`) failover status panel (`Mwan3Card.tsx` on Overview & Network views) backed by zero-fork `ubus` (`mwan3 status`) + `/etc/config/mwan3` collection in `dashboard-api` (`mwan3` payload with tier/metric-sorted uplinks, transport labels, active policy/interface share, live RX/TX, online/offline durations, score/lost counts, and track target IP health).
- QManager-style LTE / 4G-5G cellular modem telemetry (`CellularCard.tsx` on Overview & Network views) backed by 10s-cached ModemManager/`mmcli` collection in `dashboard-api` (`cellular` payload with model/firmware/IMEI, SIM/ICCID/operator, 5-bar signal strength, RSRP/RSRQ/SINR/RSSI RF tiles, Multi-WAN failover role, live traffic, `action=reconnect_lte`, and `luciPaths.modem` detection).
- Modern OpenWrt 24.10 / SNAPSHOT (`x86/64`, e.g., VeloCloud Edge 510-LTE) support on standard HTTP port `80`.
- Native `ubus` (`session.login`) authentication in `openwrt/www/cgi-bin/dashboard-api` with `nixio.crypt` fallback for legacy OpenWrt `15.05.1`.
- Hardware thermal sensor discovery across `/sys/class/hwmon/hwmon*/temp*_input` (CPU `coretemp` cores + Wi-Fi radio thermals such as `mt7925_phy0`).
- Direct PCIe Ethernet port telemetry (`/sys/class/net/eth*/{operstate,carrier,speed,duplex}`) mapped to `GE1`–`GE4` roles when `swconfig` / `/tmp/portstatus` are absent.
- Standard OpenWrt client enrichment via `iw dev <ap> station dump` (Wi-Fi SSID, band, RSSI, link rate, connected uptime) and `ip -4 neigh show dev br-lan`.
- Modern JS LuCI integration (`/usr/share/luci/menu.d/luci-app-dashboard.json` and `/www/luci-static/resources/view/status/dashboard.js`).
- Deployment scripts `deploy/install-openwrt.ps1` and `deploy/install-openwrt.sh` with automatic `apk`/`opkg` Lua dependency installation and `/etc/sysupgrade.conf` persistence.
- Architecture Decision Records in `docs/decisions/` (`ADR-001` through `ADR-004`).

### Changed
- Updated `Mwan3Card.tsx` so all `online` uplinks (both `Active` and standby `Online`, such as `WAN3`) render with clear emerald green styling instead of muted blue/grey on standby online links.
- Replaced slow `iw dev` (~160 ms) warm-poll shell fork in `dashboard-api` with native `ubus network.wireless status` (~0.6 ms) plus 5s TTL caches on Wi-Fi station metadata and `logread`, cutting direct Lua+FTLC warm refreshes from `364 ms` to `~130 ms`.
- Polished dark-first glass design tokens (`src/index.css`: top-edge specular sheen, `.glass-inset`/`.glass-dropdown` depth, global `:focus-visible` rings, `prefers-reduced-motion` guards, thin scrollbars) and elevated visual hierarchy, WCAG AA contrast, and alignment across `Sidebar`, `TopBar`, `LoginView`, `OverviewView`, `Mwan3Card`, `CellularCard`, `NetworkView`, `SystemView`, and `SettingsView`.
- Defaulted theme to Dark Mode with a pre-paint inline `<script>` in `index.html` to eliminate white flash on first load (while keeping Light / Dark / Auto switching).
- Multi-WAN active uplink resolution across `wan`, `wanb`, `wan2`, `wan3`, `wan4`, and `wwan` in `dashboard-api`, `dashboard-alert-monitor`, and `OverviewView.tsx`.
- Storage mount reporting reads real filesystem types from `/proc/mounts` and deduplicates repeated mount entries.
- Updated default UI branding, manifest, quick links (`Multi-WAN` replacing `Ruijie eWeb`), and router origin defaults from `:8088` to standard port `80` while maintaining `:8088` compatibility.
- Allowed empty-password login submission in `LoginView.tsx` for fresh OpenWrt installs before `passwd` is configured (enforced by `ubus` once set).

### Fixed
- Fixed Interactive Network Topology blanking during mobile touch pan and pinch-zoom (`TopologyView.tsx`): eliminated SVG `<foreignObject>` + `backdrop-filter` GPU compositing failures via dual-layer vector SVG edges + `translate3d` HTML nodes, added 2-finger->1-finger re-anchoring + finite clamped viewport bounds + `touch-action: none` / Safari gesture guards, and decoupled 3s telemetry polling & `0×0` `ResizeObserver` events from resetting user pan/zoom.
- Full-stack stability & debugging fixes: dynamic active-WAN targeting in `reconnect_wan` and frontend throughput/uptime tracking (`pickActiveWan`), atomic file writes + PID-scoped `/tmp` probe files + Lua 5.4-safe RNG in `dashboard-api` and `dashboard-alert-monitor`, syslog severity parsing, `iputils-ping` RTT parsing, `import_backup` alert cron sync, `NaN`/divide-by-zero guards, unique SVG chart gradient IDs, and dark-mode hover/contrast fixes across views.
- Fixed LuCI menu ordering (`order: 90` in `luci-app-dashboard.json`) so `/cgi-bin/luci/` lands on native `Status -> Overview` instead of hijacking the default view with a stacked Dashboard iframe, styled the LuCI embed container (`?embed=1`) with theme-aware CSS variables, and hid duplicate LuCI sidebar shortcuts when embedded.
- Fixed hardcoded `ARM`, `eMMC`, and `WIB` labels by reporting real CPU architecture (`uname -m`, e.g., `x86_64`), CPU model, and router timezone dynamically across the API and UI.
- Added canonical router link resolver (`src/services/routerLinks.ts`) so all LuCI and Quick App links follow the active router origin (LAN/WAN/VPN) and remain valid after Reset Defaults.
- Fixed `404 Not Found` on LuCI shortcuts across OpenWrt SNAPSHOT / 24.10 by dynamically detecting registered LuCI paths (`luciPaths`) in `dashboard-api`:
  - `Routing` resolves to `/cgi-bin/luci/admin/status/routesj` when `ip-tiny` or `ip-full` is installed (falling back to `/cgi-bin/luci/admin/status/routes` otherwise).
  - `System Logs` quick app resolves to `/cgi-bin/luci/admin/status/logs/syslog` (with automatic `localStorage` migration from `/admin/status/syslog`).
  - `Mount Points` in `SystemView` checks for `block-mount` (`/sbin/block`) and falls back to `/cgi-bin/luci/admin/system/system` when absent.
  - Replaced dead `Terminal` (`:7681`) sidebar link with `Wireless` (`/cgi-bin/luci/admin/network/wireless`) unless `ttyd` is installed.
