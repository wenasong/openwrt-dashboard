#!/usr/bin/env bash
# Reproducible OpenWrt x86/64 SNAPSHOT Bootable USB Image Builder
# Targets:
#   - VeloCloud Edge 510 (Legacy BIOS MBR, ttyS1 115200n8, PIC 0x24 WDT off, M.2 LTE on)
#   - VeloCloud Edge 680 / 680N (Dell EMC VEP1485, UEFI GPT, ttyS0 115200n8, WDT 0x22 + CPLD 0x31 off, SFP+ TX on)
#
# Usage (from WSL / Linux):
#   bash firmware-builder/build-images.sh           # Build both Edge 510 & Edge 680
#   bash firmware-builder/build-images.sh edge510   # Build Edge 510 only
#   bash firmware-builder/build-images.sh edge680   # Build Edge 680 only

set -euo pipefail

TARGET_ARG="${1:-all}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="$SCRIPT_DIR/out"
IB_WORK_DIR="${IB_WORK_DIR:-$HOME/openwrt-ib}"
IB_URL="https://downloads.openwrt.org/snapshots/targets/x86/64/openwrt-imagebuilder-x86-64.Linux-x86_64.tar.zst"
IB_ARCHIVE="$IB_WORK_DIR/openwrt-imagebuilder-x86-64.Linux-x86_64.tar.zst"
IB_DIR="$IB_WORK_DIR/openwrt-imagebuilder-x86-64.Linux-x86_64"
ISMT_BLOB="$SCRIPT_DIR/blobs/i2c-ismt-6.18.68.ko"

die() {
	echo "ERROR: $*" >&2
	exit 1
}

# 1. Pre-flight check: verify SPA dist/ and all 5 FTLC 0.5.4 Atom-safe binaries
verify_inputs() {
	echo "==> Verifying SPA bundle and FTLC 0.5.4 Atom-safe binaries..."
	[ -f "$REPO_ROOT/dist/index.html" ] || die "Missing $REPO_ROOT/dist/index.html (run 'npm run build' first)"

	local bin_dir="$REPO_ROOT/openwrt/native/bin"
	local required_bins="dashboard-cgi dashboard-telemetry dashboard-probe dashboard-gpsd node-agent"
	for b in $required_bins; do
		[ -f "$bin_dir/$b" ] || die "Missing FTLC binary: $bin_dir/$b"
	done

	python3 - "$bin_dir" <<'PYEOF'
import os, re, subprocess, sys
bin_dir = sys.argv[1]
pat = re.compile(r'^\s*[0-9a-f]+:\s+([0-9a-f]{2}\s+)+(v[a-z0-9]+|andn|bextr|blsi|blsmsk|blsr|bzhi|mulx|pdep|pext|rorx|sarx|shlx|shrx)(\s|$)')
for name in ['dashboard-cgi', 'dashboard-telemetry', 'dashboard-probe', 'dashboard-gpsd', 'node-agent']:
    p = os.path.join(bin_dir, name)
    segs = subprocess.check_output(['readelf', '-lW', p], text=True)
    hits = 0
    for line in segs.splitlines():
        parts = line.split()
        if parts and parts[0] == 'LOAD' and ' R E ' in line:
            off, sz = int(parts[1], 16), int(parts[4], 16)
            out = subprocess.check_output(
                ['objdump', '-D', '-b', 'binary', '-m', 'i386:x86-64',
                 f'--start-address={off}', f'--stop-address={off + sz}', p],
                text=True,
            )
            for ol in out.splitlines():
                if pat.search(ol) and not re.search(r'\b(verr|verw)\b', ol):
                    hits += 1
    if hits != 0:
        sys.exit(f"FAIL: {name} has {hits} disallowed AVX/FMA/BMI instructions!")
    print(f"    [ISA OK] {name:20s} ({os.path.getsize(p):7d} B) — 0 AVX/FMA/BMI2")
PYEOF
}

# 2. Ensure OpenWrt x86/64 SNAPSHOT ImageBuilder is downloaded & extracted
ensure_imagebuilder() {
	mkdir -p "$IB_WORK_DIR"
	if [ ! -f "$IB_ARCHIVE" ]; then
		echo "==> Downloading OpenWrt x86/64 SNAPSHOT ImageBuilder..."
		curl -fSL -o "$IB_ARCHIVE" "$IB_URL"
	fi
	if [ ! -f "$IB_DIR/Makefile" ]; then
		echo "==> Extracting ImageBuilder into $IB_DIR..."
		rm -rf "$IB_DIR"
		if command -v zstd >/dev/null 2>&1; then
			tar --zstd -xf "$IB_ARCHIVE" -C "$IB_WORK_DIR"
		else
			python3 - "$IB_ARCHIVE" "$IB_WORK_DIR" <<'PYEOF'
import ctypes, subprocess, sys
archive, dest = sys.argv[1], sys.argv[2]
lib = ctypes.CDLL('libzstd.so.1')
class InBuf(ctypes.Structure):
    _fields_ = [('src', ctypes.c_void_p), ('size', ctypes.c_size_t), ('pos', ctypes.c_size_t)]
class OutBuf(ctypes.Structure):
    _fields_ = [('dst', ctypes.c_void_p), ('size', ctypes.c_size_t), ('pos', ctypes.c_size_t)]
lib.ZSTD_createDStream.restype = ctypes.c_void_p
lib.ZSTD_initDStream.argtypes = [ctypes.c_void_p]
lib.ZSTD_initDStream.restype = ctypes.c_size_t
lib.ZSTD_decompressStream.argtypes = [ctypes.c_void_p, ctypes.POINTER(OutBuf), ctypes.POINTER(InBuf)]
lib.ZSTD_decompressStream.restype = ctypes.c_size_t
lib.ZSTD_isError.argtypes = [ctypes.c_size_t]
lib.ZSTD_isError.restype = ctypes.c_uint
lib.ZSTD_freeDStream.argtypes = [ctypes.c_void_p]
ds = lib.ZSTD_createDStream()
lib.ZSTD_initDStream(ds)
out_sz = 1 << 20
out_arr = (ctypes.c_char * out_sz)()
proc = subprocess.Popen(['tar', '-xf', '-', '-C', dest], stdin=subprocess.PIPE)
with open(archive, 'rb') as f:
    while True:
        chunk = f.read(1 << 20)
        if not chunk:
            break
        ib = InBuf(ctypes.cast(ctypes.c_char_p(chunk), ctypes.c_void_p), len(chunk), 0)
        while ib.pos < ib.size:
            ob = OutBuf(ctypes.cast(out_arr, ctypes.c_void_p), out_sz, 0)
            ret = lib.ZSTD_decompressStream(ds, ctypes.byref(ob), ctypes.byref(ib))
            if lib.ZSTD_isError(ret):
                sys.exit(f'zstd error {ret}')
            if ob.pos > 0:
                proc.stdin.write(out_arr[:ob.pos])
proc.stdin.close()
rc = proc.wait()
lib.ZSTD_freeDStream(ds)
sys.exit(rc)
PYEOF
		fi
	fi

	# Sanitize PATH: strip Windows /mnt/* entries with spaces (which break GNU find -execdir in OpenWrt)
	export PATH="$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	mkdir -p "$IB_DIR/tmp"

	IB_REVISION="$(awk -F':=' '/^REVISION:=/{print $2; exit}' "$IB_DIR/include/version.mk")"
	IB_KVER_FULL="$(awk -F':=' '/^KERNEL_VERSION:=/{print $2; exit}' "$IB_DIR/include/version.mk")"
	IB_KVER="${IB_KVER_FULL%%~*}"
	echo "==> ImageBuilder ready: revision=${IB_REVISION}, kernel=${IB_KVER} (${IB_KVER_FULL})"
}

# Save & restore ImageBuilder .config and target/linux/x86/image/Makefile cleanly
backup_ib_files() {
	[ -f "$IB_DIR/.config.orig" ] || cp "$IB_DIR/.config" "$IB_DIR/.config.orig"
	[ -f "$IB_DIR/target/linux/x86/image/Makefile.orig" ] || \
		cp "$IB_DIR/target/linux/x86/image/Makefile" "$IB_DIR/target/linux/x86/image/Makefile.orig"
}

restore_ib_files() {
	if [ -f "$IB_DIR/.config.orig" ]; then
		cp "$IB_DIR/.config.orig" "$IB_DIR/.config"
	fi
	if [ -f "$IB_DIR/target/linux/x86/image/Makefile.orig" ]; then
		cp "$IB_DIR/target/linux/x86/image/Makefile.orig" "$IB_DIR/target/linux/x86/image/Makefile"
	fi
}
trap restore_ib_files EXIT INT TERM

# 3. Stage full Linux-permission overlay (common FTLC stack + files-common + board overlay + i2c-ismt.ko)
stage_overlay() {
	local board="$1"
	local stage_dir="$2"

	rm -rf "$stage_dir"
	mkdir -p \
		"$stage_dir/www/dashboard/agent" \
		"$stage_dir/www/cgi-bin" \
		"$stage_dir/www/luci-static/resources/view/status" \
		"$stage_dir/usr/sbin" \
		"$stage_dir/usr/share/luci/menu.d" \
		"$stage_dir/etc/dashboard" \
		"$stage_dir/etc/init.d" \
		"$stage_dir/etc/chrony" \
		"$stage_dir/etc/config" \
		"$stage_dir/etc/sysctl.d" \
		"$stage_dir/etc/uci-defaults" \
		"$stage_dir/etc/modules.d"

	# Built React SPA bundle (+ pre-compressed .js.gz / .css.gz for uhttpd)
	cp -r "$REPO_ROOT/dist/"* "$stage_dir/www/dashboard/"
	find "$stage_dir/www/dashboard/assets" -type f \( -name '*.js' -o -name '*.css' \) | while read -r asset; do
		[ -f "${asset}.gz" ] || gzip -9 -c "$asset" > "${asset}.gz"
	done

	# Favicon & LuCI integration
	cp "$REPO_ROOT/openwrt/www/favicon.ico" "$stage_dir/www/favicon.ico"
	cp "$REPO_ROOT/openwrt/usr/share/luci/menu.d/luci-app-dashboard.json" "$stage_dir/usr/share/luci/menu.d/luci-app-dashboard.json"
	cp "$REPO_ROOT/openwrt/www/luci-static/resources/view/status/dashboard.js" "$stage_dir/www/luci-static/resources/view/status/dashboard.js"

	# FTLC 0.5.4 native binaries (default on x86_64) + Lua fallback delegate
	cp "$REPO_ROOT/openwrt/native/bin/dashboard-cgi" "$stage_dir/www/cgi-bin/dashboard-api"
	cp "$REPO_ROOT/openwrt/www/cgi-bin/dashboard-api" "$stage_dir/usr/sbin/dashboard-api-lua"
	cp "$REPO_ROOT/openwrt/native/bin/dashboard-telemetry" "$stage_dir/usr/sbin/dashboard-telemetry"
	cp "$REPO_ROOT/openwrt/native/bin/dashboard-probe" "$stage_dir/usr/sbin/dashboard-probe"
	cp "$REPO_ROOT/openwrt/native/bin/dashboard-gpsd" "$stage_dir/usr/sbin/dashboard-gpsd"
	cp "$REPO_ROOT/openwrt/native/bin/node-agent" "$stage_dir/www/dashboard/agent/node-agent-x86_64"

	# Agent scripts & helper daemons
	cp "$REPO_ROOT/openwrt/agent/install-agent.sh" "$stage_dir/www/dashboard/agent/install-agent.sh"
	cp "$REPO_ROOT/openwrt/agent/armlogin-agent.py" "$stage_dir/www/dashboard/agent/armlogin-agent.py"
	cp "$REPO_ROOT/openwrt/agent/armlogin-agent-openwrt.uc" "$stage_dir/www/dashboard/agent/armlogin-agent-openwrt.uc"

	for sbin_file in dashboard-alert-monitor dashboard-client-control dashboard-schedule-runner dashboard-speedtest dashboard-updater; do
		cp "$REPO_ROOT/openwrt/usr/sbin/$sbin_file" "$stage_dir/usr/sbin/$sbin_file"
	done

	cp "$REPO_ROOT/openwrt/etc/firewall.dashboard-clients" "$stage_dir/etc/firewall.dashboard-clients"
	cp "$REPO_ROOT/openwrt/etc/dashboard/servers.json" "$stage_dir/etc/dashboard/servers.json"
	cp "$REPO_ROOT/openwrt/etc/init.d/dashboard-gpsd" "$stage_dir/etc/init.d/dashboard-gpsd"
	cp "$REPO_ROOT/openwrt/etc/init.d/dashboard-client-control" "$stage_dir/etc/init.d/dashboard-client-control"
	cp "$REPO_ROOT/openwrt/etc/init.d/dashboard-schedules" "$stage_dir/etc/init.d/dashboard-schedules"

	# Common firmware overlay (chrony.conf, mwan3, 99-flash-saver.conf, 99-edge-setup, sysupgrade.conf, edge-install-emmc)
	cp -r "$SCRIPT_DIR/files-common/"* "$stage_dir/"

	# Board-specific overlay (files-edge510 or files-edge680)
	cp -r "$SCRIPT_DIR/files-${board}/"* "$stage_dir/"

	# Bake i2c-ismt.ko if kernel vermagic matches ImageBuilder kernel
	if [ -f "$ISMT_BLOB" ]; then
		local ismt_ver
		ismt_ver="$(strings "$ISMT_BLOB" | awk -F'=' '/^vermagic=/{print $2; exit}' | awk '{print $1}')"
		if [ "$ismt_ver" = "$IB_KVER" ]; then
			mkdir -p "$stage_dir/lib/modules/$IB_KVER"
			cp "$ISMT_BLOB" "$stage_dir/lib/modules/$IB_KVER/i2c-ismt.ko"
			chmod 0644 "$stage_dir/lib/modules/$IB_KVER/i2c-ismt.ko"
			echo "    [KMOD OK] Baked /lib/modules/${IB_KVER}/i2c-ismt.ko (vermagic=${ismt_ver} exact match)"
		else
			echo "    [WARN] i2c-ismt.ko vermagic (${ismt_ver}) != ImageBuilder kernel (${IB_KVER}); skipping kmod bake!" >&2
			rm -f "$stage_dir/etc/modules.d/60-i2c-ismt"
		fi
	fi

	# Normalize line endings on all text/script configs & set exact POSIX permissions
	find "$stage_dir" -type d -exec chmod 0755 {} +
	find "$stage_dir" -type f -exec chmod 0644 {} +
	chmod 0755 \
		"$stage_dir/www/cgi-bin/dashboard-api" \
		"$stage_dir/usr/sbin/dashboard-api-lua" \
		"$stage_dir/usr/sbin/dashboard-telemetry" \
		"$stage_dir/usr/sbin/dashboard-probe" \
		"$stage_dir/usr/sbin/dashboard-gpsd" \
		"$stage_dir/usr/sbin/dashboard-alert-monitor" \
		"$stage_dir/usr/sbin/dashboard-client-control" \
		"$stage_dir/usr/sbin/dashboard-schedule-runner" \
		"$stage_dir/usr/sbin/dashboard-speedtest" \
		"$stage_dir/usr/sbin/dashboard-updater" \
		"$stage_dir/usr/sbin/edge-install-emmc" \
		"$stage_dir/www/dashboard/agent/node-agent-x86_64" \
		"$stage_dir/www/dashboard/agent/install-agent.sh" \
		"$stage_dir/www/dashboard/agent/armlogin-agent.py" \
		"$stage_dir/www/dashboard/agent/armlogin-agent-openwrt.uc" \
		"$stage_dir/etc/firewall.dashboard-clients" \
		"$stage_dir/etc/init.d/dashboard-gpsd" \
		"$stage_dir/etc/init.d/dashboard-client-control" \
		"$stage_dir/etc/init.d/dashboard-schedules" \
		"$stage_dir/etc/uci-defaults/"*
}

# 4. Patch ImageBuilder .config + GRUB serial unit for the requested board
configure_ib_board() {
	local serial_dev="$1"
	local serial_unit="$2"
	local boot_mode="$3"  # "bios" or "efi"

	restore_ib_files
	python3 - "$IB_DIR/.config" "$IB_DIR/target/linux/x86/image/Makefile" "$serial_dev" "$serial_unit" "$boot_mode" <<'PYEOF'
import re, sys
cfg_path, mk_path, serial_dev, serial_unit, boot_mode = sys.argv[1:6]

cfg = open(cfg_path, 'r').read()
def set_cfg(text, key, val):
    if val is None:
        repl = f'# {key} is not set'
    else:
        repl = f'{key}={val}'
    pat = re.compile(rf'^(# )?{re.escape(key)}(=.*| is not set)$', re.M)
    if pat.search(text):
        return pat.sub(repl, text, count=1)
    return text + '\n' + repl + '\n'

cfg = set_cfg(cfg, 'CONFIG_TARGET_ROOTFS_PARTSIZE', '256')
cfg = set_cfg(cfg, 'CONFIG_TARGET_ROOTFS_SQUASHFS', 'y')
cfg = set_cfg(cfg, 'CONFIG_TARGET_ROOTFS_EXT4FS', None)
cfg = set_cfg(cfg, 'CONFIG_TARGET_ROOTFS_TARGZ', None)
cfg = set_cfg(cfg, 'CONFIG_TARGET_SERIAL', f'"{serial_dev}"')
cfg = set_cfg(cfg, 'CONFIG_GRUB_BOOTOPTS', '"acpi_enforce_resources=lax"')
cfg = set_cfg(cfg, 'CONFIG_GRUB_BAUDRATE', '115200')
cfg = set_cfg(cfg, 'CONFIG_GRUB_TIMEOUT', '"5"')

if boot_mode == 'bios':
    cfg = set_cfg(cfg, 'CONFIG_GRUB_IMAGES', 'y')
    cfg = set_cfg(cfg, 'CONFIG_GRUB_EFI_IMAGES', None)
elif boot_mode == 'efi':
    cfg = set_cfg(cfg, 'CONFIG_GRUB_IMAGES', None)
    cfg = set_cfg(cfg, 'CONFIG_GRUB_EFI_IMAGES', 'y')
else:
    sys.exit(f'Unknown boot_mode: {boot_mode}')

open(cfg_path, 'w').write(cfg)

mk = open(mk_path, 'r').read()
mk_new, count = re.subn(r'serial --unit=[0-9]+', f'serial --unit={serial_unit}', mk)
if count == 0:
    sys.exit('Failed to patch GRUB serial --unit in target/linux/x86/image/Makefile')
open(mk_path, 'w').write(mk_new)
PYEOF
}

COMMON_PACKAGES="luci luci-lib-nixio luci-app-attendedsysupgrade owut \
lua lua-cjson libubus-lua \
mwan3 luci-app-mwan3 \
irqbalance luci-app-irqbalance \
chrony curl \
kmod-igb kmod-i2c-i801 i2c-tools kmod-hwmon-coretemp \
ethtool lsblk blkid parted sfdisk sgdisk losetup resize2fs e2fsprogs f2fs-tools fstrim \
usbutils pciutils kmod-fs-vfat kmod-nls-utf8 \
kmod-usb-storage kmod-usb-storage-uas kmod-usb3"

EDGE510_PACKAGES="$COMMON_PACKAGES \
kmod-mt7921e kmod-mt7922-firmware kmod-mt7925e kmod-mt7925-firmware wpad-mbedtls \
travelmate luci-app-travelmate \
modemmanager luci-proto-modemmanager \
kmod-usb-net-qmi-wwan kmod-usb-net-cdc-mbim kmod-usb-wdm \
kmod-usb-serial-option kmod-usb-serial-qualcomm usb-modeswitch libqmi qmi-utils"

EDGE680_PACKAGES="$COMMON_PACKAGES \
kmod-ixgbe kmod-sfp kmod-mmc kmod-sdhci mmc-utils kmod-ata-ahci kmod-nvme"

build_board() {
	local board="$1"
	local serial_dev="$2"
	local serial_unit="$3"
	local boot_mode="$4"
	local pkgs="$5"
	local out_name="$6"

	local stage_dir="/tmp/edge-stage-${board}"
	local bin_out="/tmp/edge-bin-${board}"
	rm -rf "$bin_out"
	mkdir -p "$bin_out" "$OUT_DIR"

	echo ""
	echo "====================================================================="
	echo " Building ${board} (${boot_mode^^}, ${serial_dev} unit=${serial_unit}) -> ${out_name}"
	echo "====================================================================="

	stage_overlay "$board" "$stage_dir"
	configure_ib_board "$serial_dev" "$serial_unit" "$boot_mode"

	make -C "$IB_DIR" image \
		PROFILE="generic" \
		PACKAGES="$pkgs" \
		FILES="$stage_dir" \
		BIN_DIR="$bin_out" \
		ROOTFS_PARTSIZE="256"

	local built_img=""
	if [ "$boot_mode" = "bios" ]; then
		built_img="$(find "$bin_out" -maxdepth 1 -name '*-generic-squashfs-combined.img.gz' | head -n 1)"
	else
		built_img="$(find "$bin_out" -maxdepth 1 -name '*-generic-squashfs-combined-efi.img.gz' | head -n 1)"
	fi
	[ -n "$built_img" ] && [ -f "$built_img" ] || die "Built image not found in $bin_out"

	cp -f "$built_img" "$OUT_DIR/$out_name"
	rm -rf "$stage_dir" "$bin_out"
	echo "    [DONE] $OUT_DIR/$out_name ($(du -h "$OUT_DIR/$out_name" | awk '{print $1}'))"
}

verify_inputs
ensure_imagebuilder
backup_ib_files

case "$TARGET_ARG" in
	all)
		build_board "edge510" "ttyS1" "1" "bios" "$EDGE510_PACKAGES" "openwrt-velocloud-edge510-x86-64-usb-combined.img.gz"
		build_board "edge680" "ttyS0" "0" "efi"  "$EDGE680_PACKAGES" "openwrt-velocloud-edge680-x86-64-usb-combined-efi.img.gz"
		;;
	edge510)
		build_board "edge510" "ttyS1" "1" "bios" "$EDGE510_PACKAGES" "openwrt-velocloud-edge510-x86-64-usb-combined.img.gz"
		;;
	edge680)
		build_board "edge680" "ttyS0" "0" "efi"  "$EDGE680_PACKAGES" "openwrt-velocloud-edge680-x86-64-usb-combined-efi.img.gz"
		;;
	*)
		die "Unknown target '$TARGET_ARG' (use: all | edge510 | edge680)"
		;;
esac

restore_ib_files

echo ""
echo "==> Generating SHA256SUMS in $OUT_DIR ..."
(
	cd "$OUT_DIR"
	sha256sum openwrt-velocloud-*.img.gz > SHA256SUMS
	cat SHA256SUMS
)
