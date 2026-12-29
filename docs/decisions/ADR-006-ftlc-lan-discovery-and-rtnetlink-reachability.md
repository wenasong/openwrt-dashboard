# ADR-006: FTLC C23 Multi-Protocol LAN Discovery (`dashboard-discover`) & RTNETLINK Client Reachability

## Status
Accepted

## Date
2026-12-30

## Context
Two accuracy problems surfaced when mapping real LAN hosts onto the Interactive Physical Network Topology and Connected Clients table:
1. **Unnamed static-IP hosts & generic L2 switches:** Reading only `/tmp/dhcp.leases` missed static-IP hosts completely and left non-DHCP devices (workstations, control portals, and managed L2 switches) with blank names or generic labels like `L2 Switch (GE3)` and `Static Host`. Installing separate OpenWrt packages (`lldpd`, `avahi-daemon`, `nmap`, `arp-scan`) to cover L2 and LAN discovery would add megabytes of flash footprint, multiple daemons, and slow shell forks on low-power routers.
2. **Ghost `br-lan` topology nodes for unplugged or idle leases:** Treating every `/tmp/dhcp.leases` entry and `/proc/net/arp` line as `active: true` caused recently unplugged devices (e.g., on a `Down` port like `GE4`) or quiet hosts whose 300-second Linux `brforward` FDB entry had aged out to appear as glowing green floating `br-lan` nodes detached from any physical port. Furthermore, `/proc/net/arp` only exposes a binary `0x2` completed flag without distinguishing kernel neighbor reachability states (`REACHABLE`/`DELAY`/`PROBE`/`PERMANENT` vs `STALE`/`FAILED`/`INCOMPLETE`), and a router's own local Wi-Fi STA/AP MAC could leak into `clients[]`.

## Decision
1. **Zero-Fork FTLC C23 Discovery Daemon (`openwrt/native/dashboard-discover.c` + `openwrt/etc/init.d/dashboard-discover`):**
   - Build a single `102,208 B` static ELF (`~284 kB` `VmRSS`, `1` thread, `0` AVX/FMA/BMI2 opcodes, `procd` `START=94` with `--once` and continuous `poll()` daemon modes) that discovers LAN devices without external packages:
     - **Passive L2 listeners (`AF_PACKET` on `br-lan` bridge slaves):** **LLDP** (EtherType `0x88cc`, TLVs 1/2/4/5/6/8 + `PACKET_MR_MULTICAST`) and **CDP** (`ETH_P_802_2`, `01:00:0c:cc:cc:cc`, SNAP `0x2000`, TLVs `0x0001`–`0x0006`).
     - **Passive + active UDP listeners:** **MNDP** (UDP `:5678` + broadcast probe), **mDNS** (UDP `224.0.0.251:5353` + periodic reverse PTR queries for active LAN IPs), and **NetBIOS NBSTAT** (UDP `:137` workstation `<00>`/`<20>` names).
     - **Lightweight HTTP `<title>` probe:** Non-blocking parallel TCP sweep (`600 ms` budget, `16 KiB` read buffer to clear large CSP and inline importmap headers) on `:80` and `:18789` **only** for unnamed LAN hosts.
     - **Built-in compact IEEE OUI vendor table:** Resolves common hardware vendor names (`Dell`, `Lenovo`, `Intel`, `Apple`, `Xiaomi`, `HP`, `ASUS`, `MikroTik`, `Ubiquiti`, `Cisco`, `TP-Link`, `Synology`, `Raspberry Pi`, `Espressif`, etc.) when no higher-priority protocol responds.
   - Atomically write `/tmp/dashboard-neighbors.json`. Merge in `dashboard-telemetry.c`, `dashboard-cgi.c`, and `dashboard-api` to enrich `clients[]` (`discoveryProto`, `deviceModel`, `vendor`, `remotePort`) using strict hostname priority (`LLDP/CDP/MNDP` -> `/etc/config/dhcp` or `/etc/hosts` -> DHCP lease -> `mDNS` -> `NBNS` -> `HTTP <title>` -> `OUI vendor`) and expose top-level `overview.neighbors[]` so `topologyLayout.ts` names L2 switches from real L2 neighbor / switch-class host metadata.
2. **Zero-Fork RTNETLINK `RTM_GETNEIGH` Reachability, UP-Port FDB Guard & 15-Min Port Cache:**
   - Replace `/proc/net/arp` as the primary neighbor source in `openwrt/native/dashboard-telemetry.c` with zero-fork **RTNETLINK `RTM_GETNEIGH`** (`AF_NETLINK` `NETLINK_ROUTE`, keeping `/proc/net/arp` fallback), emitting exact kernel NUD `state` and `reachable: true|false` (`REACHABLE | DELAY | PROBE | PERMANENT` vs `STALE`, skipping `FAILED`/`INCOMPLETE`/`NOARP`).
   - Gate `bridgeFdb` emission in `dashboard-telemetry.c` by `/sys/class/net/<dev>/carrier` so FDB entries on a `Down` physical port are never emitted.
   - Filter router local interface MACs (`/sys/class/net/*/address` -> `localMacs`) out of `overview.clients[]`.
   - Include active Static IP LAN hosts across `br-lan` and VLAN subinterfaces (`br-lan.*`) tagged `isStatic: true, leaseType: "static", leaseExpires: "Static"`, **only** when present in UP-port `bridgeFdb` or `reachable == true`.
   - Mark DHCP leases `online: true, active: true` **only** when present in live UP-port `bridgeFdb`, `reachable == true`, or local Wi-Fi AP stations; keep dead/unplugged DHCP leases in `clients[]` with `online: false, active: false` so Network & Clients displays them as `Idle` while `topologyLayout.ts` omits offline unmapped leases.
   - Persist a short 15-minute `/tmp/dashboard-fdb-history.json` (`mac -> { port, portLabel, device, seenAt }`) in `dashboard-api` to preserve port mapping for genuinely `online` (`REACHABLE`) quiet hosts whose 300s kernel FDB entry momentarily aged out — applied **only** if that physical port is currently `UP`. In `topologyLayout.ts`, apply a single-active-LAN-port fallback for live unmapped wired clients when exactly one physical LAN port is `UP`, reserving `br-lan` fallback strictly for ambiguous multi-UP-port cases.

## Alternatives Considered

### Installing `lldpd` + `avahi-daemon` + `nmap` / `arp-scan`
- **Pros:** Full RFC implementations maintained upstream.
- **Cons:** Adds multiple background services, `5–15 MB` of flash/RAM overhead, extra `apk`/`opkg` dependencies across OpenWrt releases, and shell-out parsing overhead in CGI requests.
- **Rejected:** A single `102 KB` / `284 kB` RSS C23 daemon reading/writing `/tmp/dashboard-neighbors.json` covers all 7 discovery methods with zero external packages and zero steady-state flash writes.

### Relying on `/proc/net/arp` + `/tmp/dhcp.leases` Alone
- **Pros:** Zero netlink code; works on very old kernels.
- **Cons:** `/proc/net/arp` treats `STALE` and `REACHABLE` entries identically (`flags=0x2`), cannot drop unplugged hosts until ARP GC expires, and misses L2 switch identities and static-host service titles.
- **Rejected as primary path:** Retained strictly as a fallback when RTNETLINK or native binaries are unavailable on non-`x86_64` boards.

### Active ICMP Ping Sweeping Every LAN Subnet
- **Pros:** Directly tests host liveness even for silent hosts.
- **Cons:** Generates continuous broadcast/ICMP chatter across the LAN every few seconds and triggers IDS/firewall alerts on managed endpoints.
- **Rejected:** Passive kernel RTNETLINK NUD states + UP-port `brforward` FDB + 60-second lightweight discovery sweeps avoid noisy subnet ping storms.

## Guardrails & Verification
- **ISA & Memory Gate:** `dashboard-discover` (`102,208 B`) and `dashboard-telemetry` (`160,768 B`) compiled on FTLC `0.5.4` (`-O3 -march=x86-64 -mno-fma -mno-avx -Wall`) with **0** AVX/AVX2/AVX-512/FMA/BMI1/BMI2 instructions (`40,558` insns audited on `dashboard-telemetry`) and **`284 kB` VmRSS** resident footprint for `dashboard-discover`.
- **Live Edge 510 Validation:** Verified `0` ghost `br-lan` nodes, `0` local router MAC leaks, unplugged/dead leases rendered as `Idle` in Network & Clients and excluded from Topology (`15 Online / 1 Idle`), live HTTP `<title>` discovery (`16 KiB` buffer), OUI vendor badges without duplicate `"Device"` suffixes, and `0` `logread` errors.

## Consequences
- **Positive:** Both DHCP and Static IP LAN hosts appear with accurate physical RJ45 port bindings (`GE3`/`GE4`), real discovered names, vendor/protocol badges, and clean `Online` vs `Idle` status — with zero ghost `br-lan` branches on Topology.
- **Positive:** Entire multi-protocol discovery stack runs in `~284 kB` RAM in `/tmp` with zero flash wear and degrades gracefully to pure Lua (`ip -4 neigh` + `/tmp/dhcp.leases`) on non-`x86_64` routers.
- **Trade-off:** Hosts that block NBNS/mDNS/HTTP and do not speak LLDP/CDP/MNDP fall back to IEEE OUI vendor lookup (e.g., `Dell Device`, `Lenovo Device`) or `Static Host` until given a custom alias in the dashboard.
- **Trade-off:** A silent static-IP host that neither sends traffic (FDB aged out) nor has an active `REACHABLE` neighbor entry will temporarily disappear from live Topology until it next communicates.
