<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ruijie-hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/ruijie-hero-light.svg" />
  <img alt="Ruijie RG-MA3036 OpenWrt Dashboard" src="docs/assets/ruijie-hero-light.svg" width="100%" />
</picture>

<br />

[![Release](https://img.shields.io/github/v/release/mohikhwan/ruijie-rg-ma3036-dashboard?style=for-the-badge&color=0ea5e9&label=Release)](https://github.com/mohikhwan/ruijie-rg-ma3036-dashboard/releases/latest)
[![Hardware](https://img.shields.io/badge/Hardware-VeloCloud%20Edge%20510%20%7C%20OpenWrt%20x86%2FARM-00b894?style=for-the-badge)](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-24.10%20%2F%20SNAPSHOT%20%26%2015.05-4f46e5?style=for-the-badge)](https://openwrt.org/)
[![Stack](https://img.shields.io/badge/Stack-React%2019%20%2B%20Lua%20CGI-6366f1?style=for-the-badge)](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
[![Footprint](https://img.shields.io/badge/Overlay-~760%20KB-10b981?style=for-the-badge)](docs/decisions/ADR-003-multiwan-telemetry-and-nand-wear.md)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-f59e0b?style=for-the-badge)](https://www.conventionalcommits.org/)

<p align="center">
  <strong>Modern Crisp Light &amp; Dark Glass web dashboard for OpenWrt routers — tested on VeloCloud Edge 510-LTE (OpenWrt SNAPSHOT <code>x86/64</code>, port <code>80</code>) and backward-compatible with Ruijie RG-MA3036 (OpenWrt <code>15.05.1</code>, port <code>8088</code>).</strong><br />
  Runs natively on OpenWrt's <strong>Lua + <code>uhttpd</code> + <code>ubus</code></strong> stack — <strong>zero Node.js required on the router</strong> and <strong>zero steady-state flash writes</strong>.
</p>

<p align="center">
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-key-features">Key Features</a> •
  <a href="#%EF%B8%8F-architecture">Architecture</a> •
  <a href="#-installation">Installation</a> •
  <a href="#-architecture-decision-records-adrs">ADRs</a> •
  <a href="#-mini-server-telemetry-agent">Telemetry Agent</a>
</p>

</div>

---

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/desktop-overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/desktop-overview-light.png" />
    <img alt="Ruijie RG-MA3036 Dashboard Overview" src="docs/assets/desktop-overview-light.png" width="100%" />
  </picture>
  <sub><em>Adaptive preview — automatically switches between Light &amp; Dark Mode to match your GitHub theme.</em></sub>
</div>

---

## 📸 Screenshots

### Desktop — Light & Dark Mode

<table>
  <tr>
    <td align="center" width="50%">
      <strong>Overview — Crisp Light Glass</strong><br /><br />
      <img src="docs/assets/desktop-overview-light.png" alt="Desktop Overview Light Mode" width="100%" />
    </td>
    <td align="center" width="50%">
      <strong>Overview — Deep Slate Dark Mode</strong><br /><br />
      <img src="docs/assets/desktop-overview-dark.png" alt="Desktop Overview Dark Mode" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Network, ISP Health &amp; Client Uptime (Light)</strong><br /><br />
      <img src="docs/assets/desktop-network-light.png" alt="Desktop Network & Clients Light Mode" width="100%" />
    </td>
    <td align="center" width="50%">
      <strong>Network, ISP Health &amp; Client Uptime (Dark)</strong><br /><br />
      <img src="docs/assets/desktop-network-dark.png" alt="Desktop Network & Clients Dark Mode" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Mini Servers Fleet &amp; Live Gauges (Light)</strong><br /><br />
      <img src="docs/assets/desktop-servers-light.png" alt="Desktop Mini Servers Light Mode" width="100%" />
    </td>
    <td align="center" width="50%">
      <strong>IP Cameras (CCTV) &amp; RTSP Probe (Dark)</strong><br /><br />
      <img src="docs/assets/desktop-cameras-dark.png" alt="Desktop IP Cameras Dark Mode" width="100%" />
    </td>
  </tr>
</table>

### Mobile & PWA Experience

Install directly to your iOS or Android home screen as a fullscreen **Progressive Web App (PWA)** with safe-area support and sticky navigation.

<table>
  <tr>
    <td align="center" width="25%">
      <strong>Overview (Light)</strong><br /><br />
      <img src="docs/assets/mobile-overview-light.png" alt="Mobile Overview Light Mode" width="100%" />
    </td>
    <td align="center" width="25%">
      <strong>Overview (Dark)</strong><br /><br />
      <img src="docs/assets/mobile-overview-dark.png" alt="Mobile Overview Dark Mode" width="100%" />
    </td>
    <td align="center" width="25%">
      <strong>Network &amp; ISP (Light)</strong><br /><br />
      <img src="docs/assets/mobile-network-light.png" alt="Mobile Network & Clients Light Mode" width="100%" />
    </td>
    <td align="center" width="25%">
      <strong>IP Cameras (Dark)</strong><br /><br />
      <img src="docs/assets/mobile-cameras-dark.png" alt="Mobile IP Cameras Dark Mode" width="100%" />
    </td>
  </tr>
</table>

---

## ✨ Key Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>📡 Router Overview, LTE Modem &amp; Hardware Telemetry</h4>
      Dark-first frosted-glass UI with live Multi-WAN throughput sparklines, QManager-style <strong>LTE / 4G-5G ModemManager card</strong> (RSRP/RSRQ/SINR/RSSI RF tiles, SIM/carrier/ICCID/IMEI, 1-click Reconnect LTE), hardware thermal sensors (<code>hwmon</code> / <code>coretemp</code> / Wi-Fi), CPU &amp; process breakdown, memory monitor with 1-click <strong>Release RAM</strong>, Conntrack, and OverlayFS usage.
    </td>
    <td width="50%" valign="top">
      <h4>🔐 OpenWrt Session Authentication</h4>
      Protected login screen backed by OpenWrt system credentials (<code>root</code> LuCI or <code>admin</code> SSH via <code>nixio.crypt</code>), <code>HttpOnly</code> session cookies, brute-force rate limiting, and strict <code>401</code> API protection.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🌐 Multi-WAN (<code>mwan3</code>), ISP Health &amp; Router Speedtest</h4>
      Live Multi-WAN failover status across all uplinks (<code>GE1</code>/<code>GE2</code>/<code>Wi-Fi</code>/<code>LTE</code>) with policy share &amp; track-target health, multi-target ICMP probes, WAN event history, and on-demand router-side <strong>WAN Speedtest</strong> with gauge &amp; history.
    </td>
    <td width="50%" valign="top">
      <h4>📶 Clients, Static DHCP, MAC ACL &amp; Bandwidth Control</h4>
      Enriches DHCP/Wi-Fi clients with SSID, band, RSSI, link rate, and uptime — plus <strong>Static DHCP Leases</strong>, <strong>MAC Whitelist/Blacklist</strong>, custom device aliases/icons, and per-client <strong>bandwidth limiting &amp; block policies</strong> via native OpenWrt <code>nftables</code>/<code>tc</code>.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🖥️ Mini Servers Fleet Manager</h4>
      Monitor LAN Linux or secondary OpenWrt nodes via a zero-dependency telemetry agent (<code>armlogin-agent.py</code> / <code>.uc</code>) or ICMP ping, with guided setup, FLIP drag-and-drop reordering, LAN client picker, and Docker container counts.
    </td>
    <td width="50%" valign="top">
      <h4>📷 IP Cameras (CCTV) Monitor</h4>
      Dedicated IP Cameras view &amp; Overview strip featuring ICMP reachability, non-blocking TCP <strong>RTSP port probe (<code>:554</code>)</strong>, snapshot preview, copyable RTSP / <code>ffplay</code> commands, and custom drag-and-drop card ordering.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>🔔 Notifications Center, Templates &amp; Schedules</h4>
      Cron-driven monitor (<code>/usr/sbin/dashboard-alert-monitor</code>) with 17 customizable <strong>Telegram</strong>, <strong>ntfy</strong>, and <strong>Discord</strong> alert templates, live Notifications view, plus <strong>Scheduled Reboot</strong> and AP-safe <strong>Wi-Fi / LED Night Schedules</strong>.
    </td>
    <td width="50%" valign="top">
      <h4>⚡ UX, Search, Controls, OTA &amp; PWA</h4>
      Instant <code>Cmd/Ctrl + K</code> global search, 1-click JSON config backup/restore, confirmed <strong>Reconnect WAN/LTE</strong> &amp; <strong>Reboot Router</strong> controls, <strong>GitHub OTA updater</strong> (<code>wenasong/openwrt-dashboard</code>), pre-compressed <code>.gz</code> assets, and fullscreen <strong>PWA</strong> mobile install.
    </td>
  </tr>
</table>

---

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph Client["Desktop Browser / Mobile PWA"]
    UI["React 19 + Tailwind v4 SPA<br/>Light & Dark Glass UI"]
  end

  subgraph Router["Ruijie RG-MA3036 (IPQ5018 · OpenWrt 15.05.1)"]
    UHTTPD["uhttpd (:8088)<br/>Serves /www/dashboard (.gz)"]
    API["Lua CGI Backend<br/>/www/cgi-bin/dashboard-api"]
    CRON["24/7 Cron Monitor (*/5 min)<br/>/usr/sbin/dashboard-alert-monitor"]
    SYS["OpenWrt ubus · /proc · /sys/thermal<br/>/etc/.laninfos.json · /etc/dashboard/*.json"]
  end

  subgraph LAN["Local Network & Webhooks"]
    SRV["Mini Servers<br/>Telemetry Agent (:9109)"]
    CAM["IP Cameras<br/>ICMP + RTSP TCP (:554)"]
    ISP["ISP Targets<br/>1.1.1.1 · 8.8.8.8 · WAN GW"]
    HOOK["Telegram / ntfy / Discord<br/>Trigger & Recovery Alerts"]
  end

  UI <-->|HTTPS/HTTP + Session Cookie| UHTTPD
  UHTTPD --> API
  API <--> SYS
  API --> SRV
  API --> CAM
  API --> ISP
  CRON <--> SYS
  CRON --> ISP
  CRON --> SRV
  CRON --> CAM
  CRON -->|Webhook POST| HOOK
```

### Target Hardware & Footprint

| Spec | Modern OpenWrt (Tested) | Legacy Ruijie RG-MA3036 |
| :--- | :--- | :--- |
| **Target Router** | VeloCloud Edge 510-LTE (`Intel Atom C2358`, 4 GB RAM, MT7925E Wi-Fi 7, EM7430 LTE) | Ruijie RG-MA3036 (`Qualcomm IPQ5018`, 185 MB RAM) |
| **Firmware** | OpenWrt `24.10` / `SNAPSHOT` (`x86/64`, Linux `6.18.68`, `apk`) | OpenWrt Chaos Calmer `15.05.1` (`ipq/ipq50xx`, Kernel `4.4.60`) |
| **Router Runtime** | `/usr/bin/lua`, `lua-cjson`, `libubus-lua`, `luci-lib-nixio`, `uhttpd` | Stock `/usr/bin/lua`, `cjson`, `ubus`, `nixio`, `uhttpd` |
| **LuCI Integration** | Modern JS LuCI (`menu.d` + `view/status/dashboard.js`) | Legacy Lua LuCI (`controller/admin/dashboard.lua`) |
| **Storage / NAND** | `~760 KB` on `/overlay`; all polling caches in `/tmp` (`tmpfs`) | `~760 KB` on `/overlay` |
| **Ports** | `:80` / `:443` (standard OpenWrt `uhttpd`) | `:8088` (LAN-only via `rg_firewall`) |

## 📐 Architecture Decision Records (ADRs)

Key design trade-offs and constraints are recorded under `docs/decisions/` (see also [CHANGELOG.md](CHANGELOG.md)):

- [ADR-001: Extend Lua CGI Backend for OpenWrt SNAPSHOT and x86 Hardware Portability](docs/decisions/ADR-001-openwrt-snapshot-backend-portability.md)
- [ADR-002: Serve on Standard Port 80 and Add Modern JS LuCI Integration](docs/decisions/ADR-002-modern-luci-integration-and-port80.md)
- [ADR-003: Multi-WAN Active Uplink Resolution and Flash-Friendly Caching](docs/decisions/ADR-003-multiwan-telemetry-and-nand-wear.md)

---

## 🛠️ Preparation on Ruijie RG-MA3036

By default, Ruijie RG-MA3036 disables SSH and blocks LuCI port `8088` via `/etc/init.d/dev_port_config.sh` and `/etc/config/rg_firewall`. Perform these steps once to enable LuCI and permanently open port `8088` **on LAN only**.

> [!NOTE]
> Replace `<ROUTER_IP>` below with your router's LAN IP address (for example `192.168.1.1` or `192.168.110.1`).

<details open>
<summary><strong>Step-by-step Router Preparation (Click to expand/collapse)</strong></summary>

### 1. Enable Temporary SSH Access
Open this URL in your browser (or via `curl`):
```text
http://<ROUTER_IP>/__factory_verify_mode__
```

### 2. Connect to the Router via SSH
Because Chaos Calmer Dropbear uses legacy RSA host keys, pass `HostKeyAlgorithms=+ssh-rsa`:
```bash
ssh admin@<ROUTER_IP> -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa
```
Default SSH password: `wifi@cmcc`

### 3. Open Port `8088` Permanently on LAN (Keep WAN Blocked)

> [!IMPORTANT]
> On Ruijie RG-MA3036, `/etc/config/firewall` sets `wan` input to `ACCEPT` and relies on `rg_firewall` (`dev_no_8088`) to block port `8088`. **Do not delete `dev_no_8088` completely** — restrict it with `! -i br-lan` so LAN can always access port `8088` while WAN remains blocked.

Run these commands inside the router SSH session:
```sh
# 1. Backup original script
cp /etc/init.d/dev_port_config.sh /root/dev_port_config.sh.bak

# 2. Restrict port 8088 REJECT rule to non-LAN interfaces (! -i br-lan)
sed -i 's|iptables -w -I INPUT -p tcp --dport 8088 -j REJECT --reject-with tcp-reset|iptables -w -I INPUT ! -i br-lan -p tcp --dport 8088 -j REJECT --reject-with tcp-reset|g' /etc/init.d/dev_port_config.sh
sed -i 's|ip6tables -w -I INPUT -p tcp --dport 8088 -j REJECT --reject-with tcp-reset|ip6tables -w -I INPUT ! -i br-lan -p tcp --dport 8088 -j REJECT --reject-with tcp-reset|g' /etc/init.d/dev_port_config.sh

# 3. Apply immediately to rg_firewall config & live iptables
sh /sbin/rg_firewall del dev_no_8088
sh /sbin/rg_firewall del dev_no_8088_ipv6
sh /sbin/rg_firewall add dev_no_8088 "iptables -w -I INPUT ! -i br-lan -p tcp --dport 8088 -j REJECT --reject-with tcp-reset"
sh /sbin/rg_firewall add dev_no_8088_ipv6 "ip6tables -w -I INPUT ! -i br-lan -p tcp --dport 8088 -j REJECT --reject-with tcp-reset"

# 4. Persist to flash overlay & verify
sync
/etc/init.d/firewall restart
iptables -L INPUT -n -v --line-numbers
```
Verify that line 1 shows `!br-lan` for `REJECT tcp dpt:8088`.

### 4. Verify LuCI Access & Set OpenWrt Password
Open `http://<ROUTER_IP>:8088/cgi-bin/luci` and sign in (or set your `root` password under **System → Administration**). This same account (`root` or `admin`) is used to sign in to the dashboard.

</details>

---

## 🚀 Installation

### Quick Start — Modern OpenWrt 24.10 / SNAPSHOT (Port `80`)

Prerequisites: **Node.js 18+**, `npm`, and OpenSSH (`ssh` / `scp`). Both deploy scripts automatically install `lua`, `lua-cjson`, `libubus-lua`, and `luci-lib-nixio` via `apk` (or `opkg`) if missing, register installed files in `/etc/sysupgrade.conf`, and reload `rpcd` + `uhttpd`.

**Windows PowerShell:**
```powershell
git clone https://github.com/wenasong/openwrt-dashboard.git
cd openwrt-dashboard
npm.cmd install
powershell -ExecutionPolicy Bypass -File .\deploy\install-openwrt.ps1 -Target "root@<ROUTER_IP>"
```

**Linux / macOS / WSL:**
```bash
git clone https://github.com/wenasong/openwrt-dashboard.git
cd openwrt-dashboard
npm install
chmod +x deploy/install-openwrt.sh
./deploy/install-openwrt.sh root@<ROUTER_IP>
```

### Commands

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start Vite dev server proxying `/cgi-bin/dashboard-api` to `VITE_OPENWRT_URL` (default `http://192.168.1.1`) |
| `npm run build` | Type-check (`tsc -b`) and build production bundle to `dist/` |
| `npm run preview` | Preview built `dist/` locally |
| `.\deploy\install-openwrt.ps1 -Target root@<IP>` | Build, gzip assets, and deploy to modern OpenWrt (Windows) |
| `./deploy/install-openwrt.sh root@<IP>` | Build, gzip assets, and deploy to modern OpenWrt (Linux/macOS/WSL) |

<details>
<summary><strong>Legacy Ruijie RG-MA3036 (OpenWrt 15.05.1 on Port 8088) Install Options</strong></summary>

### Option 1: Quick Install from Pre-built Release (No Node.js Required)

Download `ruijie-rg-ma3036-dashboard-v0.1.0-openwrt.tar.gz` from the [**Latest GitHub Release**](https://github.com/mohikhwan/ruijie-rg-ma3036-dashboard/releases/latest), then upload and extract it directly onto the router:

```bash
# 1. Upload pre-built bundle to router
scp -O -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa \
  ruijie-rg-ma3036-dashboard-v0.1.0-openwrt.tar.gz admin@<ROUTER_IP>:/tmp/

# 2. Extract and reload uhttpd
ssh -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa admin@<ROUTER_IP> '
  rm -rf /www/dashboard/assets /www/dashboard/index.html &&
  tar -xzf /tmp/ruijie-rg-ma3036-dashboard-v0.1.0-openwrt.tar.gz -C / &&
  rm -f /tmp/ruijie-rg-ma3036-dashboard-v0.1.0-openwrt.tar.gz &&
  [ -f /etc/dashboard/servers.json ] || cp /etc/dashboard/servers.json.example /etc/dashboard/servers.json &&
  chown -R root:root /www/dashboard /www/favicon.ico /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /etc/dashboard /usr/lib/lua/luci/controller/admin/dashboard.lua /usr/lib/lua/luci/view/dashboard &&
  rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/ &&
  /etc/init.d/uhttpd restart &&
  sync
'
```

### Option 2: Build & Deploy from Source (macOS / Linux)

Prerequisites: **Node.js 18+ (LTS)**, `npm`, and **OpenSSH Client** (`ssh` & `scp`).

```bash
git clone https://github.com/mohikhwan/ruijie-rg-ma3036-dashboard.git
cd ruijie-rg-ma3036-dashboard
npm install
chmod +x deploy/install-ruijie.sh
./deploy/install-ruijie.sh admin@<ROUTER_IP>
```

### Option 3: Build & Deploy from Source (Windows PowerShell)

Windows 10/11 includes OpenSSH by default. If `ssh` is unavailable, enable it via **Settings → Apps → Optional features → OpenSSH Client**.

```powershell
git clone https://github.com/mohikhwan/ruijie-rg-ma3036-dashboard.git
cd ruijie-rg-ma3036-dashboard
npm install
powershell -ExecutionPolicy Bypass -File .\deploy\install-ruijie.ps1 -Target "admin@<ROUTER_IP>"
```

> [!TIP]
> You can also run `./deploy/install-ruijie.sh admin@<ROUTER_IP>` directly inside **Git Bash** or **WSL**. Both scripts already pass `-O` (legacy SCP) and `+ssh-rsa` for Chaos Calmer Dropbear compatibility.

</details>

---

## 🔗 Accessing the Dashboard

| Endpoint | Modern OpenWrt (Port `80`) | Legacy Ruijie (Port `8088`) |
| :--- | :--- | :--- |
| **Standalone Dashboard (PWA)** | `http://<ROUTER_IP>/dashboard/` | `http://<ROUTER_IP>:8088/dashboard/` |
| **OpenWrt LuCI (`Status → Dashboard`)** | `http://<ROUTER_IP>/cgi-bin/luci/admin/status/dashboard` | `http://<ROUTER_IP>:8088/cgi-bin/luci/admin/status/dashboard` |
| **Live JSON API (Auth Required)** | `http://<ROUTER_IP>/cgi-bin/dashboard-api?action=overview` | `http://<ROUTER_IP>:8088/cgi-bin/dashboard-api?action=overview` |

Sign in using your OpenWrt **`root`** credentials (or `admin` on Ruijie).

---

## 🤖 Mini Server Telemetry Agent

Stream real-time CPU, RAM, SoC Temperature, Disk, Uptime, and Docker container counts from your LAN mini servers (Armbian, Debian, Ubuntu, or secondary OpenWrt STBs) on port `9109`:

- **Armbian / Debian / Ubuntu (`systemd` + `python3`):**
  ```bash
  curl -fsSL http://<ROUTER_IP>:8088/dashboard/agent/install-agent.sh | sudo sh -s -- <ROUTER_IP>:8088
  ```
- **OpenWrt STB (`procd` + `python3` or native `ucode` + `uhttpd`):**
  ```sh
  curl -fsSL http://<ROUTER_IP>:8088/dashboard/agent/install-agent.sh | sh -s -- <ROUTER_IP>:8088
  ```

Verify locally on the node: `curl http://127.0.0.1:9109/metrics`

---

## 💻 Local Development & Contributing

<details>
<summary><strong>Local Vite Dev Server &amp; Conventional Commits Setup</strong></summary>

### Local Development
Point the Vite dev proxy to your router:
```bash
VITE_OPENWRT_URL=http://<ROUTER_IP>:8088 npm run dev
```

### Commit Message Convention
This repository enforces **[Conventional Commits v1.0.0](https://www.conventionalcommits.org/)** via `.githooks/commit-msg` and `.gitmessage`. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and local hook setup.

</details>

---

<div align="center">
  <sub>Built for homelab &amp; OpenWrt enthusiasts running <strong>Ruijie RG-MA3036</strong>.<br />
  <em>Ruijie is a registered trademark of Ruijie Networks Co., Ltd. OpenWrt is a trademark of Software in the Public Interest, Inc. This project is an independent community dashboard.</em></sub>
</div>
