# ADR-003: Multi-WAN Active Uplink Resolution and Flash-Friendly Caching

## Status
Accepted

## Date
2026-12-29

## Context
Two operational constraints apply on the VeloCloud Edge 510-LTE OpenWrt deployment:
1. **Quad-WAN failover (`mwan3`):** The router uses four WAN interfaces in priority order: `wan` (`GE1` / `eth0`), `wanb` (`GE2` / `eth1`), `wan3` (Wi-Fi STA `phy0-sta0` via Travelmate), and `wan4` (internal M.2 LTE `EM7430` via ModemManager). Previously, both `dashboard-api` (`update_wan_events`), `dashboard-alert-monitor`, and `OverviewView.tsx` checked only `interface == "wan"`, causing the dashboard and alert monitor to report WAN down whenever `eth0` was unplugged and traffic ran over `wan3` or `wan4`.
2. **Internal USB-attached NAND longevity:** The Edge 510's internal `7.13 GiB` storage (`/dev/sda`, `Ultra HS-COMBO`) does not support SCSI UNMAP/TRIM (`lsblk -D` reports `0B`). Continuous writes from a 3-second polling dashboard must not wear out `/overlay`.

## Decision
1. **Multi-WAN priority lookup:** Resolve the active WAN across `wan`, `wanb`, `wan2`, `wan3`, `wan4`, `wwan` (plus any other UP non-LAN interface holding a `0.0.0.0/0` default route) in both the Lua backend (`find_active_wan` in `dashboard-api` and `dashboard-alert-monitor`) and the React frontend (`OverviewView.tsx`).
2. **Keep all polling state in RAM (`tmpfs`):** Store all high-frequency caches and state files under `/tmp/` (`dashboard-cpu.json`, `dashboard-proc-cpu.json`, `dashboard-net.json`, `dashboard-isp.json`, `dashboard-isp-health.json`, `dashboard-isp-history.json`, `dashboard-probes-cache.json`, `dashboard-wan-state.json`, `dashboard-sessions/`).
3. **Restrict persistent `/overlay` writes to rare config/transition events:** Only user-saved configurations (`/etc/dashboard/{servers,cameras,alerts,known-devices}.json`) and actual WAN state transitions (`/etc/dashboard/wan-events.json`) write to `/overlay`, where `/overlay` is mounted with `noatime,nodiratime,commit=300` and `vm.dirty_expire_centisecs=30000`.

## Alternatives Considered

### Track Only `wan` and Show Separate Cards for Each Failover Interface
- **Pros:** Simpler backend logic.
- **Cons:** Leaves the primary ISP Health card, WAN throughput sparkline, and WAN-down webhook alert broken whenever `wan` is unplugged and `wan3`/`wan4` carries internet traffic.
- **Rejected:** Multi-WAN routers should reflect the actual active uplink automatically.

### Persist Rolling ISP Latency History to `/overlay`
- **Pros:** History survives router reboots.
- **Cons:** Writes every 30 seconds (`~2,880` writes/day) directly to non-TRIM internal USB flash.
- **Rejected:** Keeping `dashboard-isp-history.json` in `/tmp` (`tmpfs`) eliminates periodic NAND wear; only discrete WAN up/down/IP-change events are persisted.

## Consequences
- When running on `wan3` (Wi-Fi uplink) or `wan4` (LTE failover) with `eth0` unplugged, the dashboard displays live throughput, active gateway latency, ISP info, and healthy status without false "WAN down" alerts.
- During steady-state polling (every 3s), the dashboard performs **zero writes** to `/overlay` flash.
- Rolling ISP latency sparkline history resets on reboot (acceptable trade-off for zero flash wear).
