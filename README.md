<div align="center">

# OpenWrt Dashboard

[![Release](https://img.shields.io/github/v/release/wenasong/openwrt-dashboard?style=for-the-badge&color=0ea5e9&label=Release)](https://github.com/wenasong/openwrt-dashboard/releases/latest)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%20%7C%2024.10%20%7C%20SNAPSHOT-4f46e5?style=for-the-badge)](https://openwrt.org/)
[![Architectures](https://img.shields.io/badge/Arch-x86__64%20%7C%20ARM64%20%7C%20ARM%20%7C%20MIPS%20%7C%20RISC--V-00b894?style=for-the-badge)](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
[![Native Engine](https://img.shields.io/badge/x86__64%20Default-FTLC%200.5.4%20C23%20(%3C25ms)-10b981?style=for-the-badge)](docs/decisions/ADR-004-ftlc-native-c23-accelerators.md)
[![Stack](https://img.shields.io/badge/Stack-React%2019%20%2B%20C23%20%2F%20Lua%20CGI-6366f1?style=for-the-badge)](docs/decisions/ADR-004-ftlc-native-c23-accelerators.md)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-f59e0b?style=for-the-badge)](https://www.conventionalcommits.org/)

<p align="center">
  <strong>A modern, zero-flash dark-first telemetry &amp; management dashboard for any OpenWrt router or x86/ARM network appliance.</strong><br />
  Powered by <strong>FTLC 0.5.4 C23 native acceleration</strong> by default on <code>x86_64</code> (<strong>~22 ms</strong> LAN warm polls) with automatic zero-config <strong>Lua + <code>ubus</code></strong> fallback on ARM64, ARM, MIPS, and RISC-V — <strong>zero Node.js on the router</strong> and <strong>zero steady-state flash writes</strong>.
</p>

<p align="center">
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-automatic-hardware--capability-discovery">Auto-Discovery</a> •
  <a href="#-ftlc-c23-native-acceleration-default-on-x86_64">FTLC Native Benchmarks</a> •
  <a href="#-key-features">Features</a> •
  <a href="#%EF%B8%8F-architecture">Architecture</a> •
  <a href="#-quick-install">Quick Install</a> •
  <a href="#-reference-tested-hardware">Reference Hardware</a>
</p>

</div>

---

<div align="center">
  <img src="docs/screenshots/overview.png" alt="OpenWrt Dashboard — Full-Page Dark Mode Overview" width="100%" />
  <sub><em>Router &amp; Homelab Overview — dark-first frosted-glass UI with real CPU/ISA telemetry, uniform RJ45 port state, Multi-WAN failover, and QManager-style 4G/5G cellular metrics.</em></sub>
</div>

---

## 🔍 Automatic Hardware & Capability Discovery

One single codebase adapts automatically to **any OpenWrt 23.05, 24.10, or SNAPSHOT board** (`x86_64`, `ARM64`, `ARM`, `MIPS`, `RISC-V`) with zero hardcoded board assumptions:

- **CPU Model, Topology & Hardware ISA** — Parses `/proc/cpuinfo` and `cpufreq` to report the real CPU model name, `xC/xT` physical-core / logical-thread count, live clock frequency (`MHz`), architecture (`x86_64`, `ARM64`, `ARM`, `MIPS`, `RISC-V`), and hardware instruction sets (`AES-NI`, `AVX-512`, `AVX2`, `SSE4.2`, `PCLMUL`, `SHA-NI`, `RDRAND`, `VT-x`, `AMD-V`, `NEON`, `CRC32`, `SVE`, `LSE`).
- **Multi-Sensor Thermal Discovery** — Automatically reads both `/sys/class/thermal/thermal_zone*` and `/sys/class/hwmon/hwmon*/temp*_input` (CPU `coretemp` sensors, board sensors, and Wi-Fi radio thermals).
- **Physical Ethernet Port, Bridge FDB & Interactive Topology** — Supports `swconfig`, DSA switch ports, and direct PCIe NICs (`/sys/class/net/eth0`–`eth7`) with live link speed, duplex, per-port realtime `rxBps`/`txBps`, uniform state-driven indicators (blue when connected, muted grey when disconnected), and zero-fork Linux Bridge FDB (`/sys/class/net/br-lan/brforward`) + RTNETLINK `RTM_GETNEIGH` reachability so live DHCP & Static IP hosts appear on their exact physical RJ45 port inside the **Interactive Network Topology** view (zero `<foreignObject>` dual-layer mobile canvas, zero ghost `br-lan` nodes).
- **Multi-Protocol LAN Discovery (`dashboard-discover`) & Static IP Clients** — Zero-fork `102 KB` / `284 kB` RSS C23 daemon passively listens for **LLDP**, **CDP**, **MNDP**, and **mDNS**, runs lightweight **NBNS**, **HTTP `<title>`** (`16 KiB` buffer), and built-in **IEEE OUI** vendor resolution, automatically names L2 switches on Topology, tags `clients[]` with discovery protocol badges (`LLDP`/`CDP`/`MNDP`/`mDNS`/`NBNS`/`HTTP`/`OUI`), and discovers Static IP LAN hosts across `br-lan` and VLAN subinterfaces (`br-lan.*`) alongside `DHCP` / `Static` filters.
- **Multi-WAN (`mwan3`) Failover & Per-WAN Internet Sources** — Automatically appears on **Overview**, **Network**, and **Topology** whenever `mwan3` is registered on `ubus`, showing unified **`WAN 1` / `WAN 2` / `WAN 3` / `LTE`** labels, exact active-tier load-balanced shares (`60% / 40%`), emerald-highlighted active & Hot-Standby states, per-WAN upstream Internet Source telemetry (`publicIp`, `isp`, `asn`, `latencyMs`, `jitterMs`, `lossPct` via `dashboard-probe wan-sources`), live RX/TX speeds on Topology lines, and reachability probe targets.
- **4G / 5G Cellular (`ModemManager`) Card** — Automatically renders a QManager-inspired cellular card whenever a ModemManager modem is detected, featuring a 5-bar signal strength meter, segmented **RSRP / RSRQ / SINR / RSSI** RF quality tiles, carrier/PLMN & SIM status, masked/toggleable ICCID & IMEI, APN/IPv4/traffic counters, and 1-click **Reconnect LTE**.
- **GNSS Location & Stratum 1 NTP Server (`chrony` + `dashboard-gpsd`)** — Automatically renders a live GNSS + NTP card when modem GNSS or `chrony` is active, displaying fix mode (`3D Fix` / `2D Fix` / `Searching`), masked/toggleable coordinates with copy & OpenStreetMap link, altitude/speed/heading/HDOP, multi-constellation satellite counts (`GPS`, `GLONASS`, `BeiDou`, `Galileo`), `chrony` UDP `:123` LAN server status, and `GPS (SHM 0)` Stratum 1 refclock promotion alongside fallback NTP peers.
- **Dynamic LuCI Routes & Non-Stacking Menu** — Probes registered LuCI modules so shortcuts never 404 across OpenWrt versions (`routesj` vs `routes`, `logs/syslog` vs `syslog`, `mounts` vs `system`, `modemmanager`, `wireless` vs `ttyd`). Registers **Status → Dashboard** at `order: 90` with a theme-aware embed container (`?embed=1`) so `/cgi-bin/luci/` stays native.

---

## 📸 Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <strong>Network, Clients, DHCP ACL &amp; Speedtest</strong><br /><br />
      <img src="docs/screenshots/network.png" alt="Network, Connected Clients, DHCP Access Control & Speedtest" width="100%" />
    </td>
    <td align="center" width="50%">
      <strong>System, Schedules, Backup &amp; OTA Updater</strong><br /><br />
      <img src="docs/screenshots/system.png" alt="System, Storage, Processes, Logs, Schedules & OTA Updater" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Notifications Center &amp; 17 Bot Alert Templates</strong><br /><br />
      <img src="docs/screenshots/notifications.png" alt="Notifications Center & Bot Alert Templates" width="100%" />
    </td>
    <td align="center" width="50%">
      <strong>Connection Settings &amp; Quick Services Dock</strong><br /><br />
      <img src="docs/screenshots/settings.png" alt="Connection Settings & Quick Services Dock" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <strong>Zero-Flash Dark-First Glass Login</strong><br /><br />
      <img src="docs/screenshots/login.png" alt="Dark-First Glass Login Screen" width="75%" />
    </td>
  </tr>
</table>

---

## ✨ Key Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>📊 Hardware Telemetry &amp; Zero-Flash Dark UI</h4>
      Pre-paint Dark Mode default (with Light / Dark / Auto switching), live WAN throughput charts, CPU/temperature sparklines, memory breakdown with 1-click <strong>Release RAM</strong>, Conntrack utilization, and 4-column storage mount cards.
    </td>
    <td width="50%" valign="top">
      <h4>🔐 Native OpenWrt Authentication</h4>
      Sign in with your standard OpenWrt <code>root</code> account via native <code>ubus</code> <code>session.login</code> (with <code>nixio.crypt</code> fallback), <code>HttpOnly</code> session cookies, brute-force rate limiting, and strict <code>401</code> API protection.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🌐 Interactive Topology, Multi-WAN, Cellular &amp; GPS/NTP</h4>
      Dual-layer mobile-safe <strong>Interactive Physical Network Topology</strong> with 1-to-1 per-WAN Internet Sources (<code>WAN 1</code>/<code>WAN 2</code>/<code>WAN 3</code>/<code>LTE</code>), live 2-line per-port TX/RX edge speeds, L2 switch auto-naming, QManager-style <code>ModemManager</code> 4G/5G RF card, realtime GNSS + <code>chrony</code> Stratum 1 LAN NTP server card, and on-demand router-side <strong>WAN Speedtest</strong>.
    </td>
    <td width="50%" valign="top">
      <h4>🛡️ Static IP &amp; DHCP Clients, Discovery, ACL &amp; QoS</h4>
      Combines DHCP leases with RTNETLINK-verified <strong>Static IP LAN hosts</strong> (<code>Online</code> vs <code>Idle</code>, <code>DHCP</code> / <code>Static</code> filters) enriched with <strong>LLDP/CDP/MNDP/mDNS/NBNS/HTTP/OUI</strong> discovery badges, physical RJ45 port tags, <strong>Static DHCP Leases</strong>, <strong>MAC Whitelist / Blacklist</strong>, device aliases &amp; icons, and per-client <strong>bandwidth limiting &amp; block policies</strong> via native OpenWrt <code>nftables</code> (<code>firewall4</code>) and <code>tc</code>.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🔔 Notifications Center &amp; Cron Schedules</h4>
      Dedicated Notifications view with live alert history and 17 customizable <strong>Telegram</strong>, <strong>ntfy</strong>, and <strong>Discord</strong> message templates, plus <strong>Scheduled Reboot</strong> and AP-safe <strong>Wi-Fi / LED Night Schedules</strong> (never drops STA Wi-Fi uplinks).
    </td>
    <td width="50%" valign="top">
      <h4>🖥️ Mini Servers, IP Cameras, Backup &amp; OTA</h4>
      Hardware-agnostic fleet monitoring for any Linux mini server, SBC, or secondary OpenWrt node (<code>:9109</code> agent or ICMP), RTSP/ONVIF <strong>IP Cameras</strong> monitor with <code>:554</code> port probe, 1-click JSON backup/restore, <code>Cmd/Ctrl+K</code> global search, and built-in <strong>GitHub OTA Updater</strong>.
    </td>
  </tr>
</table>

---

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph Client["Desktop Browser / Mobile PWA"]
    UI["React 19 + Tailwind v4 SPA<br/>Dark-First Frosted Glass UI"]
  end

  subgraph Router["OpenWrt Router (23.05 / 24.10 / SNAPSHOT)"]
    UHTTPD["uhttpd (:80 / :443)<br/>Root / -&gt; /www/dashboard/ (.gz)"]
    CGI["FTLC C23 CGI Fast-Path (x86_64 default)<br/>/www/cgi-bin/dashboard-api (~12ms local)"]
    LUA["Lua CGI Backend (fallback &amp; mutations)<br/>/usr/sbin/dashboard-api-lua"]
    NATIVE["FTLC C23 Daemons &amp; Probers<br/>dashboard-telemetry · dashboard-probe<br/>dashboard-discover · dashboard-gpsd (SHM 0 -&gt; chrony)"]
    HELPERS["Helper Scripts &amp; Cron<br/>alert-monitor · client-control<br/>schedule-runner · speedtest · updater"]
    SYS["OpenWrt ubus · /proc · /sys/class/hwmon<br/>mwan3 · mmcli · chrony · nftables · /etc/dashboard"]
  end

  subgraph Network["LAN Fleet &amp; External Probes"]
    SRV["Linux / OpenWrt Mini Servers<br/>node-agent (:9109, 160 kB RSS)"]
    CAM["IP Cameras (CCTV)<br/>ICMP + RTSP TCP (:554)"]
    ISP["ISP Targets &amp; Speedtest<br/>1.1.1.1 · 8.8.8.8 · WAN GW"]
    HOOK["Telegram / ntfy / Discord<br/>Alert &amp; Recovery Webhooks"]
  end

  UI <-->|HTTP/HTTPS + HttpOnly Cookie| UHTTPD
  UHTTPD --> CGI
  CGI -->|warm GET overview| NATIVE
  CGI -->|POST / force=1 / stale meta| LUA
  LUA <--> NATIVE
  LUA <--> SYS
  HELPERS <--> NATIVE
  HELPERS <--> SYS
  NATIVE --> SRV
  NATIVE --> CAM
  NATIVE --> ISP
  HELPERS -->|Webhook POST| HOOK
```

### Design & Security Highlights
- **Zero Steady-State Flash Wear** — All polling caches (`overview-meta`, `gps`, `ntp`, `cellular`, `isp`, `speedtest`, `sessions`, `rates`) live in `/tmp` (`tmpfs`), preserving eMMC/NAND/flash longevity.
- **Canonical Origin Links** — `src/services/routerLinks.ts` rebases all LuCI and Quick Services links to the active browser origin (LAN, WAN, or VPN) so switching subnets never breaks navigation or Reset Defaults.
- **Safe Mutating Controls** — Critical actions (`Reconnect WAN`, `Reconnect LTE`, `Reboot Router`, port/interface power toggles, OTA upgrade) require authentication and UI confirmation, with admin self-lockout protection on DHCP ACL & client blocking.

---

## ⚡ FTLC C23 Native Acceleration (Default on `x86_64`)

On `x86_64` OpenWrt routers, **`deploy/install-openwrt.ps1`** and **`deploy/install-openwrt.sh`** automatically compile, ISA-audit, and deploy **6 zero-dependency C23 static binaries** built with **[FTLC](https://rysana.com/ftlc) `0.5.4`** (`-O3 -march=x86-64 -mno-fma -mno-avx -Wall`). Every executable `PT_LOAD` (`R E`) segment is audited by `readelf` + `objdump` for **0** AVX/AVX2/AVX-512/FMA/BMI1/BMI2 opcodes so low-power Atom/Silvermont CPUs run safely with zero `SIGILL` risk. On `ARM64`, `ARM`, `MIPS`, and `RISC-V` routers (or when passing `-SkipFtlc` / `SKIP_FTLC=1`), the dashboard automatically falls back to pure Lua/Python with zero configuration changes (see [ADR-004](docs/decisions/ADR-004-ftlc-native-c23-accelerators.md) and [ADR-006](docs/decisions/ADR-006-ftlc-lan-discovery-and-rtnetlink-reachability.md)).

| Binary (`openwrt/native/*.c`) | Size | Router Path | Role |
| :--- | ---: | :--- | :--- |
| **`dashboard-cgi`** | `64,896 B` | `/www/cgi-bin/dashboard-api` | Zero-Lua-VM warm `GET ?action=overview` fast-path (`system.telemetryEngine = "ftlc-c23-cgi"`), C-level CORS &amp; session auth, live `rxBps`/`txBps` + `neighbors` pass-through, transparent `execv` to `/usr/sbin/dashboard-api-lua` on mutations/`force=1`/stale meta |
| **`dashboard-telemetry`** | `160,768 B` | `/usr/sbin/dashboard-telemetry` | Single zero-fork syscall collector (`~11.5 ms`): CPU/ISA/topology, thermals, RAM, storage, net rates &amp; per-port `rxBps`/`txBps`, UP-port Linux bridge FDB (`brforward`), RTNETLINK `RTM_GETNEIGH` reachability, conntrack, top 12 processes, DHCP/static leases, `/etc/hosts`, router `localMacs`, `wanSources`, `neighbors`, and `luciPaths` |
| **`dashboard-probe`** | `106,688 B` | `/usr/sbin/dashboard-probe` | Non-blocking `poll()` parallel ICMP/TCP/HTTP prober + `wan-sources` (`SO_MARK` + `SO_BINDTODEVICE` per-WAN ICMP &amp; GeoIP caching to `/tmp/dashboard-wan-sources.json`) used by `dashboard-api`, `dashboard-alert-monitor`, and `dashboard-speedtest` |
| **`dashboard-discover`** | `102,208 B` | `/usr/sbin/dashboard-discover` | `~284 kB` RSS `procd` multi-protocol LAN discovery daemon: passive L2 **LLDP** (`0x88cc`) / **CDP** (`0x2000`), UDP **MNDP** (`:5678`) / **mDNS** (`:5353` + PTR), active **NBNS** (`:137`), **HTTP `<title>`** (`:80`/`:18789`, `16 KiB` buffer), and IEEE **OUI** lookup into `/tmp/dashboard-neighbors.json` |
| **`dashboard-gpsd`** | `104,832 B` | `/usr/sbin/dashboard-gpsd` | `168 kB` RSS GNSS NMEA daemon (serial + `mmcli` fallback + XTRA3/NTP UTC assist) feeding `chrony` SysV SHM unit 0 (`0x4e545030`) and atomic `/tmp/dashboard-{gps,ntp}.json` |
| **`node-agent`** | `104,128 B` | `/www/dashboard/agent/node-agent-x86_64` | `160 kB` RSS telemetry daemon for `x86_64` Linux mini servers (auto-installed by `install-agent.sh` with Python/`ucode` fallback on ARM64/ARM) |

### Verified Live Benchmarks (Intel Atom C2358 @ 1.74 GHz, OpenWrt SNAPSHOT `r39880`, Kernel `6.18.68`)

| Benchmark Metric | Pure Lua Baseline | Old FTLC `0.4.26` | FTLC `0.5.4` (Telemetry+Probe) | FTLC `0.5.4` Default (`dashboard-cgi` + 6 binaries) | Gain vs. Baseline |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **Warm `overview`** (on-router direct, 10×) | `~309 ms` | — | `~130 ms` (Lua+FTLC) | **`11.1 ms` min / `12.8 ms` avg / `13.0 ms` med** | **~24× faster** |
| **Warm `overview`** (LAN `curl.exe`, `ftlc-c23-cgi`) | `~364 ms` | — | `~342 ms` | **`20.4–26.4 ms` median** *(with FDB + RTNETLINK + discovery)* | **~14–17× faster** |
| **Warm `overview`** (PowerShell `IWR`, 10×, same client) | `359.5 / 364.3 / 364.7 ms` | — | `340.2 / 351.9 / 342.6 ms` | **`89.8 / 104.3 / 100.4 ms`** *(min/avg/med)* | **3.63× faster** |
| **Fresh `overview&force=1`** (3× min / avg / med) | `1,560.7 / 1,667.9 / 1,564.1 ms` | — | `560.1 / 805.7 / 896.8 ms` | **`438.2 / 693.3 / 720.6 ms`** | **2.41× faster avg** (`3.56×` min) |
| **3-binary C23 compile** (`ftlc -O3`, avg / min) | N/A | `1,175.8 / 938.9 ms` | **`582.6 / 523.9 ms`** | **`582.6 / 523.9 ms`** | **2.02× faster** compile |
| **`dashboard-telemetry`** standalone (avg / min) | N/A | `10.82 / 10.73 ms` | `10.75 / 9.34 ms` | **`11.51 / 10.28 ms`** *(+`bridgeFdb`/`RTM_GETNEIGH`/`rxBps`)* | 0 shell forks |
| **`dashboard-probe isp`** (3 targets × 2 ICMP, avg) | ~`1,100 ms` | `46.34 ms` | **`45.92 ms`** | **`45.92 ms`** | **~24× faster** |
| **Daemons (`node-agent` / `gpsd` / `discover` `VmRSS`)** | ~`14 MB` (`python3`) | `168 kB` (`node-agent`) | `160 kB` (`node-agent`) | **`160 kB`** / **`168 kB`** / **`284 kB`** | **50–85× less RAM** |
| **Atom C2358 ISA audit** (`PT_LOAD R E`) | N/A | `0` AVX/FMA/BMI2 | `0` AVX/FMA/BMI2 | **`0` AVX/FMA/BMI2 across all 6 binaries** | 0 `SIGILL` risk |

---

## 🚀 Quick Install

### Prerequisites
- **Router**: OpenWrt `23.05`, `24.10`, or `SNAPSHOT` with SSH access (`root`) and `uhttpd`.
- **Build Machine**: Node.js `18+`, `npm`, and OpenSSH (`ssh` / `scp`). Optional **[FTLC](https://rysana.com/ftlc) `0.5.4+`** (auto-detected on `PATH`, `~/.ftlc/bin/ftlc`, or WSL `kali-linux`) enables default `x86_64` C23 acceleration; gracefully skipped if absent.
- **Router Packages**: Both deploy scripts automatically install missing Lua runtime packages (`lua`, `lua-cjson`, `libubus-lua`, `luci-lib-nixio`) via `apk` or `opkg`, register all installed files in `/etc/sysupgrade.conf` to survive `sysupgrade`, and restart `rpcd` + `uhttpd`.

### Deploy from Windows PowerShell
```powershell
git clone https://github.com/wenasong/openwrt-dashboard.git
cd openwrt-dashboard
npm.cmd install
powershell -ExecutionPolicy Bypass -File .\deploy\install-openwrt.ps1 -Target "root@<ROUTER_IP>"
# Opt out of native FTLC build/upload (pure Lua mode):
# powershell -ExecutionPolicy Bypass -File .\deploy\install-openwrt.ps1 -Target "root@<ROUTER_IP>" -SkipFtlc
```

### Deploy from Linux / macOS / WSL
```bash
git clone https://github.com/wenasong/openwrt-dashboard.git
cd openwrt-dashboard
npm install
chmod +x deploy/install-openwrt.sh
./deploy/install-openwrt.sh root@<ROUTER_IP>
# Opt out of native FTLC build/upload (pure Lua mode):
# SKIP_FTLC=1 ./deploy/install-openwrt.sh root@<ROUTER_IP>
```

### Accessing the Dashboard

| Endpoint | URL (Standard Port `80`) |
| :--- | :--- |
| **Gateway Root (Default Redirect to Dashboard)** | `http://<ROUTER_IP>/` *(zero-flash dark redirect to `/dashboard/`; original LuCI redirect backed up at `/www/index.html.luci.bak`)* |
| **Standalone Dashboard (PWA)** | `http://<ROUTER_IP>/dashboard/` |
| **Inside OpenWrt LuCI (`Status → Dashboard`)** | `http://<ROUTER_IP>/cgi-bin/luci/admin/status/dashboard` |
| **Native LuCI Overview (Unchanged)** | `http://<ROUTER_IP>/cgi-bin/luci/` |
| **Live JSON API (Auth Required)** | `http://<ROUTER_IP>/cgi-bin/dashboard-api?action=overview` |

Sign in using your OpenWrt **`root`** credentials (empty password is supported on fresh OpenWrt installs before `passwd` is configured).

---

## 💿 Prebuilt USB Images (Edge 510 & Edge 680)

Ready-to-boot **OpenWrt `x86/64` SNAPSHOT (`r39880-7ae9c34e66`, Kernel `6.18.68`)** USB images built with [`firmware-builder/build-images.sh`](firmware-builder/build-images.sh) — pre-loaded with the full SPA, all **5 FTLC `0.5.4` Atom-safe C23 binaries** (`0` AVX/FMA/BMI2), `mwan3` (`smart_balance`), `chrony` Stratum-1-ready NTP, flash/eMMC wear saver (`noatime,nodiratime,commit=300`, `ro /boot`, RAM `logd`, weekly `fstrim`), board watchdog disable, and the 1-command internal storage installer (`edge-install-emmc`):

| Target Appliance | Boot / Console | Image Download | Size | SHA-256 |
| :--- | :--- | :--- | ---: | :--- |
| **VeloCloud Edge 510** | Legacy BIOS MBR · `ttyS1` (`115200n8`) | [`openwrt-velocloud-edge510-x86-64-usb-combined.img.gz`](https://github.com/wenasong/openwrt-dashboard/raw/main/firmware-builder/images/openwrt-velocloud-edge510-x86-64-usb-combined.img.gz) | `26.24 MB` | `545345d573530642fa61eee17088440de4893fc027258410965e7ba4c64912b5` |
| **VeloCloud Edge 680 / VEP1485** | Native UEFI GPT · `ttyS0` (`115200n8`) | [`openwrt-velocloud-edge680-x86-64-usb-combined-efi.img.gz`](https://github.com/wenasong/openwrt-dashboard/raw/main/firmware-builder/images/openwrt-velocloud-edge680-x86-64-usb-combined-efi.img.gz) | `18.35 MB` | `27473cf1e5c9544bb4addb946c36a3289c5a61594e8cff2ae99ec0ceaa99a3ca` |

Checksums manifest: [`firmware-builder/images/SHA256SUMS`](firmware-builder/images/SHA256SUMS)

### Flash to USB & Install to Internal eMMC / Flash
1. **Flash USB stick** — On Windows use **[Rufus](https://rufus.ie/)** (DD mode, accepts `.img.gz` directly), or on Linux/macOS:
   ```bash
   gzip -dc openwrt-velocloud-edge510-x86-64-usb-combined.img.gz | sudo dd of=/dev/sdX bs=4M status=progress conv=fsync
   ```
   *(On Edge 680 / VEP1485, keep BIOS set to **UEFI only** with CSM disabled.)*
2. **Boot live from USB** — Watchdog disable (`i2c-ismt` PIC `0x24` on Edge 510; WDT `0x22` + CPLD `0x31` + SFP+ TX enable on Edge 680), `acpi_enforce_resources=lax`, and the flash wear saver run automatically on first boot.
3. **Clone Live USB -> Internal eMMC / SSD (1 command)** — SSH into the running USB system and run:
   ```sh
   # Auto-detect internal eMMC (/dev/mmcblk0) or internal SSD/flash (excludes live boot USB):
   edge-install-emmc
   # Or target explicitly non-interactively:
   edge-install-emmc --target /dev/mmcblk0 --yes
   ```
   `edge-install-emmc` clones boot + rootfs partitions, expands the overlay partition to 100% of internal storage, updates target `/boot/grub/grub.cfg` `PARTUUID`, and refuses to overwrite the running USB stick. Remove the USB drive and reboot.

### Rebuild Images Locally
```bash
bash firmware-builder/build-images.sh
```

---

## 🧪 Reference Tested Hardware

The dashboard runs on **any** supported OpenWrt device with no hardware-specific code edits. Below is an example reference configuration used during continuous end-to-end validation (shown in the screenshots and benchmarks above):

| Component | Reference Example Configuration |
| :--- | :--- |
| **Appliance** | VeloCloud Edge 510-LTE (`x86/64` network appliance) |
| **CPU** | Intel Atom C2358 @ 1.74 GHz (`2C/2T`, `x86-64`, `AES-NI`, `SSE4.2`, `PCLMUL`, `POPCNT`, `RDRAND`, `VT-x`) |
| **Firmware** | OpenWrt `SNAPSHOT` `r39880` (Kernel `6.18.68`, `apk`, `firewall4` / `nftables`, `chrony 4.9`) |
| **Wired Ports** | 4× Intel I354 Gigabit Ethernet (`igb`, `eth0`–`eth3` mapped to `GE1`–`GE4`) |
| **Wireless** | MediaTek MT7925 Wi-Fi 7 (`mt7925e`, concurrent AP + STA uplink) |
| **Cellular & GNSS** | Sierra Wireless EM7430 LTE + GNSS (`ModemManager` / `mmcli` on `wan4`, SHM 0 -> `chrony` Stratum 1) |
| **Multi-WAN** | `mwan3` failover across `wan` (`GE1`), `wanb` (`GE2`), `wan3` (`Wi-Fi`), and `wan4` (`LTE`) |

---

## 🤖 Mini Server Telemetry Agent

Monitor any LAN Linux mini server, x86 NUC, ARM64 SBC (Raspberry Pi, Orange Pi, etc.), or secondary OpenWrt node alongside your router. On `x86_64` hosts, `install-agent.sh` automatically installs the **`160 kB` RSS FTLC C23 `node-agent`** binary, falling back seamlessly to `python3` or `ucode` on ARM64/ARM/MIPS/RISC-V:

- **Linux Host / SBC (Debian / Ubuntu — `systemd`):**
  ```bash
  curl -fsSL http://<ROUTER_IP>/dashboard/agent/install-agent.sh | sudo sh -s -- <ROUTER_IP>
  ```
- **Secondary OpenWrt Node (`procd`):**
  ```sh
  curl -fsSL http://<ROUTER_IP>/dashboard/agent/install-agent.sh | sh -s -- <ROUTER_IP>
  ```

Verify locally on the node:
```bash
curl -s http://127.0.0.1:9109/metrics
```
Prefer an agentless setup? Each mini server can also be monitored via **SSH Key** or **ICMP Ping Only**.

---

## 💻 Local Development & Documentation

### Commands

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start Vite dev server proxying `/cgi-bin/dashboard-api` to `VITE_OPENWRT_URL` (default `http://192.168.1.1`) |
| `npm run build` | Type-check (`tsc -b`), emit `dist/version.json`, and build production assets to `dist/` |
| `npm run build:ftlc` | Compile all 6 `openwrt/native/*.c` C23 accelerators via FTLC and run the Atom C2358 ISA safety audit |
| `npm run preview` | Preview built `dist/` locally |
| `.\deploy\install-openwrt.ps1 -Target root@<IP> [-SkipFtlc]` | Build SPA + default FTLC C23 binaries and deploy from Windows PowerShell |
| `[SKIP_FTLC=1] ./deploy/install-openwrt.sh root@<IP>` | Build SPA + default FTLC C23 binaries and deploy from Linux/macOS/WSL |

Point the local dev proxy to any router on your LAN:
```bash
VITE_OPENWRT_URL=http://<ROUTER_IP> npm run dev
```

### Architecture Decision Records & Changelog
- [CHANGELOG.md](CHANGELOG.md) — Release notes and feature history.
- [ADR-001: OpenWrt SNAPSHOT & Multi-Architecture Backend Portability](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
- [ADR-002: Standard Port 80 & Modern JS LuCI Integration](docs/decisions/ADR-002-modern-luci-integration-and-port80.md)
- [ADR-003: Multi-WAN Active Uplink Resolution & Flash-Friendly Caching](docs/decisions/ADR-003-multiwan-telemetry-and-nand-wear.md)
- [ADR-004: Adopt FTLC C23 Native Accelerators as Default on x86_64 with Automatic Lua Fallback](docs/decisions/ADR-004-ftlc-native-c23-accelerators.md)
- [ADR-005: Interactive Physical Network Topology, Mobile Dual-Layer Rendering & Root `/` Dashboard Entry](docs/decisions/ADR-005-interactive-topology-and-root-dashboard-entry.md)
- [ADR-006: FTLC C23 Multi-Protocol LAN Discovery (`dashboard-discover`) & RTNETLINK Client Reachability](docs/decisions/ADR-006-ftlc-lan-discovery-and-rtnetlink-reachability.md)
- [ADR-007: Dual-WAN Multi-Stream Load Balancing, CAKE Ingress Shaping & `firewall4` Offload Constraints](docs/decisions/ADR-007-dualwan-load-balance-cake-and-fw4-offload.md)

### Contributing
This repository uses **[Conventional Commits v1.0.0](https://www.conventionalcommits.org/)**. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and local hook setup.

---

<div align="center">
  <sub>An independent community web dashboard for <strong>OpenWrt</strong>.<br />
  <em>OpenWrt is a trademark of Software in the Public Interest, Inc.</em></sub>
</div>
