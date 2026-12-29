# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Conventional Commits](https://www.conventionalcommits.org/).

## [1.1.0] - 2026-12-29

### Added
- Optional **FTLC (`0.5.4`) C23 native acceleration (`x86_64`)** under `openwrt/native/` (`dashboard-telemetry.c`, `dashboard-probe.c`, `node-agent.c`, `build-ftlc.sh`) with automatic pure-Lua fallback on ARM64/ARM/MIPS/RISC-V routers:
  - `dashboard-telemetry` (`133 KB` static ELF, `0` AVX/FMA/BMI2 opcodes): single zero-fork collector (`10.75 ms` avg on Atom C2358) wired into `dashboard-api` (`system.telemetryEngine: "ftlc-c23"`).
  - `dashboard-probe` (`74 KB` static ELF): non-blocking `poll()` parallel ICMP/TCP/HTTP probe (`45.92 ms` for 3-target ISP probe, `7.96 ms` single ping), cutting `action=overview&force=1` avg latency by **2.07×** (`1667.93 ms` -> `805.68 ms`, min `560.08 ms`) and warm cached median from `364.67 ms` to `342.61 ms`.
  - `node-agent` (`104 KB` static ELF, `160 kB` VmRSS): zero-dependency Linux mini-server telemetry daemon auto-installed on `x86_64` hosts by `install-agent.sh` (with Python/`ucode` fallback).
  - Upgraded FTLC toolchain `0.4.26` -> `0.5.4` (**2.0× faster** C23 compile time: `1175.8 ms` -> `582.6 ms` avg) and updated `deploy/install-openwrt.{ps1,sh}` to deploy optional `x86_64` binaries & persist them in `/etc/sysupgrade.conf`.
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
- Architecture Decision Records in `docs/decisions/` (`ADR-001` through `ADR-003`).

### Changed
- Polished dark-first glass design tokens (`src/index.css`: top-edge specular sheen, `.glass-inset`/`.glass-dropdown` depth, global `:focus-visible` rings, `prefers-reduced-motion` guards, thin scrollbars) and elevated visual hierarchy, WCAG AA contrast, and alignment across `Sidebar`, `TopBar`, `LoginView`, `OverviewView`, `Mwan3Card`, `CellularCard`, `NetworkView`, `SystemView`, and `SettingsView`.
- Defaulted theme to Dark Mode with a pre-paint inline `<script>` in `index.html` to eliminate white flash on first load (while keeping Light / Dark / Auto switching).
- Multi-WAN active uplink resolution across `wan`, `wanb`, `wan2`, `wan3`, `wan4`, and `wwan` in `dashboard-api`, `dashboard-alert-monitor`, and `OverviewView.tsx`.
- Storage mount reporting reads real filesystem types from `/proc/mounts` and deduplicates repeated mount entries.
- Updated default UI branding, manifest, quick links (`Multi-WAN` replacing `Ruijie eWeb`), and router origin defaults from `:8088` to standard port `80` while maintaining `:8088` compatibility.
- Allowed empty-password login submission in `LoginView.tsx` for fresh OpenWrt installs before `passwd` is configured (enforced by `ubus` once set).

### Fixed
- Full-stack stability & debugging fixes: dynamic active-WAN targeting in `reconnect_wan` and frontend throughput/uptime tracking (`pickActiveWan`), atomic file writes + PID-scoped `/tmp` probe files + Lua 5.4-safe RNG in `dashboard-api` and `dashboard-alert-monitor`, syslog severity parsing, `iputils-ping` RTT parsing, `import_backup` alert cron sync, `NaN`/divide-by-zero guards, unique SVG chart gradient IDs, and dark-mode hover/contrast fixes across views.
- Fixed LuCI menu ordering (`order: 90` in `luci-app-dashboard.json`) so `/cgi-bin/luci/` lands on native `Status -> Overview` instead of hijacking the default view with a stacked Dashboard iframe, styled the LuCI embed container (`?embed=1`) with theme-aware CSS variables, and hid duplicate LuCI sidebar shortcuts when embedded.
- Fixed hardcoded `ARM`, `eMMC`, and `WIB` labels by reporting real CPU architecture (`uname -m`, e.g., `x86_64`), CPU model, and router timezone dynamically across the API and UI.
- Added canonical router link resolver (`src/services/routerLinks.ts`) so all LuCI and Quick App links follow the active router origin (LAN/WAN/VPN) and remain valid after Reset Defaults.
- Fixed `404 Not Found` on LuCI shortcuts across OpenWrt SNAPSHOT / 24.10 by dynamically detecting registered LuCI paths (`luciPaths`) in `dashboard-api`:
  - `Routing` resolves to `/cgi-bin/luci/admin/status/routesj` when `ip-tiny` or `ip-full` is installed (falling back to `/cgi-bin/luci/admin/status/routes` otherwise).
  - `System Logs` quick app resolves to `/cgi-bin/luci/admin/status/logs/syslog` (with automatic `localStorage` migration from `/admin/status/syslog`).
  - `Mount Points` in `SystemView` checks for `block-mount` (`/sbin/block`) and falls back to `/cgi-bin/luci/admin/system/system` when absent.
  - Replaced dead `Terminal` (`:7681`) sidebar link with `Wireless` (`/cgi-bin/luci/admin/network/wireless`) unless `ttyd` is installed.
