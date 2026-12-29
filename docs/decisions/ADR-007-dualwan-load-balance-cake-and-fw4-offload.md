# ADR-007: Dual-WAN Multi-Stream Load Balancing, CAKE Ingress Shaping & `firewall4` Offload Constraints

## Status
Accepted

## Date
2026-12-30

## Context
Migrating a production dual-ISP gateway (`WAN 1` 60% weight + `WAN 2` 40% weight, plus Tier 2 Wi-Fi and Tier 3 LTE Hot-Standby) onto OpenWrt SNAPSHOT (`firewall4` / `nftables` + `mwan3` + `SQM CAKE` + `dnsdist` / encrypted DNS + site-to-site WireGuard/FRR eBGP) surfaced three interacting dataplane issues during live multi-stream download and saturation testing on Intel `igb` Gigabit NICs:
1. **`firewall4` software flow offloading broke `mwan3` PBR and SQM CAKE:** With `firewall.@defaults[0].flow_offloading='1'`, established flows entered the kernel `nftables` `flowtable` fast-path at ingress, bypassing `mwan3` `CONNMARK` policy routing and CAKE ingress shaping. Under multi-WAN load this produced **`38,293` `Tcp OutRsts`**, misrouted return/forward packets across WANs, and unshaped download bufferbloat.
2. **Broad `tcp/udp 443` client-IP stickiness starved `WAN 2`:** Sticky `mwan3` rules matching all `tcp/udp 443` traffic pinned every HTTPS/QUIC flow from a workstation to a single WAN (`100% / 0%`), preventing multi-connection downloads (browsers, download managers, CDN fetches) from aggregating `WAN 1` (`W6`) and `WAN 2` (`W4`).
3. **NIC ring drops & control-plane jitter under burst saturation:** Default `igb` RX/TX descriptor rings and aggressive `mwan3` probe timers risked packet drops and false uplink flaps during sustained dual-WAN saturation bursts.

## Decision
Standardize the OpenWrt Dual-WAN dataplane profile around four rules:
1. **Keep `firewall4` flow offloading disabled (`firewall.@defaults[0].flow_offloading='0'`) whenever `mwan3` or SQM CAKE is active:**
   - All packets traverse the standard `nftables` + `mwan3` `CONNMARK` + `tc` CAKE pipeline cleanly. On `x86_64` appliances (e.g., Atom C2358 with `igb` NICs), software routing without `flowtable` easily handles dual 100–250 Mbps WAN links with sub-5 ms ping under load while preserving exact PBR and SQM behavior.
2. **Use targeted stickiness (`banking_sticky` + 11 stateful ports) instead of broad `tcp/udp 443` stickiness:**
   - Remove blanket `tcp/udp 443` sticky rules from `mwan3` so general HTTPS/QUIC multi-stream downloads load-balance cleanly across Tier 1 (`wan_m1_w6` 60% + `wanb_m1_w4` 40%) via `smart_balance` (`default_rule_v4`, `sticky='0'`).
   - Preserve `600 s` (`10 min`) stickiness specifically for:
     - **27 banking / fintech / government domains** populated into `inet fw4 banking_sticky` (`dnsmasq` `nftset` + boot/hotplug `--wait-resolve` hook so sets stay populated after reboot).
     - **11 stateful non-HTTP ports:** TCP `22` (SSH), `465`/`587` (SMTPS/Submission), `993`/`995` (IMAPS/POP3S), `3389` (RDP), `5060`/`5061` (SIP/SIPS); UDP `500`/`4500` (IPsec IKE/NAT-T), `5060` (SIP).
   - Keep `wan3` (Tier 2 `M2 W1`) and `wan4` LTE (Tier 3 `M3 W1`) as strict Hot-Standby failover tiers (`0%` traffic while any Tier 1 wired WAN is online).
3. **Enable symmetric CAKE SQM (`dual-dsthost` ingress / `dual-srchost` egress, `nat`) on both wired WANs:**
   - Shape both upload and download slightly below each ISP's line rate with `nat` + per-host isolation (`dual-dsthost` on ingress via IFB, `dual-srchost` on egress) so heavy multi-stream downloads cannot starve interactive traffic, VoIP, DNS, or BGP/BFD keepalives.
4. **Harden NIC rings, kernel backlog, `wan` zone policy, and probe timeouts:**
   - Size Intel `igb` RX/TX rings to `4096 / 4096` (`ethtool -G`) and set `net.core.netdev_max_backlog=16384` alongside `net.core.default_qdisc=fq`, `net.ipv4.tcp_congestion_control=bbr`, loose `rp_filter=2`, `fib_multipath_hash_policy=1`, and `tcp_mtu_probing=1`.
   - Enforce `wan` zone input/forward `DROP` policy and tune `dnsdist` / `mwan3` tracking tolerances (`timeout`, `interval`, `down`/`up` thresholds) so transient saturation spikes do not trigger spurious WAN failovers or DNS timeouts.

## Alternatives Considered

### Keep `firewall4` `flow_offloading='1'` for Lower CPU Usage
- **Pros:** Lower CPU load on single-WAN gigabit lines where PBR and SQM are unnecessary.
- **Cons:** Bypasses `mwan3` `CONNMARK` routing and CAKE ingress shaping; empirically caused `38,293` `Tcp OutRsts` and broken multi-WAN flow steering.
- **Rejected:** Correctness, zero TCP resets, and low-latency bufferbloat control outweigh modest CPU savings on `x86_64` gateways.

### Blanket `tcp/udp 443` Client-IP Sticky Rule
- **Pros:** Zero chance of session-IP mismatch on any HTTPS site.
- **Cons:** Forces all HTTPS/QUIC traffic from a host onto one WAN, leaving the second paid ISP idle (`100% / 0%`) during multi-stream downloads and cloud syncs.
- **Rejected:** Targeted domain-based `banking_sticky` + 11 stateful ports protects sensitive logins while letting multi-stream HTTPS traffic balance cleanly at `60% / 40%`.

### Egress-Only SQM (No Ingress Download Shaping)
- **Pros:** Leaves download speed completely uncapped and reduces CPU usage.
- **Cons:** ISP-side FIFO queues bloat latency during multi-stream saturation, degrading VoIP, SSH, DNS, and `mwan3` probe RTTs.
- **Rejected:** Ingress CAKE (`dual-dsthost`) keeps interactive ping flat (`~5 ms`) even during full dual-WAN downloads.

## Guardrails & Verification
- **Empirical before/after validation on live dual-WAN Edge 510 (`igb` `eth0`/`eth1`):**
  - Disabling `flow_offloading` + applying `4096/4096` `igb` rings and CAKE ingress shaping cut `Tcp OutRsts` spikes (`38,293` previously) to clean steady state with **`5 ms` avg ping** under load and **`+0` FIFO drops**.
  - Removing broad `tcp/udp 443` stickiness while preserving `banking_sticky` + 11 stateful ports achieved a verified **`56% / 44%` live flow split** (`+614.7 MB` RX jump on `eth1` during multi-stream test) with **`0` BGP/BFD flaps**.
- **Dashboard visibility:** `Mwan3Card` and `TopologyView` reflect exact `60% / 40%` active shares and per-WAN live `rxBps`/`txBps` (see [ADR-005](ADR-005-interactive-topology-and-root-dashboard-entry.md)).

## Consequences
- **Positive:** Multi-stream downloads aggregate both wired WANs (`~60% / 40%`) with flat low-latency ping (`~5 ms`), zero `flowtable`-induced TCP resets, zero `igb` FIFO drops, and zero BGP/BFD flaps.
- **Positive:** Banking/fintech portals and stateful protocols (SSH, RDP, SIP, IPsec, mail) remain session-pinned for 10 minutes without breaking authentication.
- **Trade-off:** Disabling `flow_offloading` and enabling ingress CAKE increases router CPU utilization during full-rate multi-WAN saturation; very low-end single-core MIPS/ARM routers above ~150 Mbps may need lower SQM ceilings or hardware-appropriate tuning.
- **Trade-off:** Individual single-stream HTTPS connections remain bounded to one WAN's line rate (by design of per-flow PBR); only multi-connection workloads aggregate both WANs.
