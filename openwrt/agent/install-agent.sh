#!/bin/sh
set -eu

ROUTER_HOST="${1:-192.168.1.1}"
AGENT_PORT="${ARMLOGIN_AGENT_PORT:-${AGENT_PORT:-9109}}"
BASE_URL="http://${ROUTER_HOST}/dashboard/agent"
ARCH="$(uname -m 2>/dev/null || echo unknown)"

echo "[Node Agent] Installing telemetry agent from ${BASE_URL} (arch=${ARCH})..."

download_file() {
  src="$1"
  dst="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$src" -o "$dst"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dst" "$src"
  else
    echo "[Node Agent] Error: neither curl nor wget is installed." >&2
    exit 1
  fi
}

try_install_native_x86_64() {
  dst="$1"
  if [ "$ARCH" != "x86_64" ]; then
    return 1
  fi
  tmp_bin="${dst}.tmp.$$"
  if download_file "${BASE_URL}/node-agent-x86_64" "$tmp_bin" 2>/dev/null; then
    chmod +x "$tmp_bin"
    if [ -s "$tmp_bin" ]; then
      mv -f "$tmp_bin" "$dst"
      return 0
    fi
  fi
  rm -f "$tmp_bin"
  return 1
}

# Detect OpenWrt (procd) vs standard Linux (systemd)
if [ -f /etc/openwrt_release ] || { [ -f /etc/rc.common ] && ! command -v systemctl >/dev/null 2>&1; }; then
  echo "[Node Agent] Detected OpenWrt (procd) environment."
  mkdir -p /usr/bin

  if try_install_native_x86_64 /usr/bin/openwrt-node-agent; then
    echo "[Node Agent] Installed zero-dependency native x86_64 binary (/usr/bin/openwrt-node-agent)."
    cat <<EOF > /etc/init.d/armlogin-agent
#!/bin/sh /etc/rc.common
START=95
STOP=10
USE_PROCD=1

start_service() {
  procd_open_instance
  procd_set_param env AGENT_PORT=${AGENT_PORT}
  procd_set_param command /usr/bin/openwrt-node-agent --port ${AGENT_PORT}
  procd_set_param respawn
  procd_close_instance
}
EOF
  elif command -v python3 >/dev/null 2>&1; then
    PYTHON_BIN="$(command -v python3)"
    download_file "${BASE_URL}/armlogin-agent.py" /usr/bin/armlogin-agent.py
    chmod +x /usr/bin/armlogin-agent.py

    cat <<EOF > /etc/init.d/armlogin-agent
#!/bin/sh /etc/rc.common
START=95
STOP=10
USE_PROCD=1

start_service() {
  procd_open_instance
  procd_set_param env ARMLOGIN_AGENT_PORT=${AGENT_PORT}
  procd_set_param command ${PYTHON_BIN} /usr/bin/armlogin-agent.py
  procd_set_param respawn
  procd_close_instance
}
EOF
  elif command -v ucode >/dev/null 2>&1 && command -v uhttpd >/dev/null 2>&1; then
    echo "[Node Agent] python3 not found; using native OpenWrt ucode + uhttpd on port ${AGENT_PORT}."
    mkdir -p /usr/share/armlogin-agent
    download_file "${BASE_URL}/armlogin-agent-openwrt.uc" /usr/share/armlogin-agent/metrics
    chmod +x /usr/share/armlogin-agent/metrics

    cat <<EOF > /etc/init.d/armlogin-agent
#!/bin/sh /etc/rc.common
START=95
STOP=10
USE_PROCD=1

start_service() {
  procd_open_instance
  procd_set_param command /usr/sbin/uhttpd -f -p 0.0.0.0:${AGENT_PORT} -h /usr/share/armlogin-agent -x / -I metrics
  procd_set_param respawn
  procd_close_instance
}
EOF
  else
    echo "[Node Agent] Error: OpenWrt requires native x86_64 binary, python3, or (ucode + uhttpd)." >&2
    exit 1
  fi

  chmod +x /etc/init.d/armlogin-agent
  /etc/init.d/armlogin-agent enable
  /etc/init.d/armlogin-agent restart
  echo "[Node Agent] Active on OpenWrt port ${AGENT_PORT} -> curl http://127.0.0.1:${AGENT_PORT}/metrics"
  exit 0
fi

# Standard Linux (Debian / Ubuntu / Alpine / Fedora / etc. with systemd)
INSTALL_DIR="/usr/local/bin"
mkdir -p "${INSTALL_DIR}"

if try_install_native_x86_64 "${INSTALL_DIR}/openwrt-node-agent"; then
  echo "[Node Agent] Installed zero-dependency native FTLC x86_64 binary (${INSTALL_DIR}/openwrt-node-agent)."
  EXEC_CMD="${INSTALL_DIR}/openwrt-node-agent --port ${AGENT_PORT}"
else
  echo "[Node Agent] Falling back to Python telemetry agent (${INSTALL_DIR}/armlogin-agent.py)."
  download_file "${BASE_URL}/armlogin-agent.py" "${INSTALL_DIR}/armlogin-agent.py"
  chmod +x "${INSTALL_DIR}/armlogin-agent.py"
  EXEC_CMD="/usr/bin/python3 ${INSTALL_DIR}/armlogin-agent.py"
fi

cat <<EOF > /etc/systemd/system/armlogin-agent.service
[Unit]
Description=OpenWrt Dashboard Node Telemetry Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=AGENT_PORT=${AGENT_PORT}
Environment=ARMLOGIN_AGENT_PORT=${AGENT_PORT}
ExecStart=${EXEC_CMD}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now armlogin-agent.service
echo "[Node Agent] Active on port ${AGENT_PORT} -> curl http://127.0.0.1:${AGENT_PORT}/metrics"
