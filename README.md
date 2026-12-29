<div align="center">

# OpenWrt Dashboard

[![Release](https://img.shields.io/github/v/release/wenasong/openwrt-dashboard?style=for-the-badge&color=0ea5e9&label=Release)](https://github.com/wenasong/openwrt-dashboard/releases/latest)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%20%7C%2024.10%20%7C%20SNAPSHOT-4f46e5?style=for-the-badge)](https://openwrt.org/)
[![Architectures](https://img.shields.io/badge/Arch-x86__64%20%7C%20ARM64%20%7C%20ARM%20%7C%20MIPS%20%7C%20RISC--V-00b894?style=for-the-badge)](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
[![Stack](https://img.shields.io/badge/Stack-React%2019%20%2B%20Lua%20%2F%20ubus-6366f1?style=for-the-badge)](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
[![Flash Wear](https://img.shields.io/badge/Flash%20Writes-Zero%20Steady--State-10b981?style=for-the-badge)](docs/decisions/ADR-003-multiwan-telemetry-and-nand-wear.md)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-f59e0b?style=for-the-badge)](https://www.conventionalcommits.org/)

<p align="center">
  <strong>A modern, zero-flash dark-first telemetry &amp; management dashboard for any OpenWrt router or x86/ARM network appliance.</strong><br />
  Built with <strong>React 19 + Tailwind CSS v4</strong> and a native <strong>Lua + <code>uhttpd</code> + <code>ubus</code></strong> CGI backend — <strong>zero Node.js on the router</strong>, standard port <code>80</code>/<code>443</code>, and <strong>zero steady-state flash writes</strong>.
</p>

<p align="center">
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-automatic-hardware--capability-discovery">Auto-Discovery</a> •
  <a href="#-key-features">Features</a> •
  <a href="#%EF%B8%8F-architecture">Architecture</a> •
  <a href="#-quick-install">Quick Install</a> •
  <a href="#-reference-tested-hardware">Reference Hardware</a> •
  <a href="#-mini-server-telemetry-agent">Mini Server Agent</a>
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
- **Physical Ethernet Port Detection** — Supports `swconfig`, DSA switch ports, and direct PCIe NICs (`/sys/class/net/eth0`–`eth7`) with live link speed, duplex, and uniform state-driven indicators (blue when connected, muted grey when disconnected).
- **Multi-WAN (`mwan3`) Failover Panel** — Automatically appears on **Overview** and **Network** whenever `mwan3` is registered on `ubus`, showing tier/metric-sorted uplinks, active routing policy share, live RX/TX throughput, uptime/downtime, score/lost counts, and reachability probe targets.
- **4G / 5G Cellular (`ModemManager`) Card** — Automatically renders a QManager-inspired cellular card whenever a ModemManager modem is detected, featuring a 5-bar signal strength meter, segmented **RSRP / RSRQ / SINR / RSSI** RF quality tiles, carrier/PLMN & SIM status, masked/toggleable ICCID & IMEI, APN/IPv4/traffic counters, and 1-click **Reconnect LTE**.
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
      <h4>🌐 Multi-WAN, Cellular, ISP Health &amp; Speedtest</h4>
      Live <code>mwan3</code> failover card, QManager-style <code>ModemManager</code> 4G/5G RF card, 24/7 multi-target ICMP latency/jitter/loss monitoring, WAN event log, and on-demand router-side <strong>WAN Speedtest</strong> with animated gauge &amp; history.
    </td>
    <td width="50%" valign="top">
      <h4>🛡️ Static DHCP, MAC ACL &amp; Bandwidth Control</h4>
      Enriches LAN/Wi-Fi clients with SSID, band, RSSI, link rate, and uptime — plus <strong>Static DHCP Leases</strong>, <strong>MAC Whitelist / Blacklist</strong>, device aliases &amp; icons, and per-client <strong>bandwidth limiting &amp; block policies</strong> via native OpenWrt <code>nftables</code> (<code>firewall4</code>) and <code>tc</code>.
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
    UHTTPD["uhttpd (:80 / :443)<br/>Serves /www/dashboard (.gz)"]
    API["Lua CGI Backend<br/>/www/cgi-bin/dashboard-api"]
    HELPERS["Helper Daemons &amp; Cron<br/>alert-monitor · client-control<br/>schedule-runner · speedtest · updater"]
    SYS["OpenWrt ubus · /proc · /sys/class/hwmon<br/>mwan3 · mmcli · nftables · /etc/dashboard/*.json"]
  end

  subgraph Network["LAN Fleet &amp; External Probes"]
    SRV["Linux / OpenWrt Mini Servers<br/>Telemetry Agent (:9109)"]
    CAM["IP Cameras (CCTV)<br/>ICMP + RTSP TCP (:554)"]
    ISP["ISP Targets &amp; Speedtest<br/>1.1.1.1 · 8.8.8.8 · WAN GW"]
    HOOK["Telegram / ntfy / Discord<br/>Alert &amp; Recovery Webhooks"]
  end

  UI <-->|HTTP/HTTPS + HttpOnly Cookie| UHTTPD
  UHTTPD --> API
  API <--> SYS
  API --> HELPERS
  API --> SRV
  API --> CAM
  API --> ISP
  HELPERS <--> SYS
  HELPERS -->|Webhook POST| HOOK
```

### Design & Security Highlights
- **Zero Steady-State Flash Wear** — All polling caches (`cellular`, `isp`, `speedtest`, `sessions`, `rates`) live in `/tmp` (`tmpfs`), preserving eMMC/NAND/flash longevity.
- **Canonical Origin Links** — `src/services/routerLinks.ts` rebases all LuCI and Quick Services links to the active browser origin (LAN, WAN, or VPN) so switching subnets never breaks navigation or Reset Defaults.
- **Safe Mutating Controls** — Critical actions (`Reconnect WAN`, `Reconnect LTE`, `Reboot Router`, port/interface power toggles, OTA upgrade) require authentication and UI confirmation, with admin self-lockout protection on DHCP ACL & client blocking.

---

## ⚡ Optional FTLC Native Acceleration (`x86_64`)

The dashboard runs 100% out-of-the-box in pure Lua on **every** OpenWrt architecture (`x86_64`, `ARM64`, `ARM`, `MIPS`, `RISC-V`). On `x86_64` routers, you can optionally compile three zero-dependency C23 accelerators under [`openwrt/native/`](openwrt/native/) with **[FTLC](https://rysana.com/ftlc)** (`-O3 -march=x86-64 -mno-fma -mno-avx`, strictly verified for **0** AVX/AVX2/FMA/BMI2 opcodes so even Atom/Silvermont CPUs run cleanly):

- **`dashboard-telemetry`** — Single zero-fork syscall collector replacing shell forks for CPU/ISA, thermals, memory, storage (`statvfs`), net rates, switch ports, conntrack, and top processes (`system.telemetryEngine = "ftlc-c23"`).
- **`dashboard-probe`** — Non-blocking `poll()` parallel ICMP/TCP/HTTP prober replacing subshell `ping`/`nc`/`curl` loops for ISP health, mini servers, and RTSP cameras.
- **`node-agent`** — Standalone `160 kB` RSS telemetry daemon for `x86_64` Linux mini servers (auto-selected by `install-agent.sh` with automatic Python/`ucode` fallback on ARM64/ARM).

Build & ISA-audit all three binaries before running `deploy/install-openwrt.{ps1,sh}` (deploy scripts automatically upload them only when present and the router is `x86_64`, preserving automatic pure-Lua fallback everywhere else):
```bash
./openwrt/native/build-ftlc.sh
```

### Live 3-Way Benchmark (Intel Atom C2358 @ 1.74 GHz, OpenWrt SNAPSHOT `6.18.68`)

| Benchmark Metric | Pure Lua Baseline | Old FTLC `0.4.26` | Updated FTLC `0.5.4` | Gain vs. Baseline / Old |
| :--- | :---: | :---: | :---: | :---: |
| **`overview&force=1`** (3× full refresh, avg / min) | `1,667.9 ms` / `1,560.7 ms` | — | **`805.7 ms` / `560.1 ms`** | **2.07× faster** (`2.79×` min) |
| **`overview`** (10× warm cached, median / min) | `364.7 ms` / `359.5 ms` | — | **`342.6 ms` / `340.2 ms`** | `-6.0%` median (`10.8 ms` native collector) |
| **3-binary C23 compile** (`ftlc -O3`, avg / min) | N/A | `1,175.8 ms` / `938.9 ms` | **`582.6 ms` / `523.9 ms`** | **2.02× faster** compile |
| **`dashboard-telemetry`** standalone (10× avg / min) | N/A | `10.82 ms` / `10.73 ms` | **`10.75 ms` / `9.34 ms`** | `-13%` min (`133 KB` ELF) |
| **`dashboard-probe isp`** (3 targets × 2 ICMP, avg) | ~`1,100 ms` (3× `ping`) | `46.34 ms` | **`45.92 ms`** | **~24× faster** (`74 KB` ELF) |
| **`dashboard-probe ping`** (`1.1.1.1`, 5× avg) | ~`40 ms` (fork `ping`) | `8.44 ms` | **`7.96 ms`** | **~5× faster** (`-5.7%` vs `0.4.26`) |
| **`node-agent`** memory (`VmRSS`, live `/metrics`) | ~`14 MB` (`python3`) | `168 kB` | **`160 kB`** | **~85× less RAM** (`104 KB` ELF) |
| **Atom C2358 ISA safety** (`PT_LOAD R E` audit) | N/A | `0` AVX/FMA/BMI2 | **`0` AVX/FMA/BMI2** | `78,080` insns verified |

---

## 🚀 Quick Install

### Prerequisites
- **Router**: OpenWrt `23.05`, `24.10`, or `SNAPSHOT` with SSH access (`root`) and `uhttpd`.
- **Build Machine**: Node.js `18+`, `npm`, and OpenSSH (`ssh` / `scp`).
- **Router Packages**: Both deploy scripts automatically install missing Lua runtime packages (`lua`, `lua-cjson`, `libubus-lua`, `luci-lib-nixio`) via `apk` or `opkg`, register all installed files in `/etc/sysupgrade.conf` to survive `sysupgrade`, and restart `rpcd` + `uhttpd`.

### Deploy from Windows PowerShell
```powershell
git clone https://github.com/wenasong/openwrt-dashboard.git
cd openwrt-dashboard
npm.cmd install
powershell -ExecutionPolicy Bypass -File .\deploy\install-openwrt.ps1 -Target "root@<ROUTER_IP>"
```

### Deploy from Linux / macOS / WSL
```bash
git clone https://github.com/wenasong/openwrt-dashboard.git
cd openwrt-dashboard
npm install
chmod +x deploy/install-openwrt.sh
./deploy/install-openwrt.sh root@<ROUTER_IP>
```

### Accessing the Dashboard

| Endpoint | URL (Standard Port `80`) |
| :--- | :--- |
| **Standalone Dashboard (PWA)** | `http://<ROUTER_IP>/dashboard/` |
| **Inside OpenWrt LuCI (`Status → Dashboard`)** | `http://<ROUTER_IP>/cgi-bin/luci/admin/status/dashboard` |
| **Native LuCI Overview (Unchanged)** | `http://<ROUTER_IP>/cgi-bin/luci/` |
| **Live JSON API (Auth Required)** | `http://<ROUTER_IP>/cgi-bin/dashboard-api?action=overview` |

Sign in using your OpenWrt **`root`** credentials (empty password is supported on fresh OpenWrt installs before `passwd` is configured).

---

## 🧪 Reference Tested Hardware

The dashboard runs on **any** supported OpenWrt device with no hardware-specific code edits. Below is an example reference configuration used during continuous end-to-end validation (shown in the screenshots above):

| Component | Reference Example Configuration |
| :--- | :--- |
| **Appliance** | VeloCloud Edge 510-LTE (`x86/64` network appliance) |
| **CPU** | Intel Atom C2358 @ 1.74 GHz (`2C/2T`, `x86-64`, `AES-NI`, `SSE4.2`, `PCLMUL`, `POPCNT`, `RDRAND`, `VT-x`) |
| **Firmware** | OpenWrt `SNAPSHOT` (Kernel `6.18.68`, `apk`, `firewall4` / `nftables`) |
| **Wired Ports** | 4× Intel I354 Gigabit Ethernet (`igb`, `eth0`–`eth3` mapped to `GE1`–`GE4`) |
| **Wireless** | MediaTek MT7925 Wi-Fi 7 (`mt7925e`, concurrent AP + STA uplink) |
| **Cellular** | Sierra Wireless EM7430 LTE (`ModemManager` / `mmcli` on `wan4`) |
| **Multi-WAN** | `mwan3` failover across `wan` (`GE1`), `wanb` (`GE2`), `wan3` (`Wi-Fi`), and `wan4` (`LTE`) |

---

## 🤖 Mini Server Telemetry Agent

Monitor any LAN Linux mini server, x86 NUC, ARM64 SBC (Raspberry Pi, Orange Pi, etc.), or secondary OpenWrt node alongside your router. The lightweight agent exposes CPU, RAM, temperature, disk, uptime, and Docker container counts on port `9109`:

- **Linux Host / SBC (Debian / Ubuntu — `systemd` + `python3`):**
  ```bash
  curl -fsSL http://<ROUTER_IP>/dashboard/agent/install-agent.sh | sudo sh -s -- <ROUTER_IP>
  ```
- **Secondary OpenWrt Node (`procd` + `python3` or native `ucode`):**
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

### npm Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start Vite dev server proxying `/cgi-bin/dashboard-api` to `VITE_OPENWRT_URL` (default `http://192.168.1.1`) |
| `npm run build` | Type-check (`tsc -b`), emit `dist/version.json`, and build production assets to `dist/` |
| `npm run preview` | Preview built `dist/` locally |

Point the local dev proxy to any router on your LAN:
```bash
VITE_OPENWRT_URL=http://<ROUTER_IP> npm run dev
```

### Architecture Decision Records & Changelog
- [CHANGELOG.md](CHANGELOG.md) — Release notes and feature history.
- [ADR-001: OpenWrt SNAPSHOT & Multi-Architecture Backend Portability](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
- [ADR-002: Standard Port 80 & Modern JS LuCI Integration](docs/decisions/ADR-002-modern-luci-integration-and-port80.md)
- [ADR-003: Multi-WAN Active Uplink Resolution & Flash-Friendly Caching](docs/decisions/ADR-003-multiwan-telemetry-and-nand-wear.md)

### Contributing
This repository uses **[Conventional Commits v1.0.0](https://www.conventionalcommits.org/)**. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and local hook setup.

---

<div align="center">
  <sub>An independent community web dashboard for <strong>OpenWrt</strong>.<br />
  <em>OpenWrt is a trademark of Software in the Public Interest, Inc.</em></sub>
</div>
