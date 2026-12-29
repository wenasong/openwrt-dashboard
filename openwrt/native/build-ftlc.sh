#!/bin/sh
# Reproducible FTLC C23 build + Intel Atom C2358 (Silvermont) ISA safety audit script.
# Builds static x86_64 binaries into openwrt/native/bin/ and verifies 0 AVX/AVX2/AVX-512/FMA/BMI1/BMI2
# instructions in every executable PT_LOAD (R E) segment.

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
BIN_DIR="$SCRIPT_DIR/bin"
FTLC="${FTLC:-/home/wenas/.ftlc/bin/ftlc}"

if [ ! -x "$FTLC" ]; then
    if command -v ftlc >/dev/null 2>&1; then
        FTLC="$(command -v ftlc)"
    else
        echo "ERROR: ftlc binary not found (set FTLC=/path/to/ftlc)" >&2
        exit 1
    fi
fi

for tool in readelf objdump awk grep; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "ERROR: required tool '$tool' not found in PATH" >&2
        exit 1
    fi
done

mkdir -p "$BIN_DIR"

EXPLICIT_TARGETS=0
if [ "$#" -gt 0 ]; then
    TARGETS="$*"
    EXPLICIT_TARGETS=1
else
    TARGETS="dashboard-telemetry dashboard-probe node-agent dashboard-cgi dashboard-gpsd dashboard-discover"
fi

FTLC_VERSION="$("$FTLC" --version 2>&1 | head -n 1)"
echo "==> FTLC toolchain: $FTLC_VERSION"
echo "==> Flags: -O3 -march=x86-64 -mno-fma -mno-avx -Wall"

# Regex matching disallowed opcodes on Intel Atom C2358 (Silvermont):
# - AVX / AVX2 / AVX-512 / FMA: v* vector/FMA mnemonics (excluding rare system verr/verw)
# - BMI1 / BMI2: andn, bextr, blsi, blsmsk, blsr, bzhi, mulx, pdep, pext, rorx, sarx, shlx, shrx
DISALLOWED_RE='^[[:space:]]*[0-9a-f]+:[[:space:]]+([0-9a-f]{2}[[:space:]]+)+(v[a-z0-9]+|andn|bextr|blsi|blsmsk|blsr|bzhi|mulx|pdep|pext|rorx|sarx|shlx|shrx)([[:space:]]|$)'

audit_isa() {
    bin_path="$1"
    bin_name="$(basename "$bin_path")"
    seg_found=0
    total_hits=0

    # Extract every executable PT_LOAD (R E) segment Offset and FileSiz via readelf -lW
    segs="$(readelf -lW "$bin_path" | awk '$1 == "LOAD" && ($7 == "R" && $8 == "E" || index($0, " R E ") > 0) { print $2, $5 }')"
    if [ -z "$segs" ]; then
        echo "ERROR: No executable PT_LOAD (R E) segment found in $bin_name" >&2
        return 1
    fi

    OLD_IFS="$IFS"
    IFS='
'
    for seg in $segs; do
        IFS="$OLD_IFS"
        set -- $seg
        off_hex="$1"
        sz_hex="$2"
        start_dec=$((off_hex))
        size_dec=$((sz_hex))
        end_dec=$((start_dec + size_dec))
        seg_found=$((seg_found + 1))

        hits="$(objdump -D -b binary -m i386:x86-64 \
            --start-address="$start_dec" --stop-address="$end_dec" "$bin_path" \
            | grep -E "$DISALLOWED_RE" \
            | grep -Ev '\b(verr|verw)\b' || true)"

        if [ -n "$hits" ]; then
            hit_cnt="$(printf '%s\n' "$hits" | wc -l | tr -d ' ')"
            total_hits=$((total_hits + hit_cnt))
            echo "FAIL: $bin_name contains $hit_cnt disallowed AVX/FMA/BMI instruction(s) in PT_LOAD [$off_hex + $sz_hex]:" >&2
            printf '%s\n' "$hits" | head -n 20 >&2
        fi
    done
    IFS="$OLD_IFS"

    if [ "$seg_found" -eq 0 ] || [ "$total_hits" -gt 0 ]; then
        return 1
    fi

    echo "    [ISA OK] $bin_name: 0 AVX/FMA/BMI2 matches across $seg_found executable PT_LOAD segment(s)"
    return 0
}

BUILT_COUNT=0
for target in $TARGETS; do
    src="$SCRIPT_DIR/$target.c"
    out="$BIN_DIR/$target"
    if [ ! -f "$src" ]; then
        if [ "$EXPLICIT_TARGETS" -eq 1 ]; then
            echo "ERROR: source file not found: $src" >&2
            exit 1
        fi
        echo "==> Skipping $target ($target.c not present)"
        continue
    fi

    echo "==> Compiling $target.c -> bin/$target"
    "$FTLC" -O3 -march=x86-64 -mno-fma -mno-avx -Wall -o "$out" "$src"
    chmod +x "$out"
    sz="$(wc -c < "$out" | tr -d ' ')"
    echo "    [BUILT]  $target: $sz bytes"
    audit_isa "$out"
    BUILT_COUNT=$((BUILT_COUNT + 1))
done

if [ "$BUILT_COUNT" -eq 0 ]; then
    echo "ERROR: No FTLC targets were built." >&2
    exit 1
fi

echo "==> All $BUILT_COUNT FTLC build(s) and Atom C2358 ISA audits PASSED."
