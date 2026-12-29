# ADR-004: Adopt FTLC C23 Native Accelerators as Default on x86_64 with Automatic Lua Fallback

## Status
Accepted

## Date
2026-12-29 *(Updated 2026-12-30 for 6 FTLC 0.5.4 binaries)*

## Context
Running the dashboard backend purely as Lua CGI and shell scripts on low-power `x86_64` network appliances (such as a 2-core Intel Atom C2358 @ 1.74 GHz running OpenWrt SNAPSHOT) revealed three concrete runtime bottlenecks:
1. **CGI & subprocess fork overhead:** Each 3-second warm `GET /cgi-bin/dashboard-api?action=overview` request took **`364.28 ms` avg** (`359.46 ms` min, `1,667.93 ms` avg on `force=1`) due to spawning a fresh Lua VM (~41 ms), `iw dev` (~160 ms), `uci show`/`get` (~8.5 ms), `ip -4 neigh`, `df`, `logread`, and parallel subshell `ping`/`nc`/`curl` loops (~`1,100 ms` for a 3-target ISP probe).
2. **Agent & daemon memory footprint on constrained routers:** The Python 3 node telemetry agent (`armlogin-agent.py`) consumes `~14–35 MB` `VmRSS` per host, and stacking standard Linux discovery packages (`lldpd`, `avahi-daemon`, `nmap`) consumes scarce `/overlay` flash and tens of megabytes of RAM.
3. **Silvermont ISA safety constraint:** Intel Atom C2358 (Silvermont microarchitecture) supports `x86-64`, `AES-NI`, `SSE4.2`, `PCLMUL`, `POPCNT`, `RDRAND`, and `VT-x`, but lacks **AVX, AVX2, AVX-512, FMA, BMI1, and BMI2**. A single misplaced AVX or FMA instruction (including inside a statically linked `libm` helper) crashes immediately with `SIGILL` on the router.

At the same time, the repository must remain a **generic OpenWrt dashboard** that runs out of the box on `ARM64`, `ARM`, `MIPS`, and `RISC-V` routers without requiring a C compiler or cross-toolchain.

## Decision
Adopt **[FTLC](https://rysana.com/ftlc) (`0.5.4`) C23 static `x86_64` binaries** under `openwrt/native/` as the **default backend execution engine on `x86_64` OpenWrt routers**, while preserving automatic, zero-configuration pure-Lua / Python fallback on all non-`x86_64` architectures (and when opting out via `-SkipFtlc` / `SKIP_FTLC=1`):

1. **Six purpose-built static C23 binaries (`openwrt/native/*.c`):**
   - **`dashboard-cgi`** (`64,896 B`, installed at `/www/cgi-bin/dashboard-api` with Lua moved to `/usr/sbin/dashboard-api-lua`): handles CORS `OPTIONS` (`1.39 ms`), session token validation (`401` in `1.56 ms`), and warm `GET ?action=overview` directly in C whenever `/tmp/dashboard-overview-meta.json` is fresh (`<= 10s`), merging live `dashboard-telemetry`, live per-interface `rxBps`/`txBps`, `neighbors`, `/tmp/dashboard-gps.json`, and `/tmp/dashboard-ntp.json` without spawning a Lua VM (`system.telemetryEngine = "ftlc-c23-cgi"`). Any stale meta, `force=1`, mutating `POST`, or parse failure falls through transparently via `execv("/usr/sbin/dashboard-api-lua", argv)`.
   - **`dashboard-telemetry`** (`160,768 B`, `/usr/sbin/dashboard-telemetry`): single zero-fork syscall collector (`~11.5 ms`) emitting CPU/ISA/topology, thermals (`thermal_zone` + `hwmon`), memory, deduplicated storage (`statvfs`), net rates + per-port `rxBps`/`txBps`, switch ports, UP-port Linux bridge FDB (`/sys/class/net/br-lan/brforward`), RTNETLINK `RTM_GETNEIGH` ARP reachability (`REACHABLE`/`DELAY`/`PROBE`/`PERMANENT` vs `STALE`), conntrack, top 12 processes (redacting `dash_sid=`), `/tmp/dhcp.leases`, `/etc/config/dhcp` static leases/ACL config, `/etc/hosts`, router `localMacs`, `/tmp/dashboard-wan-sources.json`, `/tmp/dashboard-neighbors.json`, and `luciPaths`.
   - **`dashboard-probe`** (`106,688 B`, `/usr/sbin/dashboard-probe`): non-blocking `poll()` parallel ICMP/TCP/HTTP prober used by `dashboard-api`, `dashboard-alert-monitor`, and `dashboard-speedtest`, plus `wan-sources` mode (`SO_MARK` + `SO_BINDTODEVICE` per-WAN ICMP & parallel GeoIP caching to `/tmp/dashboard-wan-sources.json`; see [ADR-005](ADR-005-interactive-topology-and-root-dashboard-entry.md)).
   - **`dashboard-discover`** (`102,208 B`, `/usr/sbin/dashboard-discover` + `/etc/init.d/dashboard-discover`): `~284 kB` RSS `procd` daemon listening passively for L2 **LLDP** / **CDP**, UDP **MNDP** / **mDNS**, and running periodic **NBNS**, **HTTP `<title>`** (`16 KiB` buffer), and IEEE **OUI** vendor resolution into `/tmp/dashboard-neighbors.json` (see [ADR-006](ADR-006-ftlc-lan-discovery-and-rtnetlink-reachability.md)).
   - **`dashboard-gpsd`** (`104,832 B`, `/usr/sbin/dashboard-gpsd` + `/etc/init.d/dashboard-gpsd`): `168 kB` RSS NMEA-0183 GNSS daemon (serial + `mmcli` fallback + optional XTRA3/NTP UTC assist) feeding valid UTC fixes into `chrony`'s SysV SHM unit 0 (`0x4e545030`) for Stratum 1 NTP promotion and writing atomic `/tmp/dashboard-gps.json` and `/tmp/dashboard-ntp.json` snapshots.
   - **`node-agent`** (`104,128 B`, hosted at `/www/dashboard/agent/node-agent-x86_64`): `160 kB` RSS Linux telemetry daemon auto-selected by `install-agent.sh` on `x86_64` hosts, falling back automatically to `armlogin-agent.py` or `armlogin-agent-openwrt.uc` on ARM64/ARM.
2. **Default auto-build and ISA gate in deploy scripts:** `deploy/install-openwrt.ps1` (opt-out `-SkipFtlc`), `deploy/install-openwrt.sh` (opt-out `SKIP_FTLC=1`), and `npm run build:ftlc` automatically invoke `openwrt/native/build-ftlc.sh` when `ftlc` is available, compile all 6 binaries, and upload them only when the target router reports `uname -m == x86_64`.
3. **Source-only git hygiene:** Compiled binaries in `openwrt/native/bin/` are gitignored; only audited C23 sources (`openwrt/native/*.c`) and `openwrt/native/build-ftlc.sh` are tracked in Git.

## Alternatives Considered

### Pure Lua / BusyBox Only (With Caching)
- **Pros:** Zero C code, zero toolchain dependency, identical behavior on every architecture.
- **Cons:** Even after replacing `iw dev` with `ubus` and caching `logread`, spawning the Lua CGI VM on every 3-second poll hits a ~`130 ms` local floor (vs. `11–13 ms` in C), raw L2 `AF_PACKET` LLDP/CDP listeners and RTNETLINK `RTM_GETNEIGH` parsing are impractical in pure Lua/shell, and `node-agent` stays at `~14 MB` RSS under Python 3.
- **Rejected as primary `x86_64` path:** Retained as the automatic fallback engine so ARM64/ARM/MIPS/RISC-V routers remain 100% supported.

### OpenWrt SDK GCC / musl Cross-Compilation
- **Pros:** Can target every OpenWrt architecture (`aarch64`, `mipsel`, `riscv64`, `x86_64`) via official toolchains.
- **Cons:** Requires downloading multi-hundred-megabyte per-target OpenWrt SDKs matching each release/snapshot, significantly slowing local iteration and complicating Windows/WSL deployment scripts.
- **Rejected:** Overkill for an optional acceleration layer when Lua already provides full portability on non-`x86_64` targets.

### Go or Rust Static Binaries
- **Pros:** Memory-safe languages with mature HTTP/JSON libraries.
- **Cons:** Go/Rust static binaries typically weigh `2–8 MB` each (consuming scarce router `/overlay` flash across 6 binaries), carry heavier runtime RSS (`4–15 MB` vs. `160–284 kB`), and take significantly longer to rebuild than FTLC's sub-second C23 builds.
- **Rejected:** Static C23 binaries under `65–161 KB` with `160–284 kB` RSS are a tighter fit for embedded OpenWrt routers.

## Guardrails & Verification
To eliminate `SIGILL` risk on Atom/Silvermont CPUs and keep builds reproducible:
- **Mandatory compiler flags:** `-O3 -march=x86-64 -mno-fma -mno-avx -Wall` with zero warnings and zero FMA-emitting `libm` calls (pure integer/fixed-point arithmetic in hot paths).
- **Automated ISA audit gate (`openwrt/native/build-ftlc.sh`):** After every compile, `readelf -lW` extracts every executable `PT_LOAD` (`R E`) segment and `objdump -D -b binary -m i386:x86-64` verifies **0** matches for AVX/AVX2/AVX-512/FMA (`v*` vector/FMA mnemonics) and BMI1/BMI2 (`andn`, `bextr`, `blsi`, `blsmsk`, `blsr`, `bzhi`, `mulx`, `pdep`, `pext`, `rorx`, `sarx`, `shlx`, `shrx`). Any single match fails the build with non-zero exit code.
- **Cache invalidation safety:** Every mutating action in `dashboard-api` (`reconnect_wan`, `reconnect_lte`, DHCP lease/ACL edits, client limits/blocks, port/interface toggles, backup import, server/camera/device mutations) immediately removes `/tmp/dashboard-overview-meta.json` so `dashboard-cgi` forces an immediate Lua refresh on the next poll.

### Live Benchmarks (VeloCloud Edge 510-LTE — Intel Atom C2358 @ 1.74 GHz, OpenWrt SNAPSHOT `r39880`, Kernel `6.18.68`)

| Metric | Pure Lua Baseline | FTLC `0.4.26` | FTLC `0.5.4` (Telemetry+Probe) | FTLC `0.5.4` Default (`dashboard-cgi` + 6 binaries) | Result vs. Baseline |
| :--- | ---: | ---: | ---: | ---: | :--- |
| Warm `GET ?action=overview` (on-router direct, 10×) | `~309 ms` | — | `~130 ms` (Lua+FTLC) | **`11.10 ms` min / `12.81 ms` avg / `12.98 ms` med** | **~24× faster** (`ftlc-c23-cgi`) |
| Warm `GET ?action=overview` (LAN `curl.exe`) | `~364 ms` | — | `~342 ms` | **`20.4–26.4 ms` median** *(with FDB + RTNETLINK + discovery)* | **~14–17× faster** over LAN |
| Warm `GET ?action=overview` (PowerShell `IWR`, 10×) | `359.5 / 364.3 / 364.7 ms` | — | `340.2 / 351.9 / 342.6 ms` | **`89.8 / 104.3 / 100.4 ms`** *(min/avg/med)* | **3.63× faster** (same client) |
| Fresh `GET ?action=overview&force=1` (3× min/avg/med) | `1,560.7 / 1,667.9 / 1,564.1 ms` | — | `560.1 / 805.7 / 896.8 ms` | **`438.2 / 693.3 / 720.6 ms`** | **2.41× faster avg** (`3.56×` min) |
| 3-binary `ftlc -O3` compile (avg / min) | N/A | `1,175.8 / 938.9 ms` | **`582.6 / 523.9 ms`** | **`582.6 / 523.9 ms`** | **2.02× faster** compile |
| `dashboard-telemetry` standalone (avg / min) | N/A | `10.82 / 10.73 ms` | `10.75 / 9.34 ms` | **`11.51 / 10.28 ms`** *(+`bridgeFdb`/`RTM_GETNEIGH`/`rxBps`)* | `160,768 B`, 0 forks |
| `dashboard-probe isp` (3 targets × 2 ICMP, avg) | ~`1,100 ms` | `46.34 ms` | **`45.92 ms`** | **`45.92 ms`** | **~24× faster** (`106,688 B`) |
| Daemon memory (`node-agent` / `gpsd` / `discover` `VmRSS`) | ~`14 MB` (`python3`) | `168 kB` (`node-agent`) | `160 kB` (`node-agent`) | **`160 kB`** / **`168 kB`** / **`284 kB`** | **50–85× less RAM** |
| Atom C2358 ISA audit (`PT_LOAD R E`) | N/A | `0` violations | `0` violations | **`0` violations across all 6 binaries** | 0 `SIGILL` risk |

## Consequences
- **Positive:** Warm 3-second polling on `x86_64` drops from `364 ms` to **`20–26 ms` over LAN** (`11–13 ms` locally) with zero Lua VM spawns per hit, `force=1` refreshes run **2.41× faster**, ISP probing runs **~24× faster**, and all three resident daemons (`node-agent`, `dashboard-gpsd`, `dashboard-discover`) combined stay under **`~620 kB` total RAM**.
- **Positive:** Non-`x86_64` OpenWrt boards (`ARM64`, `ARM`, `MIPS`, `RISC-V`) and machines without `ftlc` installed continue deploying and running cleanly via automatic pure-Lua / Python fallback.
- **Trade-off:** Backend schema changes to `overview` live fields (CPU, memory, storage, interfaces, switch ports, processes, `luciPaths`, `neighbors`, `gps`, `ntp`) must be kept aligned between `openwrt/native/dashboard-{telemetry,cgi}.c` and `openwrt/www/cgi-bin/dashboard-api`.
- **Trade-off:** Warm fast-path responses reuse cached `ubus` meta slices (`mwan3`, `cellular`, `clients`, `logs`) for up to 10 seconds unless invalidated by a mutation or bypassed with `force=1` (while CPU, thermals, memory, throughput, conntrack, processes, neighbors, GPS, and NTP are always refreshed live on every request).
