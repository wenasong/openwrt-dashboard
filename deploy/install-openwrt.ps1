param(
    [Parameter(Position = 0)]
    [string]$Target = "root@192.168.1.1",
    [string]$IdentityFile = "",
    [switch]$SkipFtlc = $false
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir

$SshOpts = @("-o", "StrictHostKeyChecking=accept-new")
$ScpOpts = @("-O", "-o", "StrictHostKeyChecking=accept-new")
if ($IdentityFile -ne "") {
    $SshOpts += @("-i", $IdentityFile)
    $ScpOpts += @("-i", $IdentityFile)
}

Write-Host "1/4 Building OpenWrt Dashboard production bundle..." -ForegroundColor Cyan
Push-Location $RootDir
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

    Write-Host "    Pre-compressing static JS/CSS assets for uhttpd..." -ForegroundColor Gray
    Get-ChildItem -Path "dist\assets" -File | Where-Object { $_.Extension -in ".js", ".css" } | ForEach-Object {
        $srcPath = $_.FullName
        $gzPath = "$srcPath.gz"
        $inStream = [System.IO.File]::OpenRead($srcPath)
        $outStream = [System.IO.File]::Create($gzPath)
        $gzipStream = New-Object System.IO.Compression.GZipStream($outStream, [System.IO.Compression.CompressionLevel]::Optimal)
        try {
            $inStream.CopyTo($gzipStream)
        } finally {
            $gzipStream.Dispose()
            $outStream.Dispose()
            $inStream.Dispose()
        }
    }

    Write-Host "2/4 Checking Lua runtime & preparing directories on $Target..." -ForegroundColor Cyan
    $prepCmd = @'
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
'@ -replace "`r`n", "`n"
    & ssh @SshOpts $Target $prepCmd
    if ($LASTEXITCODE -ne 0) { throw "SSH preparation failed" }

    Write-Host "3/4 Uploading SPA bundle, API, backend services & modern LuCI menu..." -ForegroundColor Cyan
    & scp @ScpOpts -r "dist\*" "${Target}:/www/dashboard/"
    & scp @ScpOpts "openwrt\www\favicon.ico" "${Target}:/www/favicon.ico"
    & scp @ScpOpts "openwrt\agent\armlogin-agent.py" "openwrt\agent\armlogin-agent-openwrt.uc" "openwrt\agent\install-agent.sh" "${Target}:/www/dashboard/agent/"
    & scp @ScpOpts "openwrt\usr\sbin\dashboard-alert-monitor" "openwrt\usr\sbin\dashboard-client-control" "openwrt\usr\sbin\dashboard-schedule-runner" "openwrt\usr\sbin\dashboard-speedtest" "openwrt\usr\sbin\dashboard-updater" "${Target}:/usr/sbin/"
    & scp @ScpOpts "openwrt\etc\firewall.dashboard-clients" "${Target}:/etc/firewall.dashboard-clients"
    & scp @ScpOpts "openwrt\etc\init.d\dashboard-client-control" "openwrt\etc\init.d\dashboard-schedules" "${Target}:/etc/init.d/"
    & scp @ScpOpts "openwrt\usr\share\luci\menu.d\luci-app-dashboard.json" "${Target}:/usr/share/luci/menu.d/luci-app-dashboard.json"
    & scp @ScpOpts "openwrt\www\luci-static\resources\view\status\dashboard.js" "${Target}:/www/luci-static/resources/view/status/dashboard.js"

    & ssh @SshOpts $Target "[ -f /etc/dashboard/servers.json ]"
    if ($LASTEXITCODE -ne 0) {
        & scp @ScpOpts "openwrt\etc\dashboard\servers.json" "${Target}:/etc/dashboard/servers.json"
    }

    $TargetArch = (& ssh @SshOpts $Target "uname -m" | Select-Object -First 1).Trim()
    if (-not $SkipFtlc -and $TargetArch -eq "x86_64") {
        $hasWsl = $null -ne (Get-Command wsl -ErrorAction SilentlyContinue)
        $hasWslFtlc = $false
        if ($hasWsl) {
            & wsl -d kali-linux -- test -x /home/wenas/.ftlc/bin/ftlc 2>$null
            if ($LASTEXITCODE -eq 0) { $hasWslFtlc = $true }
        }
        if ($hasWslFtlc) {
            Write-Host "    Building & ISA-auditing FTLC C23 native accelerators (default on x86_64)..." -ForegroundColor Cyan
            $wslRoot = (& wsl -d kali-linux -- wslpath -a ($RootDir -replace '\\', '/') | Select-Object -First 1).Trim()
            & wsl -d kali-linux -- sh "$wslRoot/openwrt/native/build-ftlc.sh"
            if ($LASTEXITCODE -ne 0) { throw "FTLC native build / ISA audit failed (pass -SkipFtlc to deploy pure-Lua only)" }
        } else {
            Write-Host "    FTLC toolchain not detected in WSL kali-linux; skipping native build (pure-Lua fallback active)." -ForegroundColor Yellow
        }
    } elseif ($SkipFtlc) {
        Write-Host "    -SkipFtlc specified; skipping FTLC native build/upload." -ForegroundColor Gray
    } else {
        Write-Host "    Target arch is '$TargetArch' (non-x86_64); using pure-Lua runtime." -ForegroundColor Gray
    }

    $UseNativeCgi = (-not $SkipFtlc) -and ($TargetArch -eq "x86_64") -and (Test-Path "openwrt\native\bin\dashboard-cgi")
    if ($UseNativeCgi) {
        Write-Host "    Uploading FTLC x86_64 native CGI router: dashboard-cgi -> /www/cgi-bin/dashboard-api..." -ForegroundColor Gray
        & scp @ScpOpts "openwrt\www\cgi-bin\dashboard-api" "${Target}:/usr/sbin/dashboard-api-lua"
        & scp @ScpOpts "openwrt\native\bin\dashboard-cgi" "${Target}:/www/cgi-bin/dashboard-api"
    } else {
        & scp @ScpOpts "openwrt\www\cgi-bin\dashboard-api" "${Target}:/www/cgi-bin/dashboard-api"
    }

    if (-not $SkipFtlc -and $TargetArch -eq "x86_64") {
        if (Test-Path "openwrt\native\bin\dashboard-telemetry") {
            Write-Host "    Uploading FTLC x86_64 native accelerator: dashboard-telemetry..." -ForegroundColor Gray
            & scp @ScpOpts "openwrt\native\bin\dashboard-telemetry" "${Target}:/usr/sbin/dashboard-telemetry"
        }
        if (Test-Path "openwrt\native\bin\dashboard-probe") {
            Write-Host "    Uploading FTLC x86_64 native accelerator: dashboard-probe..." -ForegroundColor Gray
            & scp @ScpOpts "openwrt\native\bin\dashboard-probe" "${Target}:/usr/sbin/dashboard-probe"
        }
        if (Test-Path "openwrt\native\bin\dashboard-gpsd") {
            Write-Host "    Uploading FTLC x86_64 native GPS/NTP daemon: dashboard-gpsd..." -ForegroundColor Gray
            & scp @ScpOpts "openwrt\native\bin\dashboard-gpsd" "${Target}:/usr/sbin/dashboard-gpsd"
        }
        if (Test-Path "openwrt\etc\init.d\dashboard-gpsd") {
            & scp @ScpOpts "openwrt\etc\init.d\dashboard-gpsd" "${Target}:/etc/init.d/dashboard-gpsd"
        }
        if (Test-Path "openwrt\native\bin\dashboard-discover") {
            Write-Host "    Uploading FTLC x86_64 native LAN discovery daemon: dashboard-discover..." -ForegroundColor Gray
            & scp @ScpOpts "openwrt\native\bin\dashboard-discover" "${Target}:/usr/sbin/dashboard-discover"
        }
        if (Test-Path "openwrt\etc\init.d\dashboard-discover") {
            & scp @ScpOpts "openwrt\etc\init.d\dashboard-discover" "${Target}:/etc/init.d/dashboard-discover"
        }
    }
    if (-not $SkipFtlc -and (Test-Path "openwrt\native\bin\node-agent")) {
        Write-Host "    Uploading FTLC x86_64 mini-server agent: node-agent-x86_64..." -ForegroundColor Gray
        & scp @ScpOpts "openwrt\native\bin\node-agent" "${Target}:/www/dashboard/agent/node-agent-x86_64"
    }
    if (Test-Path "openwrt\etc\chrony\chrony.conf") {
        & ssh @SshOpts $Target "[ -d /etc/chrony ] && ! grep -q 'refclock SHM 0' /etc/chrony/chrony.conf 2>/dev/null"
        if ($LASTEXITCODE -eq 0) {
            & scp @ScpOpts "openwrt\etc\chrony\chrony.conf" "${Target}:/etc/chrony/chrony.conf"
        }
    }

    Write-Host "4/4 Setting permissions, configuring root / -> /dashboard/, persisting sysupgrade & reloading uhttpd/rpcd..." -ForegroundColor Cyan
    $remoteCmd = @'
chmod +x /www/cgi-bin/dashboard-api /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /www/dashboard/agent/install-agent.sh /www/dashboard/agent/armlogin-agent.py /www/dashboard/agent/armlogin-agent-openwrt.uc
for f in /usr/sbin/dashboard-api-lua /usr/sbin/dashboard-alert-monitor /usr/sbin/dashboard-client-control /usr/sbin/dashboard-schedule-runner /usr/sbin/dashboard-speedtest /usr/sbin/dashboard-updater /etc/firewall.dashboard-clients /etc/init.d/dashboard-client-control /etc/init.d/dashboard-schedules /etc/init.d/dashboard-gpsd /etc/init.d/dashboard-discover /etc/chrony/chrony.conf /www/dashboard/agent/install-agent.sh; do
  if [ -f "$f" ]; then
    sed -i 's/\r$//' "$f"
  fi
done
if [ -f /www/cgi-bin/dashboard-api ] && head -c 2 /www/cgi-bin/dashboard-api 2>/dev/null | grep -q '^#!'; then
  sed -i 's/\r$//' /www/cgi-bin/dashboard-api
fi
if [ -f /www/index.html ] && [ ! -f /www/index.html.luci.bak ] && ! grep -q '/dashboard/' /www/index.html 2>/dev/null; then
  cp /www/index.html /www/index.html.luci.bak
fi
cat > /www/index.html <<'EOF'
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
    <script>location.replace('/dashboard/' + location.search + location.hash);</script>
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
'@ -replace "`r`n", "`n"

    & ssh @SshOpts $Target $remoteCmd
    if ($LASTEXITCODE -ne 0) { throw "Remote activation failed" }

    $HostIp = ($Target -split "@")[-1]
    Write-Host ""
    Write-Host "Deployment complete!" -ForegroundColor Green
    Write-Host "  -> Standalone Dashboard       : http://${HostIp}/dashboard/"
    Write-Host "  -> OpenWrt LuCI Integration   : http://${HostIp}/cgi-bin/luci/admin/status/dashboard"
    Write-Host "  -> Live API Endpoint          : http://${HostIp}/cgi-bin/dashboard-api?action=overview"
} finally {
    Pop-Location
}
