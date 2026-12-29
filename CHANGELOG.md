# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Conventional Commits](https://www.conventionalcommits.org/).

## [1.1.0] - 2026-12-29

### Added
- Modern OpenWrt 24.10 / SNAPSHOT (`x86/64`, e.g., VeloCloud Edge 510-LTE) support on standard HTTP port `80`.
- Native `ubus` (`session.login`) authentication in `openwrt/www/cgi-bin/dashboard-api` with `nixio.crypt` fallback for legacy OpenWrt `15.05.1`.
- Hardware thermal sensor discovery across `/sys/class/hwmon/hwmon*/temp*_input` (CPU `coretemp` cores + Wi-Fi radio thermals such as `mt7925_phy0`).
- Direct PCIe Ethernet port telemetry (`/sys/class/net/eth*/{operstate,carrier,speed,duplex}`) mapped to `GE1`–`GE4` roles when `swconfig` / `/tmp/portstatus` are absent.
- Standard OpenWrt client enrichment via `iw dev <ap> station dump` (Wi-Fi SSID, band, RSSI, link rate, connected uptime) and `ip -4 neigh show dev br-lan`.
- Modern JS LuCI integration (`/usr/share/luci/menu.d/luci-app-dashboard.json` and `/www/luci-static/resources/view/status/dashboard.js`).
- Deployment scripts `deploy/install-openwrt.ps1` and `deploy/install-openwrt.sh` with automatic `apk`/`opkg` Lua dependency installation and `/etc/sysupgrade.conf` persistence.
- Architecture Decision Records in `docs/decisions/` (`ADR-001` through `ADR-003`).

### Changed
- Multi-WAN active uplink resolution across `wan`, `wanb`, `wan2`, `wan3`, `wan4`, and `wwan` in `dashboard-api`, `dashboard-alert-monitor`, and `OverviewView.tsx`.
- Storage mount reporting reads real filesystem types from `/proc/mounts` and deduplicates repeated mount entries.
- Updated default UI branding, manifest, quick links (`Multi-WAN` replacing `Ruijie eWeb`), and router origin defaults from `:8088` to standard port `80` while maintaining `:8088` compatibility.
- Allowed empty-password login submission in `LoginView.tsx` for fresh OpenWrt installs before `passwd` is configured (enforced by `ubus` once set).

### Fixed
- Fixed LuCI menu ordering (`order: 90` in `luci-app-dashboard.json`) so `/cgi-bin/luci/` lands on native `Status -> Overview` instead of hijacking the default view with a stacked Dashboard iframe, styled the LuCI embed container (`?embed=1`) with theme-aware CSS variables, and hid duplicate LuCI sidebar shortcuts when embedded.
- Fixed hardcoded `ARM`, `eMMC`, and `WIB` labels by reporting real CPU architecture (`uname -m`, e.g., `x86_64`), CPU model, and router timezone dynamically across the API and UI.
- Added canonical router link resolver (`src/services/routerLinks.ts`) so all LuCI and Quick App links follow the active router origin (LAN/WAN/VPN) and remain valid after Reset Defaults.
- Fixed `404 Not Found` on LuCI shortcuts across OpenWrt SNAPSHOT / 24.10 by dynamically detecting registered LuCI paths (`luciPaths`) in `dashboard-api`:
  - `Routing` resolves to `/cgi-bin/luci/admin/status/routesj` when `ip-tiny` or `ip-full` is installed (falling back to `/cgi-bin/luci/admin/status/routes` otherwise).
  - `System Logs` quick app resolves to `/cgi-bin/luci/admin/status/logs/syslog` (with automatic `localStorage` migration from `/admin/status/syslog`).
  - `Mount Points` in `SystemView` checks for `block-mount` (`/sbin/block`) and falls back to `/cgi-bin/luci/admin/system/system` when absent.
  - Replaced dead `Terminal` (`:7681`) sidebar link with `Wireless` (`/cgi-bin/luci/admin/network/wireless`) unless `ttyd` is installed.
