#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-root@192.168.1.1}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SSH_OPTS=(-o StrictHostKeyChecking=accept-new)
SCP_OPTS=(-O -o StrictHostKeyChecking=accept-new)

echo "1/4 Building OpenWrt Dashboard production bundle..."
cd "$ROOT_DIR"
npm run build

echo "    Pre-compressing static JS/CSS assets for uhttpd..."
find dist/assets -type f \( -name '*.js' -o -name '*.css' \) -exec sh -c 'gzip -9 -c "$1" > "$1.gz"' _ {} \;

echo "2/4 Checking Lua runtime & preparing directories on $TARGET..."
ssh "${SSH_OPTS[@]}" "$TARGET" '
  if ! command -v lua >/dev/null 2>&1; then
    if command -v apk >/dev/null 2>&1; then
      apk update && apk add lua lua-cjson libubus-lua luci-lib-nixio
    elif command -v opkg >/dev/null 2>&1; then
      opkg update && opkg install lua lua-cjson libubus-lua luci-lib-nixio
    fi
  fi
  rm -rf /www/dashboard/assets
  mkdir -p /www/dashboard/agent /www/cgi-bin /etc/dashboard /usr/sbin /usr/share/luci/menu.d /www/luci-static/resources/view/status
'

echo "3/4 Uploading SPA bundle, Lua CGI API, backend services & modern LuCI menu..."
scp "${SCP_OPTS[@]}" -r dist/* "${TARGET}:/www/dashboard/"
scp "${SCP_OPTS[@]}" openwrt/www/favicon.ico "${TARGET}:/www/favicon.ico"
scp "${SCP_OPTS[@]}" openwrt/agent/armlogin-agent.py openwrt/agent/armlogin-agent-openwrt.uc openwrt/agent/install-agent.sh "${TARGET}:/www/dashboard/agent/"
scp "${SCP_OPTS[@]}" openwrt/www/cgi-bin/dashboard-api "${TARGET}:/www/cgi-bin/dashboard-api"
scp "${SCP_OPTS[@]}" openwrt/usr/sbin/dashboard-alert-monitor openwrt/usr/sbin/dashboard-client-control openwrt/usr/sbin/dashboard-schedule-runner openwrt/usr/sbin/dashboard-speedtest openwrt/usr/sbin/dashboard-updater "${TARGET}:/usr/sbin/"
scp "${SCP_OPTS[@]}" openwrt/etc/firewall.dashboard-clients "${TARGET}:/etc/firewall.dashboard-clients"
scp "${SCP_OPTS[@]}" openwrt/etc/init.d/dashboard-client-control openwrt/etc/init.d/dashboard-schedules "${TARGET}:/etc/init.d/"
scp "${SCP_OPTS[@]}" openwrt/usr/share/luci/menu.d/luci-app-dashboard.json "${TARGET}:/usr/share/luci/menu.d/luci-app-dashboard.json"
scp "${SCP_OPTS[@]}" openwrt/www/luci-static/resources/view/status/dashboard.js "${TARGET}:/www/luci-static/resources/view/status/dashboard.js"

if ! ssh "${SSH_OPTS[@]}" "$TARGET" "[ -f /etc/dashboard/servers.json ]"; then
  scp "${SCP_OPTS[@]}" openwrt/etc/dashboard/servers.json "${TARGET}:/etc/dashboard/servers.json"
fi

TARGET_ARCH="$(ssh "${SSH_OPTS[@]}" "$TARGET" "uname -m" | tr -d '\r\n')"
if [ "$TARGET_ARCH" = "x86_64" ]; then
  if [ -f openwrt/native/bin/dashboard-telemetry ]; then
    echo "    Uploading optional FTLC x86_64 native accelerator: dashboard-telemetry..."
    scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-telemetry "${TARGET}:/usr/sbin/dashboard-telemetry"
  fi
  if [ -f openwrt/native/bin/dashboard-probe ]; then
    echo "    Uploading optional FTLC x86_64 native accelerator: dashboard-probe..."
    scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-probe "${TARGET}:/usr/sbin/dashboard-probe"
  fi
fi
if [ -f openwrt/native/bin/node-agent ]; then
  echo "    Uploading optional FTLC x86_64 mini-server agent: node-agent-x86_64..."
  scp "${SCP_OPTS[@]}" openwrt/native/bin/node-agent "${TARGET}:/www/dashboard/agent/node-agent-x86_64"
fi

echo "4/4 Setting permissions, persisting sysupgrade list & reloading uhttpd/rpcd..."
ssh "${SSH_OPTS[@]}" "$TARGET" '
  chmod +x /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /www/dashboard/agent/install-agent.sh /www/dashboard/agent/armlogin-agent.py /www/dashboard/agent/armlogin-agent-openwrt.uc
  /etc/init.d/dashboard-client-control enable 2>/dev/null || true
  /etc/init.d/dashboard-schedules enable 2>/dev/null || true
  for p in /www/dashboard /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /etc/dashboard /usr/share/luci/menu.d/luci-app-dashboard.json /www/luci-static/resources/view/status/dashboard.js; do
    grep -qxF "$p" /etc/sysupgrade.conf 2>/dev/null || echo "$p" >> /etc/sysupgrade.conf
  done
  for b in /usr/sbin/dashboard-telemetry /usr/sbin/dashboard-probe; do
    if [ -f "$b" ]; then
      chmod +x "$b"
      chown root:root "$b"
      grep -qxF "$b" /etc/sysupgrade.conf 2>/dev/null || echo "$b" >> /etc/sysupgrade.conf
    fi
  done
  if [ -f /www/dashboard/agent/node-agent-x86_64 ]; then
    chmod +x /www/dashboard/agent/node-agent-x86_64
    chown root:root /www/dashboard/agent/node-agent-x86_64
  fi
  chown -R root:root /www/dashboard /www/favicon.ico /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /etc/dashboard /usr/share/luci/menu.d/luci-app-dashboard.json /www/luci-static/resources/view/status/dashboard.js
  rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/
  /etc/init.d/rpcd restart
  /etc/init.d/uhttpd restart
  sync
'

HOST_IP="${TARGET#*@}"
echo ""
echo "Deployment complete!"
echo "  -> Standalone Dashboard     : http://${HOST_IP}/dashboard/"
echo "  -> OpenWrt LuCI Integration : http://${HOST_IP}/cgi-bin/luci/admin/status/dashboard"
echo "  -> Live API Endpoint        : http://${HOST_IP}/cgi-bin/dashboard-api?action=overview"
