# ADR-002: Serve on Standard Port 80 and Add Modern JS LuCI Integration

## Status
Accepted

## Date
2026-12-29

## Context
The upstream Ruijie RG-MA3036 target runs a vendor eWeb interface on port `80` and moves OpenWrt LuCI (`uhttpd`) to port `8088`, using legacy Lua LuCI controllers (`/usr/lib/lua/luci/controller/admin/dashboard.lua` and `.htm` templates).

Modern OpenWrt releases (23.05+, 24.10, SNAPSHOT) run `uhttpd` on standard ports `80`/`443` and use client-side JavaScript LuCI views registered via `/usr/share/luci/menu.d/*.json` (Lua LuCI controllers are no longer loaded by default). Hardcoding `:8088` and `Ruijie eWeb` links in the frontend caused broken quick-launch links and prevented the **Status → Dashboard** entry from appearing in modern LuCI.

## Decision
1. **Default to standard HTTP port `80` (same-origin):** Update frontend defaults (`DEFAULT_SETTINGS.routerUrl`, `DEFAULT_QUICK_APPS`, `vite.config.ts`, `SettingsView`, `MiniServersView`) to `http://192.168.1.1` (and dynamically derive the active origin from `window.location.origin` when served from any router IP/port, while still rewriting legacy `:8088` URLs if present in browser storage).
2. **Add modern JS LuCI menu and view:** Ship `/usr/share/luci/menu.d/luci-app-dashboard.json` and `/www/luci-static/resources/view/status/dashboard.js` to register **Status → Dashboard** in modern LuCI.
3. **Add dedicated modern deploy scripts:** Provide `deploy/install-openwrt.ps1` and `deploy/install-openwrt.sh` targeting `root@<ROUTER_IP>` without legacy Dropbear `+ssh-rsa` workarounds, while leaving `deploy/install-ruijie.*` and legacy Lua LuCI files intact for Chaos Calmer users.
4. **Replace vendor-specific quick link:** Swap the default `Ruijie eWeb` quick app for **Multi-WAN (`mwan3`)** (`/cgi-bin/luci/admin/status/mwan3`), matching standard OpenWrt Multi-WAN setups.

## Alternatives Considered

### Run a Second `uhttpd` Instance on Port `8088`
- **Pros:** Keeps all legacy `:8088` links unchanged.
- **Cons:** Adds an extra listener and firewall rule with no benefit on standard OpenWrt where port `80` already serves `/www` and `/cgi-bin`.
- **Rejected:** Unnecessary complexity; same-origin on port `80` works cleanly across LAN (`192.168.1.1`) and WAN/VLAN management IPs.

### Remove Legacy Ruijie Files Entirely
- **Pros:** Slightly smaller repo.
- **Cons:** Breaks anyone pulling from this fork to deploy on a Ruijie RG-MA3036 (`15.05.1`).
- **Rejected:** Keeping `deploy/install-ruijie.*` and `openwrt/usr/lib/lua/luci/*` costs almost nothing and preserves full backward compatibility.

## Consequences
- Dashboard is immediately accessible at `http://<ROUTER_IP>/dashboard/` and inside modern LuCI at **Status → Dashboard** (`http://<ROUTER_IP>/cgi-bin/luci/admin/status/dashboard`).
- `deploy/install-openwrt.*` appends all installed dashboard paths to `/etc/sysupgrade.conf` so the dashboard survives OpenWrt sysupgrade config backups.
- Users accessing over WAN/LAN should ensure a strong `root` password is set via `passwd` or LuCI (`System → Administration`), since `LoginView` permits empty-password login if `root` has not yet been initialized.
