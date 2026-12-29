# ADR-001: Extend Lua CGI Backend for OpenWrt SNAPSHOT and x86 Hardware Portability

## Status
Accepted

## Date
2026-12-29

## Context
The dashboard originated on a Ruijie RG-MA3036 (`ipq/ipq50xx`, OpenWrt Chaos Calmer `15.05.1`), where several telemetry and authentication paths relied on platform-specific assumptions:
- Authentication used `nixio.getpw` / `nixio.getsp` / `nixio.crypt`, which fails when `root` uses modern shadow hashes unsupported by legacy `crypt` or has an uninitialized empty password on a fresh OpenWrt install.
- Thermal sensors only read `/sys/class/thermal/thermal_zone0..3` and `/sys/class/hwmon/hwmon0/temp1_input`, returning `0 °C` on x86/Atom boards such as the VeloCloud Edge 510-LTE (`coretemp` exposes `temp2_input`/`temp3_input`, and `mt7925_phy0` sits at `hwmon1/temp1_input`).
- Port status relied on Ruijie's `/tmp/portstatus` or legacy `swconfig`, neither of which exists on x86 routers with direct PCIe NICs (`eth0`–`eth3` Intel I354 `igb`).
- Client enrichment depended on Ruijie's proprietary `/etc/.laninfos.json`.
- Storage mounts hardcoded `ubifs` for non-`/`/`/tmp` filesystems instead of reading actual filesystem types (`ext4`, `overlayfs`, `tmpfs`).

We are deploying this dashboard to a VeloCloud Edge 510-LTE running OpenWrt SNAPSHOT (`x86/64`, Linux `6.18.68`, `apk` package manager) while keeping backward compatibility with older OpenWrt devices.

## Decision
Keep the existing Lua CGI backend (`/www/cgi-bin/dashboard-api` and `/usr/sbin/dashboard-alert-monitor`) and extend it with standard OpenWrt fallbacks rather than rewriting it in a new runtime:
1. **Authentication:** Authenticate first via native OpenWrt `ubus` (`session.login`, immediately destroying the temporary `ubus_rpc_session`), falling back to `nixio.crypt` for legacy Chaos Calmer routers without `rpcd` session login.
2. **Thermals:** Probe `/sys/class/thermal/thermal_zone0..7` first, then scan `/sys/class/hwmon/hwmon*/temp*_input` with human-readable labels (`CPU 0`, `CPU 1`, `WiFi`), preferring CPU `coretemp`/`k10temp`/`acpitz` for the headline router temperature.
3. **Ports:** Preserve `/tmp/portstatus` and `swconfig` probing, and fall back to `/sys/class/net/eth*/{operstate,carrier,speed,duplex}` mapped against `/etc/config/network` (`GE1`–`GE4`, distinguishing `WAN`, `WAN2`, and `LAN`).
4. **Clients:** Preserve `/etc/.laninfos.json` when present, and fall back to `iw dev` / `iw dev <ap> station dump` (Wi-Fi SSID, band, RSSI, link rate, uptime) combined with `ip -4 neigh show dev br-lan` (wired active reachability).
5. **Storage:** Read real filesystem types from `/proc/mounts` and deduplicate mounts (e.g., `/boot` mounted twice during x86 preinit).

## Alternatives Considered

### Rewrite the Backend in `ucode`
- **Pros:** `ucode` is preinstalled on OpenWrt 24.10+ / SNAPSHOT with zero extra packages.
- **Cons:** ~2,000 lines of tested Lua (`dashboard-api` + `dashboard-alert-monitor`) would have to be ported and re-verified, and compatibility with Chaos Calmer `15.05.1` (which lacks `ucode`) would be broken.
- **Rejected:** Installing `lua`, `lua-cjson`, `libubus-lua`, and `luci-lib-nixio` via `apk` adds only `~0.4 MiB` on a `6.6 GiB` overlay while preserving a single cross-version backend.

### Replace the CGI Backend with Direct Browser-to-`/ubus` Calls
- **Pros:** Removes the CGI script entirely.
- **Cons:** Exposes raw `ubus` endpoints to browser logic, requires custom `rpcd` ACLs for parallel ICMP/RTSP/agent probing, and breaks server-side session cookies, rate limiting, and cron alert sharing.
- **Rejected:** The CGI layer keeps probing, caching, auth rate limiting, and cron monitoring unified.

## Consequences
- Modern OpenWrt `x86/64` and `arm64` routers require four lightweight packages (`lua`, `lua-cjson`, `libubus-lua`, `luci-lib-nixio`), automatically installed by `deploy/install-openwrt.ps1` and `deploy/install-openwrt.sh`.
- Existing Chaos Calmer / Ruijie RG-MA3036 paths remain intact; no legacy behavior was removed.
- Login works out of the box with OpenWrt `root` credentials via `rpcd`/`ubus`, including SHA-512 shadow hashes and uninitialized empty passwords (enforced immediately once `passwd` is set).
