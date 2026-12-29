#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-root@192.168.1.1}"
SKIP_FTLC="${SKIP_FTLC:-0}"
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
  [ -x /etc/init.d/dashboard-gpsd ] && /etc/init.d/dashboard-gpsd stop 2>/dev/null || true
  [ -x /etc/init.d/dashboard-discover ] && /etc/init.d/dashboard-discover stop 2>/dev/null || true
  rm -rf /www/dashboard/assets
  rm -f /www/cgi-bin/dashboard-api /usr/sbin/dashboard-telemetry /usr/sbin/dashboard-probe /usr/sbin/dashboard-gpsd /usr/sbin/dashboard-discover /www/dashboard/agent/node-agent-x86_64
  mkdir -p /www/dashboard/agent /www/cgi-bin /etc/dashboard /usr/sbin /usr/share/luci/menu.d /www/luci-static/resources/view/status
'

echo "3/4 Uploading SPA bundle, API, backend services & modern LuCI menu..."
scp "${SCP_OPTS[@]}" -r dist/* "${TARGET}:/www/dashboard/"
scp "${SCP_OPTS[@]}" openwrt/www/favicon.ico "${TARGET}:/www/favicon.ico"
scp "${SCP_OPTS[@]}" openwrt/agent/armlogin-agent.py openwrt/agent/armlogin-agent-openwrt.uc openwrt/agent/install-agent.sh "${TARGET}:/www/dashboard/agent/"
scp "${SCP_OPTS[@]}" openwrt/usr/sbin/dashboard-alert-monitor openwrt/usr/sbin/dashboard-client-control openwrt/usr/sbin/dashboard-schedule-runner openwrt/usr/sbin/dashboard-speedtest openwrt/usr/sbin/dashboard-updater "${TARGET}:/usr/sbin/"
scp "${SCP_OPTS[@]}" openwrt/etc/firewall.dashboard-clients "${TARGET}:/etc/firewall.dashboard-clients"
scp "${SCP_OPTS[@]}" openwrt/etc/init.d/dashboard-client-control openwrt/etc/init.d/dashboard-schedules "${TARGET}:/etc/init.d/"
scp "${SCP_OPTS[@]}" openwrt/usr/share/luci/menu.d/luci-app-dashboard.json "${TARGET}:/usr/share/luci/menu.d/luci-app-dashboard.json"
scp "${SCP_OPTS[@]}" openwrt/www/luci-static/resources/view/status/dashboard.js "${TARGET}:/www/luci-static/resources/view/status/dashboard.js"

if ! ssh "${SSH_OPTS[@]}" "$TARGET" "[ -f /etc/dashboard/servers.json ]"; then
  scp "${SCP_OPTS[@]}" openwrt/etc/dashboard/servers.json "${TARGET}:/etc/dashboard/servers.json"
fi

TARGET_ARCH="$(ssh "${SSH_OPTS[@]}" "$TARGET" "uname -m" | tr -d '\r\n')"
if [ "$SKIP_FTLC" != "1" ] && [ "$TARGET_ARCH" = "x86_64" ]; then
  FTLC_BIN=""
  if command -v ftlc >/dev/null 2>&1; then
    FTLC_BIN="$(command -v ftlc)"
  elif [ -x "${HOME}/.ftlc/bin/ftlc" ]; then
    FTLC_BIN="${HOME}/.ftlc/bin/ftlc"
  fi
  if [ -n "$FTLC_BIN" ]; then
    echo "    Building & ISA-auditing FTLC C23 native accelerators (default on x86_64)..."
    FTLC="$FTLC_BIN" sh openwrt/native/build-ftlc.sh
  else
    echo "    FTLC toolchain not detected; skipping native build (pure-Lua fallback active)."
  fi
elif [ "$SKIP_FTLC" = "1" ]; then
  echo "    SKIP_FTLC=1 set; skipping FTLC native build/upload."
else
  echo "    Target arch is '${TARGET_ARCH}' (non-x86_64); using pure-Lua runtime."
fi

if [ "$SKIP_FTLC" != "1" ] && [ "$TARGET_ARCH" = "x86_64" ] && [ -f openwrt/native/bin/dashboard-cgi ]; then
  echo "    Uploading FTLC x86_64 native CGI router: dashboard-cgi -> /www/cgi-bin/dashboard-api..."
  scp "${SCP_OPTS[@]}" openwrt/www/cgi-bin/dashboard-api "${TARGET}:/usr/sbin/dashboard-api-lua"
  scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-cgi "${TARGET}:/www/cgi-bin/dashboard-api"
else
  scp "${SCP_OPTS[@]}" openwrt/www/cgi-bin/dashboard-api "${TARGET}:/www/cgi-bin/dashboard-api"
fi

if [ "$SKIP_FTLC" != "1" ] && [ "$TARGET_ARCH" = "x86_64" ]; then
  if [ -f openwrt/native/bin/dashboard-telemetry ]; then
    echo "    Uploading FTLC x86_64 native accelerator: dashboard-telemetry..."
    scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-telemetry "${TARGET}:/usr/sbin/dashboard-telemetry"
  fi
  if [ -f openwrt/native/bin/dashboard-probe ]; then
    echo "    Uploading FTLC x86_64 native accelerator: dashboard-probe..."
    scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-probe "${TARGET}:/usr/sbin/dashboard-probe"
  fi
  if [ -f openwrt/native/bin/dashboard-gpsd ]; then
    echo "    Uploading FTLC x86_64 native GPS/NTP daemon: dashboard-gpsd..."
    scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-gpsd "${TARGET}:/usr/sbin/dashboard-gpsd"
  fi
  if [ -f openwrt/etc/init.d/dashboard-gpsd ]; then
    scp "${SCP_OPTS[@]}" openwrt/etc/init.d/dashboard-gpsd "${TARGET}:/etc/init.d/dashboard-gpsd"
  fi
  if [ -f openwrt/native/bin/dashboard-discover ]; then
    echo "    Uploading FTLC x86_64 native LAN discovery daemon: dashboard-discover..."
    scp "${SCP_OPTS[@]}" openwrt/native/bin/dashboard-discover "${TARGET}:/usr/sbin/dashboard-discover"
  fi
  if [ -f openwrt/etc/init.d/dashboard-discover ]; then
    scp "${SCP_OPTS[@]}" openwrt/etc/init.d/dashboard-discover "${TARGET}:/etc/init.d/dashboard-discover"
  fi
fi
if [ "$SKIP_FTLC" != "1" ] && [ -f openwrt/native/bin/node-agent ]; then
  echo "    Uploading FTLC x86_64 mini-server agent: node-agent-x86_64..."
  scp "${SCP_OPTS[@]}" openwrt/native/bin/node-agent "${TARGET}:/www/dashboard/agent/node-agent-x86_64"
fi
if [ -f openwrt/etc/chrony/chrony.conf ] && ssh "${SSH_OPTS[@]}" "$TARGET" "[ -d /etc/chrony ] && ! grep -q 'refclock SHM 0' /etc/chrony/chrony.conf 2>/dev/null"; then
  scp "${SCP_OPTS[@]}" openwrt/etc/chrony/chrony.conf "${TARGET}:/etc/chrony/chrony.conf"
fi

echo "4/4 Setting permissions, configuring root / -> /dashboard/, persisting sysupgrade & reloading uhttpd/rpcd..."
ssh "${SSH_OPTS[@]}" "$TARGET" '
  chmod +x /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /www/dashboard/agent/install-agent.sh /www/dashboard/agent/armlogin-agent.py /www/dashboard/agent/armlogin-agent-openwrt.uc
  if [ -f /www/index.html ] && [ ! -f /www/index.html.luci.bak ] && ! grep -q "/dashboard/" /www/index.html 2>/dev/null; then
    cp /www/index.html /www/index.html.luci.bak
  fi
  cat > /www/index.html <<'\''EOF'\''
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate" />
    <meta http-equiv="Pragma" content="no-cache" />
    <meta http-equiv="Expires" content="0" />
    <meta http-equiv="refresh" content="0; url=/dashboard/" />
    <title>OpenWrt Dashboard</title>
    <style>html,body{margin:0;height:100%;background:#090d16;color:#94a3b8;font-family:system-ui,-apple-system,sans-serif;display:grid;place-items:center}a{color:#38bdf8;text-decoration:none}</style>
    <script>location.replace('\''/dashboard/'\'' + location.search + location.hash);</script>
  </head>
  <body><a href="/dashboard/">OpenWrt Dashboard</a></body>
</html>
EOF
  /etc/init.d/dashboard-client-control enable 2>/dev/null || true
  /etc/init.d/dashboard-schedules enable 2>/dev/null || true
  for p in /www/index.html /www/dashboard /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /etc/dashboard /usr/share/luci/menu.d/luci-app-dashboard.json /www/luci-static/resources/view/status/dashboard.js; do
    grep -qxF "$p" /etc/sysupgrade.conf 2>/dev/null || echo "$p" >> /etc/sysupgrade.conf
  done
  for b in /usr/sbin/dashboard-api-lua /usr/sbin/dashboard-telemetry /usr/sbin/dashboard-probe /usr/sbin/dashboard-gpsd /etc/init.d/dashboard-gpsd /usr/sbin/dashboard-discover /etc/init.d/dashboard-discover; do
    if [ -f "$b" ]; then
      chmod +x "$b"
      chown root:root "$b"
      grep -qxF "$b" /etc/sysupgrade.conf 2>/dev/null || echo "$b" >> /etc/sysupgrade.conf
    fi
  done
  if [ -f /etc/chrony/chrony.conf ]; then
    chown root:root /etc/chrony/chrony.conf
    grep -qxF /etc/chrony/chrony.conf /etc/sysupgrade.conf 2>/dev/null || echo /etc/chrony/chrony.conf >> /etc/sysupgrade.conf
  fi
  if [ -f /www/dashboard/agent/node-agent-x86_64 ]; then
    chmod +x /www/dashboard/agent/node-agent-x86_64
    chown root:root /www/dashboard/agent/node-agent-x86_64
  fi
  chown -R root:root /www/index.html /www/dashboard /www/favicon.ico /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /etc/dashboard /usr/share/luci/menu.d/luci-app-dashboard.json /www/luci-static/resources/view/status/dashboard.js
  if [ -x /etc/init.d/dashboard-gpsd ]; then
    /etc/init.d/dashboard-gpsd enable 2>/dev/null || true
    /etc/init.d/dashboard-gpsd restart 2>/dev/null || true
  fi
  if [ -x /etc/init.d/dashboard-discover ]; then
    /etc/init.d/dashboard-discover enable 2>/dev/null || true
    /etc/init.d/dashboard-discover restart 2>/dev/null || true
  fi
  rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/ /tmp/dashboard-overview*.json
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
