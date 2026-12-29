/*
 * dashboard-telemetry.c — Zero-fork C23 native telemetry collector for OpenWrt Dashboard
 *
 * Compiled with FTLC (-O3 -march=x86-64 -mno-fma -mno-avx) for Atom C2358 / x86_64.
 * Pure integer arithmetic (no libm calls, no AVX/FMA/BMI2 instructions).
 * Reads procfs/sysfs directly via Linux syscalls and emits a single compact JSON object
 * matching openwrt/www/cgi-bin/dashboard-api's exact field names, rounding, and semantics.
 */

#define _GNU_SOURCE
#define _POSIX_C_SOURCE 200809L

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/types.h>
#include <sys/utsname.h>
#include <time.h>
#include <unistd.h>

#ifndef AF_NETLINK
#define AF_NETLINK 16
#endif
#ifndef NETLINK_ROUTE
#define NETLINK_ROUTE 0
#endif

#define CPU_STATE_FILE      "/tmp/dashboard-cpu.json"
#define NET_STATE_FILE      "/tmp/dashboard-net.json"
#define PROC_CPU_STATE_FILE "/tmp/dashboard-proc-cpu.json"
#define PORT_STATE_FILE     "/etc/dashboard/port-state.json"

/* ---------------- Growable Output Buffer ---------------- */

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} Buf;

static void buf_init(Buf *b, size_t initial_cap) {
    b->data = (char *)malloc(initial_cap);
    if (!b->data) _exit(1);
    b->len = 0;
    b->cap = initial_cap;
    b->data[0] = '\0';
}

static void buf_reserve(Buf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return;
    size_t ncap = b->cap ? b->cap * 2 : 4096;
    while (ncap < b->len + extra + 1) ncap *= 2;
    char *nd = (char *)realloc(b->data, ncap);
    if (!nd) _exit(1);
    b->data = nd;
    b->cap = ncap;
}

static void buf_putc(Buf *b, char c) {
    buf_reserve(b, 1);
    b->data[b->len++] = c;
    b->data[b->len] = '\0';
}

static void buf_puts(Buf *b, const char *s) {
    size_t n = strlen(s);
    buf_reserve(b, n);
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void buf_putn(Buf *b, const char *s, size_t n) {
    buf_reserve(b, n);
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void buf_put_u64(Buf *b, uint64_t v) {
    char tmp[32];
    int n = snprintf(tmp, sizeof(tmp), "%llu", (unsigned long long)v);
    if (n > 0) buf_putn(b, tmp, (size_t)n);
}

static void buf_put_i64(Buf *b, int64_t v) {
    char tmp[32];
    int n = snprintf(tmp, sizeof(tmp), "%lld", (long long)v);
    if (n > 0) buf_putn(b, tmp, (size_t)n);
}

/* Format fixed-point integer scaled by 10, 100, or 1000, trimming trailing frac zeros */
static void buf_put_fixed(Buf *b, uint64_t scaled, uint64_t scale) {
    uint64_t ip = scaled / scale;
    uint64_t fp = scaled % scale;
    buf_put_u64(b, ip);
    if (fp == 0) return;

    char fbuf[8];
    int width = (scale == 10) ? 1 : (scale == 100) ? 2 : 3;
    for (int i = width - 1; i >= 0; i--) {
        fbuf[i] = (char)('0' + (fp % 10));
        fp /= 10;
    }
    while (width > 0 && fbuf[width - 1] == '0') width--;
    if (width > 0) {
        buf_putc(b, '.');
        buf_putn(b, fbuf, (size_t)width);
    }
}

static void buf_put_json_str(Buf *b, const char *s) {
    buf_putc(b, '"');
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
            unsigned char c = *p;
            switch (c) {
                case '"':  buf_puts(b, "\\\""); break;
                case '\\': buf_puts(b, "\\\\"); break;
                case '\b': buf_puts(b, "\\b"); break;
                case '\f': buf_puts(b, "\\f"); break;
                case '\n': buf_puts(b, "\\n"); break;
                case '\r': buf_puts(b, "\\r"); break;
                case '\t': buf_puts(b, "\\t"); break;
                default:
                    if (c < 0x20) {
                        char esc[8];
                        snprintf(esc, sizeof(esc), "\\u%04x", (unsigned)c);
                        buf_puts(b, esc);
                    } else {
                        buf_putc(b, (char)c);
                    }
                    break;
            }
        }
    }
    buf_putc(b, '"');
}

/* ---------------- Low-Level Syscall File Helpers ---------------- */

static ssize_t read_file_buf(const char *path, char *out, size_t max_len) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    size_t total = 0;
    while (total + 1 < max_len) {
        ssize_t r = read(fd, out + total, max_len - 1 - total);
        if (r < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return -1;
        }
        if (r == 0) break;
        total += (size_t)r;
    }
    close(fd);
    out[total] = '\0';
    return (ssize_t)total;
}

static char *read_file_alloc(const char *path, size_t max_bytes, size_t *out_len) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    size_t cap = 4096;
    char *buf = (char *)malloc(cap);
    if (!buf) { close(fd); return NULL; }
    size_t total = 0;
    for (;;) {
        if (total + 1 >= cap) {
            if (cap >= max_bytes) break;
            size_t ncap = cap * 2;
            if (ncap > max_bytes) ncap = max_bytes;
            char *nb = (char *)realloc(buf, ncap);
            if (!nb) { free(buf); close(fd); return NULL; }
            buf = nb;
            cap = ncap;
        }
        ssize_t r = read(fd, buf + total, cap - 1 - total);
        if (r < 0) {
            if (errno == EINTR) continue;
            free(buf);
            close(fd);
            return NULL;
        }
        if (r == 0) break;
        total += (size_t)r;
    }
    close(fd);
    buf[total] = '\0';
    if (out_len) *out_len = total;
    return buf;
}

static bool write_all_fd(int fd, const char *data, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t w = write(fd, data + off, len - off);
        if (w < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        off += (size_t)w;
    }
    return true;
}

static bool write_file_atomic(const char *path, const char *data, size_t len) {
    char tmp[256];
    snprintf(tmp, sizeof(tmp), "%s.tmp.%ld", path, (long)getpid());
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd >= 0) {
        bool ok = write_all_fd(fd, data, len);
        close(fd);
        if (ok && rename(tmp, path) == 0) {
            return true;
        }
        unlink(tmp);
    }
    int dfd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (dfd < 0) return false;
    bool ok = write_all_fd(dfd, data, len);
    close(dfd);
    return ok;
}

static char *trim_inplace(char *s) {
    if (!s) return s;
    while (*s && isspace((unsigned char)*s)) s++;
    size_t n = strlen(s);
    while (n > 0 && isspace((unsigned char)s[n - 1])) {
        s[--n] = '\0';
    }
    return s;
}

static bool parse_u64_str(const char *s, uint64_t *out) {
    if (!s) return false;
    while (*s && isspace((unsigned char)*s)) s++;
    if (!isdigit((unsigned char)*s)) return false;
    uint64_t v = 0;
    while (isdigit((unsigned char)*s)) {
        v = v * 10ULL + (uint64_t)(*s - '0');
        s++;
    }
    *out = v;
    return true;
}

static bool parse_i64_str(const char *s, int64_t *out) {
    if (!s) return false;
    while (*s && isspace((unsigned char)*s)) s++;
    bool neg = false;
    if (*s == '-') { neg = true; s++; }
    else if (*s == '+') { s++; }
    if (!isdigit((unsigned char)*s)) return false;
    uint64_t v = 0;
    while (isdigit((unsigned char)*s)) {
        v = v * 10ULL + (uint64_t)(*s - '0');
        s++;
    }
    *out = neg ? -(int64_t)v : (int64_t)v;
    return true;
}

/* Parse non-negative decimal string into scaled fixed-point integer (scale = 10, 100, or 1000) */
static uint64_t parse_fixed_u64(const char *s, int decimals) {
    while (*s && isspace((unsigned char)*s)) s++;
    uint64_t ip = 0;
    while (isdigit((unsigned char)*s)) {
        ip = ip * 10ULL + (uint64_t)(*s - '0');
        s++;
    }
    uint64_t scale = 1;
    for (int i = 0; i < decimals; i++) scale *= 10ULL;
    uint64_t fp = 0;
    int got = 0;
    bool round_up = false;
    if (*s == '.') {
        s++;
        while (isdigit((unsigned char)*s)) {
            if (got < decimals) {
                fp = fp * 10ULL + (uint64_t)(*s - '0');
                got++;
            } else if (got == decimals) {
                if (*s >= '5') round_up = true;
                got++;
            }
            s++;
        }
    }
    while (got < decimals) {
        fp *= 10ULL;
        got++;
    }
    uint64_t total = ip * scale + fp;
    if (round_up) total++;
    return total;
}

/* Lightweight JSON helpers for reading our own /tmp state files in arbitrary key order */
static const char *json_skip_ws(const char *p) {
    while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    return p;
}

static bool json_parse_string_tok(const char **pp, char *out, size_t out_sz) {
    const char *p = json_skip_ws(*pp);
    if (*p != '"') return false;
    p++;
    size_t len = 0;
    while (*p && *p != '"') {
        char c = *p++;
        if (c == '\\' && *p) {
            c = *p++;
        }
        if (out && len + 1 < out_sz) out[len++] = c;
    }
    if (*p != '"') return false;
    p++;
    if (out && out_sz > 0) out[len] = '\0';
    *pp = p;
    return true;
}

static void json_skip_value(const char **pp) {
    const char *p = json_skip_ws(*pp);
    if (*p == '"') {
        json_parse_string_tok(&p, NULL, 0);
        *pp = p;
        return;
    }
    if (*p == '{' || *p == '[') {
        char open_c = *p, close_c = (*p == '{') ? '}' : ']';
        int depth = 0;
        bool in_str = false;
        while (*p) {
            if (in_str) {
                if (*p == '\\' && p[1]) { p += 2; continue; }
                if (*p == '"') in_str = false;
            } else {
                if (*p == '"') in_str = true;
                else if (*p == open_c) depth++;
                else if (*p == close_c) {
                    depth--;
                    if (depth == 0) { p++; break; }
                }
            }
            p++;
        }
        *pp = p;
        return;
    }
    while (*p && *p != ',' && *p != '}' && *p != ']' && !isspace((unsigned char)*p)) p++;
    *pp = p;
}

static bool json_parse_u64_val(const char **pp, uint64_t *out) {
    const char *p = json_skip_ws(*pp);
    if (*p == '-') {
        /* Negative number -> skip and return 0 */
        json_skip_value(pp);
        *out = 0;
        return false;
    }
    if (!isdigit((unsigned char)*p)) return false;
    uint64_t v = 0;
    while (isdigit((unsigned char)*p)) {
        v = v * 10ULL + (uint64_t)(*p - '0');
        p++;
    }
    /* Skip fractional/exponent part if present */
    if (*p == '.') {
        p++;
        while (isdigit((unsigned char)*p)) p++;
    }
    if (*p == 'e' || *p == 'E') {
        p++;
        if (*p == '+' || *p == '-') p++;
        while (isdigit((unsigned char)*p)) p++;
    }
    *out = v;
    *pp = p;
    return true;
}

/* ---------------- 1. CPU & System Telemetry ---------------- */

typedef struct {
    int cpu_usage_percent;
    char cpu_model[192];
    char cpu_arch[64];
    int cpu_physical_cores;
    int cpu_threads;
    int cpu_freq_mhz;
    const char *features[24];
    int feature_count;
    uint64_t load100[3];
    uint64_t uptime_sec;
    uint64_t total_jiffies_all;
} CpuInfo;

static bool read_proc_stat_line(uint64_t *total_7, uint64_t *idle_all, uint64_t *total_all) {
    char buf[1024];
    if (read_file_buf("/proc/stat", buf, sizeof(buf)) <= 0) return false;
    char *nl = strchr(buf, '\n');
    if (nl) *nl = '\0';

    uint64_t nums[16];
    int count = 0;
    const char *p = buf;
    while (*p && count < 16) {
        if (isdigit((unsigned char)*p)) {
            uint64_t v = 0;
            while (isdigit((unsigned char)*p)) {
                v = v * 10ULL + (uint64_t)(*p - '0');
                p++;
            }
            nums[count++] = v;
        } else {
            p++;
        }
    }
    if (count < 4) return false;

    uint64_t sum7 = 0;
    int lim7 = count < 7 ? count : 7;
    for (int i = 0; i < lim7; i++) sum7 += nums[i];
    uint64_t sum_all = 0;
    for (int i = 0; i < count; i++) sum_all += nums[i];

    *total_7 = sum7;
    *idle_all = nums[3] + (count >= 5 ? nums[4] : 0);
    *total_all = sum_all;
    return true;
}

static int compute_cpu_percent(uint64_t *out_total_all) {
    uint64_t total = 0, idle_all = 0, total_all = 0;
    if (!read_proc_stat_line(&total, &idle_all, &total_all)) {
        if (out_total_all) *out_total_all = 0;
        return 0;
    }
    if (out_total_all) *out_total_all = total_all;

    bool has_total = false, has_idle = false, has_last = false;
    uint64_t prev_total = 0, prev_idle = 0, prev_last = 0;

    char state_buf[512];
    if (read_file_buf(CPU_STATE_FILE, state_buf, sizeof(state_buf)) > 0) {
        const char *p = json_skip_ws(state_buf);
        if (*p == '{') {
            p++;
            while (*p) {
                p = json_skip_ws(p);
                if (*p == '}' || !*p) break;
                char key[32];
                if (!json_parse_string_tok(&p, key, sizeof(key))) break;
                p = json_skip_ws(p);
                if (*p != ':') break;
                p++;
                uint64_t val = 0;
                if (strcmp(key, "total") == 0 && json_parse_u64_val(&p, &val)) {
                    prev_total = val; has_total = true;
                } else if (strcmp(key, "idle") == 0 && json_parse_u64_val(&p, &val)) {
                    prev_idle = val; has_idle = true;
                } else if (strcmp(key, "last_pct") == 0 && json_parse_u64_val(&p, &val)) {
                    prev_last = val; has_last = true;
                } else {
                    json_skip_value(&p);
                }
                p = json_skip_ws(p);
                if (*p == ',') p++;
            }
        }
    }

    int pct = 0;
    if (!has_total || total <= prev_total) {
        pct = has_last ? (int)prev_last : 0;
    } else {
        uint64_t diff_total = total - prev_total;
        uint64_t p_idle = has_idle ? prev_idle : 0;
        int64_t diff_idle = (int64_t)idle_all - (int64_t)p_idle;
        int64_t busy = (int64_t)diff_total - diff_idle;
        if (busy <= 0) {
            pct = 0;
        } else if ((uint64_t)busy >= diff_total) {
            pct = 100;
        } else {
            pct = (int)(((uint64_t)busy * 200ULL + diff_total) / (2ULL * diff_total));
            if (pct < 0) pct = 0;
            if (pct > 100) pct = 100;
        }
    }

    char out_state[160];
    int n = snprintf(out_state, sizeof(out_state),
                     "{\"total\":%llu,\"idle\":%llu,\"last_pct\":%d}",
                     (unsigned long long)total, (unsigned long long)idle_all, pct);
    if (n > 0) write_file_atomic(CPU_STATE_FILE, out_state, (size_t)n);
    return pct;
}

static void clean_cpu_model(const char *raw, char *dst, size_t dst_sz) {
    /* Replicates Lua: gsub("(R)", ""):gsub("(TM)", ""):gsub("%s+CPU%s+", " "):gsub("%s+", " ") + trim */
    char tmp[256];
    size_t ti = 0;
    for (const char *p = raw; *p && ti + 1 < sizeof(tmp); ) {
        if (strncmp(p, "(R)", 3) == 0) { p += 3; continue; }
        if (strncmp(p, "(TM)", 4) == 0) { p += 4; continue; }
        tmp[ti++] = *p++;
    }
    tmp[ti] = '\0';

    /* Collapse spaces and drop standalone " CPU " */
    char tmp2[256];
    size_t t2 = 0;
    const char *p = tmp;
    while (*p && isspace((unsigned char)*p)) p++;
    while (*p && t2 + 1 < sizeof(tmp2)) {
        if (isspace((unsigned char)*p)) {
            const char *q = p;
            while (*q && isspace((unsigned char)*q)) q++;
            if (strncmp(q, "CPU", 3) == 0 && (q[3] == '\0' || isspace((unsigned char)q[3]))) {
                const char *after = q + 3;
                if (*after && isspace((unsigned char)*after)) {
                    while (*after && isspace((unsigned char)*after)) after++;
                    if (*after && t2 > 0 && tmp2[t2 - 1] != ' ') tmp2[t2++] = ' ';
                    p = after;
                    continue;
                }
            }
            if (*q && t2 > 0 && tmp2[t2 - 1] != ' ') tmp2[t2++] = ' ';
            p = q;
        } else {
            tmp2[t2++] = *p++;
        }
    }
    while (t2 > 0 && tmp2[t2 - 1] == ' ') t2--;
    tmp2[t2] = '\0';

    snprintf(dst, dst_sz, "%s", tmp2);
}

static bool flags_has_tok(const char *lower_flags, const char *tok) {
    size_t tlen = strlen(tok);
    const char *p = lower_flags;
    while ((p = strstr(p, tok)) != NULL) {
        bool left_ok = (p == lower_flags) || (p[-1] == ' ' || p[-1] == '\t');
        bool right_ok = (p[tlen] == '\0' || p[tlen] == ' ' || p[tlen] == '\t');
        if (left_ok && right_ok) return true;
        p += tlen;
    }
    return false;
}

static void add_unique_pair(int64_t pairs[][2], int *count, int max_pairs, int64_t a, int64_t b) {
    for (int i = 0; i < *count; i++) {
        if (pairs[i][0] == a && pairs[i][1] == b) return;
    }
    if (*count < max_pairs) {
        pairs[*count][0] = a;
        pairs[*count][1] = b;
        (*count)++;
    }
}

static bool match_key_colon(const char *line, const char *key, const char **val_out) {
    size_t klen = strlen(key);
    if (strncmp(line, key, klen) != 0) return false;
    const char *p = line + klen;
    while (*p == ' ' || *p == '\t') p++;
    if (*p != ':') return false;
    p++;
    while (*p == ' ' || *p == '\t') p++;
    *val_out = p;
    return true;
}

static void collect_cpu_info(CpuInfo *ci) {
    memset(ci, 0, sizeof(*ci));

    struct utsname uts;
    if (uname(&uts) == 0) {
        snprintf(ci->cpu_arch, sizeof(ci->cpu_arch), "%s", uts.machine);
    } else {
        snprintf(ci->cpu_arch, sizeof(ci->cpu_arch), "x86_64");
    }

    ci->cpu_usage_percent = compute_cpu_percent(&ci->total_jiffies_all);

    size_t cpuinfo_len = 0;
    char *raw = read_file_alloc("/proc/cpuinfo", 262144, &cpuinfo_len);

    int threads = 0;
    int64_t core_pairs[256][2];
    int phys_count = 0;
    int64_t cur_phys = -1, cur_core = -1;
    int cpu_cores_fallback = 0;

    char model_name[256] = "";
    char hw_name[256] = "";
    char sys_type[256] = "";
    int info_mhz = 0;
    char x86_flags[2048] = "";
    char arm_flags[2048] = "";

    if (raw) {
        char *p = raw;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) {
                *nl = '\0';
                p = nl + 1;
            } else {
                p += strlen(p);
            }
            size_t l = strlen(line);
            if (l > 0 && line[l - 1] == '\r') line[--l] = '\0';

            const char *val = NULL;
            if (match_key_colon(line, "processor", &val)) {
                if (cur_phys >= 0 && cur_core >= 0) {
                    add_unique_pair(core_pairs, &phys_count, 256, cur_phys, cur_core);
                }
                threads++;
                cur_phys = -1;
                cur_core = -1;
            } else if (match_key_colon(line, "physical id", &val)) {
                int64_t v = 0;
                if (parse_i64_str(val, &v)) cur_phys = v;
            } else if (match_key_colon(line, "core id", &val)) {
                int64_t v = 0;
                if (parse_i64_str(val, &v)) cur_core = v;
            } else if (cpu_cores_fallback == 0 && match_key_colon(line, "cpu cores", &val)) {
                uint64_t v = 0;
                if (parse_u64_str(val, &v) && v > 0) cpu_cores_fallback = (int)v;
            } else if (!model_name[0] && match_key_colon(line, "model name", &val)) {
                snprintf(model_name, sizeof(model_name), "%s", val);
            } else if (!hw_name[0] && match_key_colon(line, "Hardware", &val)) {
                snprintf(hw_name, sizeof(hw_name), "%s", val);
            } else if (!sys_type[0] && match_key_colon(line, "system type", &val)) {
                snprintf(sys_type, sizeof(sys_type), "%s", val);
            } else if (info_mhz == 0 && match_key_colon(line, "cpu MHz", &val)) {
                /* Round to nearest integer without libm */
                uint64_t tenths = parse_fixed_u64(val, 1);
                info_mhz = (int)((tenths + 5ULL) / 10ULL);
            } else if (!x86_flags[0] && match_key_colon(line, "flags", &val)) {
                snprintf(x86_flags, sizeof(x86_flags), "%s", val);
            } else if (!arm_flags[0] && match_key_colon(line, "Features", &val)) {
                snprintf(arm_flags, sizeof(arm_flags), "%s", val);
            }
        }
        if (cur_phys >= 0 && cur_core >= 0) {
            add_unique_pair(core_pairs, &phys_count, 256, cur_phys, cur_core);
        }
        free(raw);
    }

    if (threads <= 0) threads = 2;
    if (phys_count <= 0) {
        if (cpu_cores_fallback > 0) {
            phys_count = cpu_cores_fallback;
        } else {
            int64_t sys_pairs[256][2];
            int sys_cnt = 0;
            for (int i = 0; i < threads && i < 256; i++) {
                char p1[128], p2[128], b1[32], b2[32];
                snprintf(p1, sizeof(p1), "/sys/devices/system/cpu/cpu%d/topology/physical_package_id", i);
                snprintf(p2, sizeof(p2), "/sys/devices/system/cpu/cpu%d/topology/core_id", i);
                if (read_file_buf(p1, b1, sizeof(b1)) > 0 && read_file_buf(p2, b2, sizeof(b2)) > 0) {
                    int64_t pkg = 0, cid = 0;
                    if (parse_i64_str(b1, &pkg) && parse_i64_str(b2, &cid)) {
                        add_unique_pair(sys_pairs, &sys_cnt, 256, pkg, cid);
                    }
                }
            }
            phys_count = sys_cnt > 0 ? sys_cnt : threads;
        }
    }

    ci->cpu_physical_cores = phys_count;
    ci->cpu_threads = threads;

    const char *raw_model = model_name[0] ? model_name : (hw_name[0] ? hw_name : sys_type);
    if (raw_model[0]) {
        clean_cpu_model(raw_model, ci->cpu_model, sizeof(ci->cpu_model));
    }

    /* Frequency: cpufreq scaling_cur_freq / 1000 or cpuinfo cpu MHz */
    char freq_buf[64];
    uint64_t cur_khz = 0;
    if (read_file_buf("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq", freq_buf, sizeof(freq_buf)) > 0 &&
        parse_u64_str(freq_buf, &cur_khz) && cur_khz > 0) {
        ci->cpu_freq_mhz = (int)((cur_khz + 500ULL) / 1000ULL);
    } else {
        ci->cpu_freq_mhz = info_mhz;
    }

    /* Curated ISA features */
    if (x86_flags[0]) {
        for (char *c = x86_flags; *c; c++) *c = (char)tolower((unsigned char)*c);
        if (flags_has_tok(x86_flags, "lm"))        ci->features[ci->feature_count++] = "x86-64";
        if (flags_has_tok(x86_flags, "aes"))       ci->features[ci->feature_count++] = "AES-NI";
        if (flags_has_tok(x86_flags, "avx512f"))   ci->features[ci->feature_count++] = "AVX-512";
        if (flags_has_tok(x86_flags, "avx2"))      ci->features[ci->feature_count++] = "AVX2";
        if (flags_has_tok(x86_flags, "avx"))       ci->features[ci->feature_count++] = "AVX";
        if (flags_has_tok(x86_flags, "fma"))       ci->features[ci->feature_count++] = "FMA";
        if (flags_has_tok(x86_flags, "sse4_2"))    ci->features[ci->feature_count++] = "SSE4.2";
        else if (flags_has_tok(x86_flags, "sse4_1")) ci->features[ci->feature_count++] = "SSE4.1";
        else if (flags_has_tok(x86_flags, "ssse3"))  ci->features[ci->feature_count++] = "SSSE3";
        if (flags_has_tok(x86_flags, "pclmulqdq")) ci->features[ci->feature_count++] = "PCLMUL";
        if (flags_has_tok(x86_flags, "sha_ni"))    ci->features[ci->feature_count++] = "SHA-NI";
        if (flags_has_tok(x86_flags, "bmi2"))      ci->features[ci->feature_count++] = "BMI2";
        if (flags_has_tok(x86_flags, "popcnt"))    ci->features[ci->feature_count++] = "POPCNT";
        if (flags_has_tok(x86_flags, "rdrand"))    ci->features[ci->feature_count++] = "RDRAND";
        if (flags_has_tok(x86_flags, "rdseed"))    ci->features[ci->feature_count++] = "RDSEED";
        if (flags_has_tok(x86_flags, "vmx"))       ci->features[ci->feature_count++] = "VT-x";
        if (flags_has_tok(x86_flags, "svm"))       ci->features[ci->feature_count++] = "AMD-V";
    } else if (arm_flags[0]) {
        for (char *c = arm_flags; *c; c++) *c = (char)tolower((unsigned char)*c);
        if (flags_has_tok(arm_flags, "asimd") || flags_has_tok(arm_flags, "neon"))
            ci->features[ci->feature_count++] = "NEON";
        if (flags_has_tok(arm_flags, "aes"))       ci->features[ci->feature_count++] = "AES";
        if (flags_has_tok(arm_flags, "pmull"))     ci->features[ci->feature_count++] = "PMULL";
        if (flags_has_tok(arm_flags, "sha2") || flags_has_tok(arm_flags, "sha1"))
            ci->features[ci->feature_count++] = "SHA";
        if (flags_has_tok(arm_flags, "crc32"))     ci->features[ci->feature_count++] = "CRC32";
        if (flags_has_tok(arm_flags, "sve"))       ci->features[ci->feature_count++] = "SVE";
        if (flags_has_tok(arm_flags, "atomics"))   ci->features[ci->feature_count++] = "LSE";
    }

    /* /proc/loadavg */
    char load_buf[128];
    if (read_file_buf("/proc/loadavg", load_buf, sizeof(load_buf)) > 0) {
        const char *lp = load_buf;
        for (int i = 0; i < 3; i++) {
            while (*lp && isspace((unsigned char)*lp)) lp++;
            ci->load100[i] = parse_fixed_u64(lp, 2);
            while (*lp && !isspace((unsigned char)*lp)) lp++;
        }
    }

    /* /proc/uptime */
    char up_buf[128];
    if (read_file_buf("/proc/uptime", up_buf, sizeof(up_buf)) > 0) {
        parse_u64_str(up_buf, &ci->uptime_sec);
    }
}

/* ---------------- 2. Time & Timezone ---------------- */

static void emit_time_json(Buf *b) {
    /* OpenWrt stores POSIX TZ string in /etc/TZ even when /etc/localtime is absent */
    const char *env_tz = getenv("TZ");
    if (!env_tz || !env_tz[0]) {
        char etc_tz[128];
        if (read_file_buf("/etc/TZ", etc_tz, sizeof(etc_tz)) > 0) {
            char *t = trim_inplace(etc_tz);
            if (*t) {
                setenv("TZ", t, 0);
                tzset();
            }
        }
    }

    time_t now = time(NULL);
    struct tm tm_local;
    if (!localtime_r(&now, &tm_local)) {
        gmtime_r(&now, &tm_local);
    }

    char local_time[32];
    snprintf(local_time, sizeof(local_time), "%04d-%02d-%02d %02d:%02d:%02d",
             tm_local.tm_year + 1900, tm_local.tm_mon + 1, tm_local.tm_mday,
             tm_local.tm_hour, tm_local.tm_min, tm_local.tm_sec);

    char tz_abbr[32] = "";
    char tz_off_raw[16] = "";
    strftime(tz_abbr, sizeof(tz_abbr), "%Z", &tm_local);
    strftime(tz_off_raw, sizeof(tz_off_raw), "%z", &tm_local);
    if (!tz_abbr[0]) snprintf(tz_abbr, sizeof(tz_abbr), "UTC");

    char tz_off_fmt[16] = "+00:00";
    if (strlen(tz_off_raw) == 5 && (tz_off_raw[0] == '+' || tz_off_raw[0] == '-')) {
        snprintf(tz_off_fmt, sizeof(tz_off_fmt), "%c%c%c:%c%c",
                 tz_off_raw[0], tz_off_raw[1], tz_off_raw[2], tz_off_raw[3], tz_off_raw[4]);
    }

    char tz_full[80];
    snprintf(tz_full, sizeof(tz_full), "%s (UTC%s)", tz_abbr, tz_off_fmt);

    buf_puts(b, "{\"localTime\":");
    buf_put_json_str(b, local_time);
    buf_puts(b, ",\"timezone\":");
    buf_put_json_str(b, tz_full);
    buf_putc(b, '}');
}

/* ---------------- 3. Thermals ---------------- */

typedef struct {
    char id[32];
    char label[64];
    int temp_c;
    char hw[64];
} ThermalZone;

static int cmp_str_ptr(const void *a, const void *b) {
    const char *sa = *(const char *const *)a;
    const char *sb = *(const char *const *)b;
    return strcmp(sa, sb);
}

static void emit_thermals_json(Buf *b) {
    ThermalZone zones[64];
    int zcount = 0;

    /* 1. Try /sys/class/thermal/thermal_zone0..7/temp */
    for (int i = 0; i <= 7; i++) {
        char path[96], buf[64];
        snprintf(path, sizeof(path), "/sys/class/thermal/thermal_zone%d/temp", i);
        if (read_file_buf(path, buf, sizeof(buf)) > 0) {
            int64_t n = 0;
            if (parse_i64_str(buf, &n) && n > 0) {
                int tc = (n > 1000) ? (int)((n + 500) / 1000) : (int)n;
                if (zcount < 64) {
                    snprintf(zones[zcount].id, sizeof(zones[zcount].id), "zone%d", i);
                    snprintf(zones[zcount].label, sizeof(zones[zcount].label), "Z%d", i);
                    zones[zcount].temp_c = tc;
                    zones[zcount].hw[0] = '\0';
                    zcount++;
                }
            }
        }
    }

    int primary_temp = 0;
    if (zcount > 0) {
        primary_temp = zones[0].temp_c;
    } else {
        /* 2. Fallback to /sys/class/hwmon/hwmon* sorted lexicographically */
        DIR *hd = opendir("/sys/class/hwmon");
        if (hd) {
            char *hnames[64];
            int hcnt = 0;
            struct dirent *de;
            while ((de = readdir(hd)) != NULL && hcnt < 64) {
                if (strncmp(de->d_name, "hwmon", 5) == 0) {
                    hnames[hcnt++] = strdup(de->d_name);
                }
            }
            closedir(hd);
            if (hcnt > 1) qsort(hnames, (size_t)hcnt, sizeof(char *), cmp_str_ptr);

            int idx = 0;
            for (int hi = 0; hi < hcnt; hi++) {
                char dir_path[128], name_path[160], hw_name[64];
                snprintf(dir_path, sizeof(dir_path), "/sys/class/hwmon/%s", hnames[hi]);
                snprintf(name_path, sizeof(name_path), "%s/name", dir_path);
                hw_name[0] = '\0';
                if (read_file_buf(name_path, hw_name, sizeof(hw_name)) > 0) {
                    char *t = trim_inplace(hw_name);
                    if (t != hw_name) memmove(hw_name, t, strlen(t) + 1);
                }

                DIR *td = opendir(dir_path);
                if (td) {
                    char *tnames[32];
                    int tcnt = 0;
                    struct dirent *tde;
                    while ((tde = readdir(td)) != NULL && tcnt < 32) {
                        size_t nl = strlen(tde->d_name);
                        if (strncmp(tde->d_name, "temp", 4) == 0 && nl > 10 &&
                            strcmp(tde->d_name + nl - 6, "_input") == 0) {
                            tnames[tcnt++] = strdup(tde->d_name);
                        }
                    }
                    closedir(td);
                    if (tcnt > 1) qsort(tnames, (size_t)tcnt, sizeof(char *), cmp_str_ptr);

                    for (int ti = 0; ti < tcnt && zcount < 64; ti++) {
                        char vpath[192], vbuf[64];
                        snprintf(vpath, sizeof(vpath), "%s/%s", dir_path, tnames[ti]);
                        if (read_file_buf(vpath, vbuf, sizeof(vbuf)) > 0) {
                            int64_t n = 0;
                            if (parse_i64_str(vbuf, &n) && n > 0) {
                                idx++;
                                int tc = (n > 1000) ? (int)((n + 500) / 1000) : (int)n;

                                /* Read temp<N>_label */
                                size_t base_len = strlen(tnames[ti]) - 6;
                                char lpath[192], lbuf[64];
                                lbuf[0] = '\0';
                                snprintf(lpath, sizeof(lpath), "%s/%.*s_label", dir_path, (int)base_len, tnames[ti]);
                                if (read_file_buf(lpath, lbuf, sizeof(lbuf)) > 0) {
                                    char *lt = trim_inplace(lbuf);
                                    if (lt != lbuf) memmove(lbuf, lt, strlen(lt) + 1);
                                }

                                char label[64];
                                if (!lbuf[0]) {
                                    if (strcmp(hw_name, "coretemp") == 0) {
                                        uint64_t tid = 0;
                                        if (!parse_u64_str(tnames[ti] + 4, &tid)) tid = (uint64_t)idx;
                                        snprintf(label, sizeof(label), "CPU %lld", (long long)tid - 2);
                                    } else if (strstr(hw_name, "mt79") || strstr(hw_name, "phy") || strstr(hw_name, "wifi")) {
                                        snprintf(label, sizeof(label), "WiFi");
                                    } else if (hw_name[0]) {
                                        snprintf(label, sizeof(label), "%s", hw_name);
                                    } else {
                                        snprintf(label, sizeof(label), "T%d", idx);
                                    }
                                } else {
                                    if (strncmp(lbuf, "Core", 4) == 0 && (lbuf[4] == ' ' || lbuf[4] == '\t' || isdigit((unsigned char)lbuf[4]))) {
                                        const char *rest = lbuf + 4;
                                        while (*rest == ' ' || *rest == '\t') rest++;
                                        snprintf(label, sizeof(label), "CPU %s", rest);
                                    } else if (strncmp(lbuf, "Package id", 10) == 0) {
                                        const char *rest = lbuf + 10;
                                        while (*rest == ' ' || *rest == '\t') rest++;
                                        snprintf(label, sizeof(label), "Pkg %s", rest);
                                    } else {
                                        snprintf(label, sizeof(label), "%s", lbuf);
                                    }
                                }

                                snprintf(zones[zcount].id, sizeof(zones[zcount].id), "hwmon%d", idx);
                                snprintf(zones[zcount].label, sizeof(zones[zcount].label), "%s", label);
                                zones[zcount].temp_c = tc;
                                snprintf(zones[zcount].hw, sizeof(zones[zcount].hw), "%s", hw_name);
                                zcount++;
                            }
                        }
                        free(tnames[ti]);
                    }
                }
                free(hnames[hi]);
            }
        }

        int cpu_max = 0;
        for (int i = 0; i < zcount; i++) {
            if (strcmp(zones[i].hw, "coretemp") == 0 ||
                strcmp(zones[i].hw, "k10temp") == 0 ||
                strcmp(zones[i].hw, "acpitz") == 0) {
                if (zones[i].temp_c > cpu_max) cpu_max = zones[i].temp_c;
            }
        }
        if (cpu_max > 0) primary_temp = cpu_max;
        else if (zcount > 0) primary_temp = zones[0].temp_c;
    }

    buf_puts(b, "{\"temperatureC\":");
    buf_put_i64(b, primary_temp);
    buf_puts(b, ",\"thermalZones\":[");
    for (int i = 0; i < zcount; i++) {
        if (i > 0) buf_putc(b, ',');
        buf_puts(b, "{\"id\":");
        buf_put_json_str(b, zones[i].id);
        buf_puts(b, ",\"label\":");
        buf_put_json_str(b, zones[i].label);
        buf_puts(b, ",\"tempC\":");
        buf_put_i64(b, zones[i].temp_c);
        buf_putc(b, '}');
    }
    buf_puts(b, "]}");
}

/* ---------------- 4. Memory ---------------- */

static void emit_memory_json(Buf *b) {
    char buf[4096];
    uint64_t total_kb = 0, free_kb = 0, buf_kb = 0, cached_kb = 0;
    if (read_file_buf("/proc/meminfo", buf, sizeof(buf)) > 0) {
        char *p = buf;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            if (strncmp(line, "MemTotal:", 9) == 0)       parse_u64_str(line + 9, &total_kb);
            else if (strncmp(line, "MemFree:", 8) == 0)   parse_u64_str(line + 8, &free_kb);
            else if (strncmp(line, "Buffers:", 8) == 0)   parse_u64_str(line + 8, &buf_kb);
            else if (strncmp(line, "Cached:", 7) == 0)    parse_u64_str(line + 7, &cached_kb);
        }
    }

    int64_t total_mb = (int64_t)((total_kb + 512ULL) >> 10);
    int64_t free_mb = (int64_t)((free_kb + 512ULL) >> 10);
    int64_t buf_mb = (int64_t)((buf_kb + 512ULL) >> 10);
    int64_t cached_mb = (int64_t)((cached_kb + 512ULL) >> 10);
    int64_t used_mb = total_mb - free_mb - buf_mb - cached_mb;
    if (used_mb < 0) used_mb = 0;
    int64_t avail_mb = free_mb + buf_mb + cached_mb;

    buf_puts(b, "{\"totalMb\":");     buf_put_i64(b, total_mb);
    buf_puts(b, ",\"usedMb\":");     buf_put_i64(b, used_mb);
    buf_puts(b, ",\"freeMb\":");     buf_put_i64(b, free_mb);
    buf_puts(b, ",\"bufferedMb\":"); buf_put_i64(b, buf_mb);
    buf_puts(b, ",\"cachedMb\":");   buf_put_i64(b, cached_mb);
    buf_puts(b, ",\"availableMb\":");buf_put_i64(b, avail_mb);
    buf_putc(b, '}');
}

/* ---------------- 5. Storage ---------------- */

static bool is_allowed_mount(const char *mnt) {
    return strcmp(mnt, "/") == 0 ||
           strcmp(mnt, "/overlay") == 0 ||
           strcmp(mnt, "/data") == 0 ||
           strcmp(mnt, "/tmp") == 0 ||
           strcmp(mnt, "/boot") == 0;
}

typedef struct {
    char mount[64];
    char device[128];
    char fstype[64];
} MountEntry;

static uint64_t kb_to_gb_scaled(uint64_t kb, uint64_t scale) {
    uint64_t gb_int = kb >> 20;
    uint64_t rem = kb & ((1ULL << 20) - 1ULL);
    uint64_t frac = (rem * scale + (1ULL << 19)) >> 20;
    return gb_int * scale + frac;
}

static void emit_storage_json(Buf *b) {
    MountEntry entries[8];
    int count = 0;

    char *raw = read_file_alloc("/proc/mounts", 65536, NULL);
    if (raw) {
        char *p = raw;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            char dev[128], mnt[64], fstype[64];
            if (sscanf(line, "%127s %63s %63s", dev, mnt, fstype) == 3) {
                if (!is_allowed_mount(mnt)) continue;
                if (strcmp(fstype, "rootfs") == 0) continue;

                int existing = -1;
                for (int i = 0; i < count; i++) {
                    if (strcmp(entries[i].mount, mnt) == 0) { existing = i; break; }
                }
                if (existing >= 0) {
                    /* Keep deduplicated; update fstype to match latest mount entry */
                    snprintf(entries[existing].fstype, sizeof(entries[existing].fstype), "%s", fstype);
                } else if (count < 8) {
                    snprintf(entries[count].mount, sizeof(entries[count].mount), "%s", mnt);
                    snprintf(entries[count].device, sizeof(entries[count].device), "%s", dev);
                    snprintf(entries[count].fstype, sizeof(entries[count].fstype), "%s", fstype);
                    count++;
                }
            }
        }
        free(raw);
    }

    buf_putc(b, '[');
    int emitted = 0;
    for (int i = 0; i < count; i++) {
        struct statvfs sv;
        if (statvfs(entries[i].mount, &sv) != 0) continue;
        uint64_t frsize = sv.f_frsize ? (uint64_t)sv.f_frsize : (uint64_t)sv.f_bsize;
        if (frsize == 0) continue;

        uint64_t total_k = ((uint64_t)sv.f_blocks * frsize) >> 10;
        uint64_t free_k = ((uint64_t)sv.f_bfree * frsize) >> 10;
        uint64_t avail_k = ((uint64_t)sv.f_bavail * frsize) >> 10;
        uint64_t used_k = (total_k >= free_k) ? (total_k - free_k) : 0;

        uint64_t denom = used_k + avail_k;
        int pct = 0;
        if (denom > 0) {
            pct = (int)((used_k * 100ULL + (denom / 2ULL)) / denom);
            if (pct > 100) pct = 100;
        }

        uint64_t scale = (total_k < 102400ULL) ? 1000ULL : 100ULL;
        uint64_t total_gb = kb_to_gb_scaled(total_k, scale);
        uint64_t used_gb = kb_to_gb_scaled(used_k, scale);

        if (emitted > 0) buf_putc(b, ',');
        buf_puts(b, "{\"mount\":");
        buf_put_json_str(b, entries[i].mount);
        buf_puts(b, ",\"device\":");
        buf_put_json_str(b, entries[i].device);
        buf_puts(b, ",\"filesystem\":");
        buf_put_json_str(b, entries[i].fstype);
        buf_puts(b, ",\"totalGb\":");
        buf_put_fixed(b, total_gb, scale);
        buf_puts(b, ",\"usedGb\":");
        buf_put_fixed(b, used_gb, scale);
        buf_puts(b, ",\"percent\":");
        buf_put_i64(b, pct);
        buf_putc(b, '}');
        emitted++;
    }
    buf_putc(b, ']');
}

/* ---------------- 6. Network Rates ---------------- */

typedef struct {
    char name[48];
    uint64_t rx;
    uint64_t rx_pkts;
    uint64_t tx;
    uint64_t tx_pkts;
} NetDevStat;

static uint64_t bytes_to_gb100(uint64_t bytes) {
    uint64_t gb_int = bytes >> 30;
    uint64_t rem = bytes & ((1ULL << 30) - 1ULL);
    uint64_t frac100 = (rem * 100ULL + (1ULL << 29)) >> 30;
    return gb_int * 100ULL + frac100;
}

static uint64_t delta_to_mbps100(uint64_t delta_bytes, uint64_t dt) {
    if (delta_bytes == 0 || dt == 0) return 0;
    /* (delta_bytes * 8 / dt) / 1,000,000 * 100 = (delta_bytes * 800) / (dt * 1,000,000) */
    uint64_t denom = dt * 1000000ULL;
    if (delta_bytes <= (UINT64_MAX / 1600ULL)) {
        return (delta_bytes * 800ULL + (denom / 2ULL)) / denom;
    }
    uint64_t d2 = dt * 1000ULL;
    return ((delta_bytes / 1000ULL) * 800ULL + (d2 / 2ULL)) / d2;
}

typedef struct {
    uint64_t rx_bps;
    uint64_t tx_bps;
    char     name[48];
} NetRateBps;

static void emit_net_rates_json(Buf *b, NetRateBps *out_bps, int *out_cnt, int max_out) {
    NetDevStat curr[128];
    int ccnt = 0;
    if (out_cnt) *out_cnt = 0;

    char *raw = read_file_alloc("/proc/net/dev", 65536, NULL);
    if (raw) {
        char *p = raw;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            char *colon = strchr(line, ':');
            if (!colon) continue;
            *colon = '\0';
            char *dev = trim_inplace(line);
            if (!*dev || ccnt >= 128) continue;

            uint64_t nums[16];
            int ncnt = 0;
            const char *np = colon + 1;
            while (*np && ncnt < 16) {
                if (isdigit((unsigned char)*np)) {
                    uint64_t v = 0;
                    while (isdigit((unsigned char)*np)) {
                        v = v * 10ULL + (uint64_t)(*np - '0');
                        np++;
                    }
                    nums[ncnt++] = v;
                } else {
                    np++;
                }
            }
            if (ncnt >= 9) {
                snprintf(curr[ccnt].name, sizeof(curr[ccnt].name), "%s", dev);
                curr[ccnt].rx = nums[0];
                curr[ccnt].rx_pkts = nums[1];
                curr[ccnt].tx = nums[8];
                curr[ccnt].tx_pkts = (ncnt >= 10) ? nums[9] : 0;
                ccnt++;
            }
        }
        free(raw);
    }

    /* Read previous state from /tmp/dashboard-net.json */
    NetDevStat prev[128];
    int pcnt = 0;
    uint64_t prev_ts = 0;
    char *praw = read_file_alloc(NET_STATE_FILE, 65536, NULL);
    if (praw) {
        const char *p = json_skip_ws(praw);
        if (*p == '{') {
            p++;
            while (*p) {
                p = json_skip_ws(p);
                if (*p == '}' || !*p) break;
                char key[32];
                if (!json_parse_string_tok(&p, key, sizeof(key))) break;
                p = json_skip_ws(p);
                if (*p != ':') break;
                p++;
                if (strcmp(key, "ts") == 0) {
                    json_parse_u64_val(&p, &prev_ts);
                } else if (strcmp(key, "devs") == 0) {
                    p = json_skip_ws(p);
                    if (*p == '{') {
                        p++;
                        while (*p) {
                            p = json_skip_ws(p);
                            if (*p == '}' || !*p) { if (*p == '}') p++; break; }
                            char dname[48];
                            if (!json_parse_string_tok(&p, dname, sizeof(dname))) break;
                            p = json_skip_ws(p);
                            if (*p != ':') break;
                            p++;
                            p = json_skip_ws(p);
                            if (*p == '{') {
                                p++;
                                NetDevStat st;
                                memset(&st, 0, sizeof(st));
                                snprintf(st.name, sizeof(st.name), "%s", dname);
                                while (*p) {
                                    p = json_skip_ws(p);
                                    if (*p == '}' || !*p) { if (*p == '}') p++; break; }
                                    char fk[24];
                                    if (!json_parse_string_tok(&p, fk, sizeof(fk))) break;
                                    p = json_skip_ws(p);
                                    if (*p != ':') break;
                                    p++;
                                    uint64_t fv = 0;
                                    if (strcmp(fk, "rx") == 0) { if (json_parse_u64_val(&p, &fv)) st.rx = fv; }
                                    else if (strcmp(fk, "tx") == 0) { if (json_parse_u64_val(&p, &fv)) st.tx = fv; }
                                    else if (strcmp(fk, "rxPkts") == 0) { if (json_parse_u64_val(&p, &fv)) st.rx_pkts = fv; }
                                    else if (strcmp(fk, "txPkts") == 0) { if (json_parse_u64_val(&p, &fv)) st.tx_pkts = fv; }
                                    else json_skip_value(&p);
                                    p = json_skip_ws(p);
                                    if (*p == ',') p++;
                                }
                                if (pcnt < 128) prev[pcnt++] = st;
                            } else {
                                json_skip_value(&p);
                            }
                            p = json_skip_ws(p);
                            if (*p == ',') p++;
                        }
                    } else {
                        json_skip_value(&p);
                    }
                } else {
                    json_skip_value(&p);
                }
                p = json_skip_ws(p);
                if (*p == ',') p++;
            }
        }
        free(praw);
    }

    uint64_t now = (uint64_t)time(NULL);
    /* Write new state file atomically */
    Buf sb;
    buf_init(&sb, 2048);
    buf_puts(&sb, "{\"ts\":");
    buf_put_u64(&sb, now);
    buf_puts(&sb, ",\"devs\":{");
    for (int i = 0; i < ccnt; i++) {
        if (i > 0) buf_putc(&sb, ',');
        buf_put_json_str(&sb, curr[i].name);
        buf_puts(&sb, ":{\"rx\":");
        buf_put_u64(&sb, curr[i].rx);
        buf_puts(&sb, ",\"rxPkts\":");
        buf_put_u64(&sb, curr[i].rx_pkts);
        buf_puts(&sb, ",\"tx\":");
        buf_put_u64(&sb, curr[i].tx);
        buf_puts(&sb, ",\"txPkts\":");
        buf_put_u64(&sb, curr[i].tx_pkts);
        buf_putc(&sb, '}');
    }
    buf_puts(&sb, "}}");
    write_file_atomic(NET_STATE_FILE, sb.data, sb.len);
    free(sb.data);

    uint64_t dt = (prev_ts > 0 && now > prev_ts) ? (now - prev_ts) : 1ULL;

    buf_putc(b, '{');
    for (int i = 0; i < ccnt; i++) {
        const NetDevStat *pr = NULL;
        for (int j = 0; j < pcnt; j++) {
            if (strcmp(prev[j].name, curr[i].name) == 0) { pr = &prev[j]; break; }
        }
        uint64_t rx_delta = (pr && curr[i].rx >= pr->rx) ? (curr[i].rx - pr->rx) : 0;
        uint64_t tx_delta = (pr && curr[i].tx >= pr->tx) ? (curr[i].tx - pr->tx) : 0;
        uint64_t rx_bps = (dt > 0) ? (rx_delta / dt) : 0;
        uint64_t tx_bps = (dt > 0) ? (tx_delta / dt) : 0;

        if (out_bps && out_cnt && *out_cnt < max_out) {
            out_bps[*out_cnt].rx_bps = rx_bps;
            out_bps[*out_cnt].tx_bps = tx_bps;
            snprintf(out_bps[*out_cnt].name, sizeof(out_bps[*out_cnt].name), "%s", curr[i].name);
            (*out_cnt)++;
        }

        if (i > 0) buf_putc(b, ',');
        buf_put_json_str(b, curr[i].name);
        buf_puts(b, ":{\"rxMbps\":");
        buf_put_fixed(b, delta_to_mbps100(rx_delta, dt), 100);
        buf_puts(b, ",\"txMbps\":");
        buf_put_fixed(b, delta_to_mbps100(tx_delta, dt), 100);
        buf_puts(b, ",\"rxBps\":");
        buf_put_u64(b, rx_bps);
        buf_puts(b, ",\"txBps\":");
        buf_put_u64(b, tx_bps);
        buf_puts(b, ",\"rxTotalGb\":");
        buf_put_fixed(b, bytes_to_gb100(curr[i].rx), 100);
        buf_puts(b, ",\"txTotalGb\":");
        buf_put_fixed(b, bytes_to_gb100(curr[i].tx), 100);
        buf_puts(b, ",\"rxPackets\":");
        buf_put_u64(b, curr[i].rx_pkts);
        buf_puts(b, ",\"txPackets\":");
        buf_put_u64(b, curr[i].tx_pkts);
        buf_putc(b, '}');
    }
    buf_putc(b, '}');
}

/* ---------------- 7. Switch Ports ---------------- */

typedef struct {
    uint64_t rx_bps;
    uint64_t tx_bps;
    int id;
    int speed_mbps;
    bool connected;
    bool enabled;
    char device[24];
    char label[24];
    char role[24];
    char duplex[12]; /* "" if omitted */
    char _pad[2];
} SwitchPort;

static int cmp_port_id(const void *a, const void *b) {
    const SwitchPort *pa = (const SwitchPort *)a;
    const SwitchPort *pb = (const SwitchPort *)b;
    return pa->id - pb->id;
}

static void load_disabled_ports(bool disabled[64]) {
    memset(disabled, 0, 64 * sizeof(bool));
    char buf[2048];
    if (read_file_buf(PORT_STATE_FILE, buf, sizeof(buf)) <= 0) return;
    const char *p = json_skip_ws(buf);
    if (*p != '{') return;
    p++;
    while (*p) {
        p = json_skip_ws(p);
        if (*p == '}' || !*p) break;
        char key[16];
        if (!json_parse_string_tok(&p, key, sizeof(key))) break;
        p = json_skip_ws(p);
        if (*p != ':') break;
        p++;
        p = json_skip_ws(p);
        bool is_true = (strncmp(p, "true", 4) == 0);
        json_skip_value(&p);
        uint64_t pid = 0;
        if (is_true && parse_u64_str(key, &pid) && pid < 64) {
            disabled[pid] = true;
        }
        p = json_skip_ws(p);
        if (*p == ',') p++;
    }
}

static void extract_uci_token(const char *s, char *out, size_t out_sz) {
    while (*s && isspace((unsigned char)*s)) s++;
    char quote = 0;
    if (*s == '\'' || *s == '"') quote = *s++;
    size_t i = 0;
    while (*s && i + 1 < out_sz) {
        if (quote) {
            if (*s == quote) break;
        } else {
            if (isspace((unsigned char)*s)) break;
        }
        out[i++] = *s++;
    }
    out[i] = '\0';
}

static void lookup_dev_bps(const NetRateBps *rates, int rcnt, const char *dev, uint64_t *rx_out, uint64_t *tx_out) {
    *rx_out = 0;
    *tx_out = 0;
    if (!rates || !dev || !dev[0]) return;
    for (int i = 0; i < rcnt; i++) {
        if (strcmp(rates[i].name, dev) == 0) {
            *rx_out = rates[i].rx_bps;
            *tx_out = rates[i].tx_bps;
            return;
        }
    }
}

static void emit_switch_ports_json(Buf *b, const NetRateBps *rates, int rcnt) {
    bool disabled[64];
    load_disabled_ports(disabled);

    SwitchPort ports[32];
    memset(ports, 0, sizeof(ports));
    int pcnt = 0;

    /* 1. Try /tmp/portstatus */
    char ps_buf[4096];
    if (read_file_buf("/tmp/portstatus", ps_buf, sizeof(ps_buf)) > 0) {
        char *p = ps_buf;
        while (*p && pcnt < 32) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            int id = 0, link = 0, spd = 0, dup = 0;
            char attr[24];
            if (sscanf(line, " %d %23s %d %d %d", &id, attr, &link, &spd, &dup) == 5) {
                bool en = (id >= 0 && id < 64) ? !disabled[id] : true;
                bool conn = en && (link == 1);
                ports[pcnt].id = id;
                snprintf(ports[pcnt].label, sizeof(ports[pcnt].label), "Port %d", id);
                snprintf(ports[pcnt].role, sizeof(ports[pcnt].role), "%s", attr[0] ? attr : (id == 1 ? "WAN" : "LAN"));
                ports[pcnt].connected = conn;
                ports[pcnt].enabled = en;
                ports[pcnt].speed_mbps = conn ? spd : 0;
                if (conn) snprintf(ports[pcnt].duplex, sizeof(ports[pcnt].duplex), "%s", dup == 1 ? "full" : "half");
                else ports[pcnt].duplex[0] = '\0';
                pcnt++;
            }
        }
        if (pcnt > 1) qsort(ports, (size_t)pcnt, sizeof(SwitchPort), cmp_port_id);
    }

    /* 2. Fallback: direct PCIe NICs eth0..eth7 + /etc/config/network WAN mapping */
    if (pcnt == 0) {
        typedef struct { char dev[32]; char sec[32]; } WanMap;
        WanMap wmap[32];
        int wcnt = 0;

        char *ncfg = read_file_alloc("/etc/config/network", 65536, NULL);
        if (ncfg) {
            char cur_sec[32] = "";
            char *p = ncfg;
            while (*p) {
                char *line = p;
                char *nl = strchr(p, '\n');
                if (nl) { *nl = '\0'; p = nl + 1; }
                else p += strlen(p);
                char *t = trim_inplace(line);
                if (strncmp(t, "config", 6) == 0 && isspace((unsigned char)t[6])) {
                    const char *q = t + 6;
                    while (*q && isspace((unsigned char)*q)) q++;
                    if (strncmp(q, "interface", 9) == 0 && isspace((unsigned char)q[9])) {
                        extract_uci_token(q + 9, cur_sec, sizeof(cur_sec));
                    } else {
                        cur_sec[0] = '\0';
                    }
                } else if (strncmp(cur_sec, "wan", 3) == 0 &&
                           strncmp(t, "option", 6) == 0 && isspace((unsigned char)t[6])) {
                    const char *q = t + 6;
                    while (*q && isspace((unsigned char)*q)) q++;
                    if (strncmp(q, "device", 6) == 0 && isspace((unsigned char)q[6])) {
                        char dev[32];
                        extract_uci_token(q + 6, dev, sizeof(dev));
                        if (dev[0]) {
                            int found = -1;
                            for (int i = 0; i < wcnt; i++) {
                                if (strcmp(wmap[i].dev, dev) == 0) { found = i; break; }
                            }
                            if (found >= 0) {
                                if (strcmp(cur_sec, "wan") == 0) {
                                    snprintf(wmap[found].sec, sizeof(wmap[found].sec), "%s", cur_sec);
                                }
                            } else if (wcnt < 32) {
                                snprintf(wmap[wcnt].dev, sizeof(wmap[wcnt].dev), "%s", dev);
                                snprintf(wmap[wcnt].sec, sizeof(wmap[wcnt].sec), "%s", cur_sec);
                                wcnt++;
                            }
                        }
                    }
                }
            }
            free(ncfg);
        }

        for (int idx = 0; idx <= 7 && pcnt < 32; idx++) {
            char ifn[16], path[128], obuf[32];
            snprintf(ifn, sizeof(ifn), "eth%d", idx);
            snprintf(path, sizeof(path), "/sys/class/net/%s/operstate", ifn);
            if (read_file_buf(path, obuf, sizeof(obuf)) <= 0) continue;
            if (!*trim_inplace(obuf)) continue;

            int pid = idx + 1;
            bool en = (pid < 64) ? !disabled[pid] : true;

            char cbuf[16] = "0";
            snprintf(path, sizeof(path), "/sys/class/net/%s/carrier", ifn);
            read_file_buf(path, cbuf, sizeof(cbuf));
            bool conn = en && (strcmp(trim_inplace(cbuf), "1") == 0);

            int spd = 0;
            if (conn) {
                char sbuf[32] = "0";
                snprintf(path, sizeof(path), "/sys/class/net/%s/speed", ifn);
                if (read_file_buf(path, sbuf, sizeof(sbuf)) > 0) {
                    int64_t sv = 0;
                    if (parse_i64_str(sbuf, &sv) && sv > 0) spd = (int)sv;
                }
            }

            char dbuf[32] = "";
            if (conn) {
                snprintf(path, sizeof(path), "/sys/class/net/%s/duplex", ifn);
                read_file_buf(path, dbuf, sizeof(dbuf));
            }
            char *dtrim = trim_inplace(dbuf);

            const char *role = "LAN";
            for (int w = 0; w < wcnt; w++) {
                if (strcmp(wmap[w].dev, ifn) == 0) {
                    role = (strcmp(wmap[w].sec, "wan") == 0) ? "WAN" : "WAN2";
                    break;
                }
            }

            ports[pcnt].id = pid;
            snprintf(ports[pcnt].device, sizeof(ports[pcnt].device), "%s", ifn);
            snprintf(ports[pcnt].label, sizeof(ports[pcnt].label), "GE%d", pid);
            snprintf(ports[pcnt].role, sizeof(ports[pcnt].role), "%s", role);
            ports[pcnt].connected = conn;
            ports[pcnt].enabled = en;
            ports[pcnt].speed_mbps = spd;
            lookup_dev_bps(rates, rcnt, ifn, &ports[pcnt].rx_bps, &ports[pcnt].tx_bps);
            if (conn && (strcmp(dtrim, "full") == 0 || strcmp(dtrim, "half") == 0)) {
                snprintf(ports[pcnt].duplex, sizeof(ports[pcnt].duplex), "%s", dtrim);
            } else {
                ports[pcnt].duplex[0] = '\0';
            }
            pcnt++;
        }
    }

    buf_putc(b, '[');
    for (int i = 0; i < pcnt; i++) {
        if (i > 0) buf_putc(b, ',');
        buf_puts(b, "{\"id\":");
        buf_put_i64(b, ports[i].id);
        if (ports[i].device[0]) {
            buf_puts(b, ",\"device\":");
            buf_put_json_str(b, ports[i].device);
        }
        buf_puts(b, ",\"label\":");
        buf_put_json_str(b, ports[i].label);
        buf_puts(b, ",\"role\":");
        buf_put_json_str(b, ports[i].role);
        buf_puts(b, ",\"connected\":");
        buf_puts(b, ports[i].connected ? "true" : "false");
        buf_puts(b, ",\"enabled\":");
        buf_puts(b, ports[i].enabled ? "true" : "false");
        buf_puts(b, ",\"speedMbps\":");
        buf_put_i64(b, ports[i].speed_mbps);
        buf_puts(b, ",\"rxBps\":");
        buf_put_u64(b, ports[i].rx_bps);
        buf_puts(b, ",\"txBps\":");
        buf_put_u64(b, ports[i].tx_bps);
        if (ports[i].duplex[0]) {
            buf_puts(b, ",\"duplex\":");
            buf_put_json_str(b, ports[i].duplex);
        }
        buf_putc(b, '}');
    }
    buf_putc(b, ']');
}

/* ---------------- 8. Conntrack ---------------- */

static void emit_conntrack_json(Buf *b) {
    char buf[64];
    uint64_t active = 0, max_ct = 16384;
    if (read_file_buf("/proc/sys/net/netfilter/nf_conntrack_count", buf, sizeof(buf)) > 0) {
        parse_u64_str(buf, &active);
    }
    if (read_file_buf("/proc/sys/net/netfilter/nf_conntrack_max", buf, sizeof(buf)) > 0) {
        uint64_t v = 0;
        if (parse_u64_str(buf, &v) && v > 0) max_ct = v;
    }
    buf_puts(b, "{\"active\":");
    buf_put_u64(b, active);
    buf_puts(b, ",\"max\":");
    buf_put_u64(b, max_ct);
    buf_putc(b, '}');
}

/* ---------------- 9. Processes ---------------- */

typedef struct {
    uint32_t uid;
    char name[32];
} PasswdEntry;

static int load_passwd(PasswdEntry *tbl, int max_entries) {
    int cnt = 0;
    char *raw = read_file_alloc("/etc/passwd", 65536, NULL);
    if (!raw) return 0;
    char *p = raw;
    while (*p && cnt < max_entries) {
        char *line = p;
        char *nl = strchr(p, '\n');
        if (nl) { *nl = '\0'; p = nl + 1; }
        else p += strlen(p);

        char *c1 = strchr(line, ':');
        if (!c1) continue;
        *c1 = '\0';
        char *c2 = strchr(c1 + 1, ':');
        if (!c2) continue;
        uint64_t uid = 0;
        if (parse_u64_str(c2 + 1, &uid)) {
            tbl[cnt].uid = (uint32_t)uid;
            snprintf(tbl[cnt].name, sizeof(tbl[cnt].name), "%s", line);
            cnt++;
        }
    }
    free(raw);
    return cnt;
}

static void lookup_uid(const PasswdEntry *tbl, int cnt, uint32_t uid, char *out, size_t out_sz) {
    for (int i = 0; i < cnt; i++) {
        if (tbl[i].uid == uid) {
            snprintf(out, out_sz, "%s", tbl[i].name);
            return;
        }
    }
    snprintf(out, out_sz, "%u", (unsigned)uid);
}

typedef struct {
    int pid;
    uint64_t jiff;
} ProcJiff;

typedef struct {
    uint64_t cpu_tenths;
    uint64_t mem_tenths;
    int pid;
    char user[32];
    char command[256];
    char state[4];
} ProcEntry;

static int cmp_proc_jiff_pid(const void *a, const void *b) {
    const ProcJiff *pa = (const ProcJiff *)a;
    const ProcJiff *pb = (const ProcJiff *)b;
    return (pa->pid > pb->pid) - (pa->pid < pb->pid);
}

static int cmp_proc_rank(const void *a, const void *b) {
    const ProcEntry *pa = (const ProcEntry *)a;
    const ProcEntry *pb = (const ProcEntry *)b;
    if (pa->cpu_tenths != pb->cpu_tenths) return (pb->cpu_tenths > pa->cpu_tenths) ? 1 : -1;
    if (pa->mem_tenths != pb->mem_tenths) return (pb->mem_tenths > pa->mem_tenths) ? 1 : -1;
    return pa->pid - pb->pid;
}

static void redact_dash_sid(const char *src, char *dst, size_t dst_sz) {
    size_t di = 0;
    const char *p = src;
    while (*p && di + 1 < dst_sz) {
        if (strncmp(p, "dash_sid=", 9) == 0 && isxdigit((unsigned char)p[9])) {
            const char *rep = "dash_sid=[redacted]";
            size_t rlen = strlen(rep);
            for (size_t k = 0; k < rlen && di + 1 < dst_sz; k++) dst[di++] = rep[k];
            p += 9;
            while (*p && isxdigit((unsigned char)*p)) p++;
        } else {
            dst[di++] = *p++;
        }
    }
    dst[di] = '\0';
}

static void emit_processes_json(Buf *b, int cpu_threads, uint64_t curr_total_jiff) {
    if (cpu_threads <= 0) cpu_threads = 2;

    PasswdEntry passwd[128];
    int pw_cnt = load_passwd(passwd, 128);

    /* Load previous /tmp/dashboard-proc-cpu.json */
    uint64_t prev_total = 0;
    ProcJiff *prev_procs = (ProcJiff *)malloc(2048 * sizeof(ProcJiff));
    int prev_cnt = 0;
    char *praw = read_file_alloc(PROC_CPU_STATE_FILE, 262144, NULL);
    if (praw && prev_procs) {
        const char *p = json_skip_ws(praw);
        if (*p == '{') {
            p++;
            while (*p) {
                p = json_skip_ws(p);
                if (*p == '}' || !*p) break;
                char key[32];
                if (!json_parse_string_tok(&p, key, sizeof(key))) break;
                p = json_skip_ws(p);
                if (*p != ':') break;
                p++;
                if (strcmp(key, "total") == 0) {
                    json_parse_u64_val(&p, &prev_total);
                } else if (strcmp(key, "procs") == 0) {
                    p = json_skip_ws(p);
                    if (*p == '{') {
                        p++;
                        while (*p) {
                            p = json_skip_ws(p);
                            if (*p == '}' || !*p) { if (*p == '}') p++; break; }
                            char pid_s[24];
                            if (!json_parse_string_tok(&p, pid_s, sizeof(pid_s))) break;
                            p = json_skip_ws(p);
                            if (*p != ':') break;
                            p++;
                            uint64_t jv = 0;
                            if (json_parse_u64_val(&p, &jv)) {
                                uint64_t pid_u = 0;
                                if (parse_u64_str(pid_s, &pid_u) && prev_cnt < 2048) {
                                    prev_procs[prev_cnt].pid = (int)pid_u;
                                    prev_procs[prev_cnt].jiff = jv;
                                    prev_cnt++;
                                }
                            } else {
                                json_skip_value(&p);
                            }
                            p = json_skip_ws(p);
                            if (*p == ',') p++;
                        }
                    } else {
                        json_skip_value(&p);
                    }
                } else {
                    json_skip_value(&p);
                }
                p = json_skip_ws(p);
                if (*p == ',') p++;
            }
        }
    }
    free(praw);
    if (prev_cnt > 1) qsort(prev_procs, (size_t)prev_cnt, sizeof(ProcJiff), cmp_proc_jiff_pid);

    uint64_t dt = (curr_total_jiff > prev_total) ? (curr_total_jiff - prev_total) : 0;
    int self_pid = (int)getpid();

    ProcEntry *procs = (ProcEntry *)malloc(1024 * sizeof(ProcEntry));
    ProcJiff *curr_jiffs = (ProcJiff *)malloc(1024 * sizeof(ProcJiff));
    int proc_cnt = 0;
    int cj_cnt = 0;

    DIR *pd = opendir("/proc");
    if (pd && procs && curr_jiffs) {
        struct dirent *de;
        while ((de = readdir(pd)) != NULL && proc_cnt < 1024) {
            if (!isdigit((unsigned char)de->d_name[0])) continue;
            bool all_digits = true;
            for (const char *c = de->d_name; *c; c++) {
                if (!isdigit((unsigned char)*c)) { all_digits = false; break; }
            }
            if (!all_digits) continue;

            int pid = atoi(de->d_name);
            if (pid <= 0 || pid == self_pid) continue;

            /* Read cmdline: empty cmdline => kernel thread, skip */
            char path[96], cmd_raw[512];
            snprintf(path, sizeof(path), "/proc/%d/cmdline", pid);
            int cfd = open(path, O_RDONLY | O_CLOEXEC);
            if (cfd < 0) continue;
            ssize_t clen = read(cfd, cmd_raw, sizeof(cmd_raw) - 1);
            close(cfd);
            if (clen <= 0) continue;

            for (ssize_t k = 0; k < clen; k++) {
                if (cmd_raw[k] == '\0') cmd_raw[k] = ' ';
            }
            cmd_raw[clen] = '\0';
            char *ctrim = trim_inplace(cmd_raw);
            if (!*ctrim || ctrim[0] == '[') continue;

            /* Read /proc/<pid>/stat for state, utime, stime, vsize */
            char stat_buf[1024];
            snprintf(path, sizeof(path), "/proc/%d/stat", pid);
            if (read_file_buf(path, stat_buf, sizeof(stat_buf)) <= 0) continue;
            char *rparen = strrchr(stat_buf, ')');
            if (!rparen) continue;

            const char *sp = rparen + 1;
            while (*sp == ' ') sp++;
            char st_char = *sp ? *sp : 'S';

            int field = 0;
            uint64_t utime = 0, stime = 0, vsize_bytes = 0;
            const char *tp = sp;
            while (*tp && field < 22) {
                while (*tp == ' ') tp++;
                if (!*tp) break;
                field++;
                const char *tok_start = tp;
                while (*tp && *tp != ' ') tp++;
                if (field == 12) parse_u64_str(tok_start, &utime);
                else if (field == 13) parse_u64_str(tok_start, &stime);
                else if (field == 21) parse_u64_str(tok_start, &vsize_bytes);
            }

            /* Read /proc/<pid>/status for Uid and VmSize */
            char st_buf[2048];
            uint32_t uid = 0;
            uint64_t vm_size_kb = vsize_bytes >> 10;
            snprintf(path, sizeof(path), "/proc/%d/status", pid);
            if (read_file_buf(path, st_buf, sizeof(st_buf)) > 0) {
                char *lp = st_buf;
                bool got_uid = false, got_vm = false;
                while (*lp && (!got_uid || !got_vm)) {
                    char *line = lp;
                    char *nl = strchr(lp, '\n');
                    if (nl) { *nl = '\0'; lp = nl + 1; }
                    else lp += strlen(lp);
                    if (!got_uid && strncmp(line, "Uid:", 4) == 0) {
                        uint64_t u = 0;
                        if (parse_u64_str(line + 4, &u)) { uid = (uint32_t)u; got_uid = true; }
                    } else if (!got_vm && strncmp(line, "VmSize:", 7) == 0) {
                        uint64_t v = 0;
                        if (parse_u64_str(line + 7, &v)) { vm_size_kb = v; got_vm = true; }
                    }
                }
            }

            uint64_t jiff = utime + stime;
            if (cj_cnt < 1024) {
                curr_jiffs[cj_cnt].pid = pid;
                curr_jiffs[cj_cnt].jiff = jiff;
                cj_cnt++;
            }

            uint64_t cpu_tenths = 0;
            if (dt > 0 && prev_cnt > 0 && prev_procs) {
                ProcJiff key = { .pid = pid, .jiff = 0 };
                ProcJiff *found = (ProcJiff *)bsearch(&key, prev_procs, (size_t)prev_cnt,
                                                      sizeof(ProcJiff), cmp_proc_jiff_pid);
                if (found && jiff >= found->jiff) {
                    uint64_t dj = jiff - found->jiff;
                    uint64_t num = dj * 1000ULL * (uint64_t)cpu_threads;
                    cpu_tenths = (num + (dt / 2ULL)) / dt;
                    if (cpu_tenths > 1000ULL) cpu_tenths = 1000ULL;
                }
            }

            ProcEntry *pe = &procs[proc_cnt++];
            pe->pid = pid;
            lookup_uid(passwd, pw_cnt, uid, pe->user, sizeof(pe->user));
            redact_dash_sid(ctrim, pe->command, sizeof(pe->command));
            pe->cpu_tenths = cpu_tenths;
            pe->mem_tenths = (vm_size_kb * 10ULL + 512ULL) >> 10;
            pe->state[0] = st_char;
            pe->state[1] = '\0';
        }
        closedir(pd);
    }

    /* Persist /tmp/dashboard-proc-cpu.json atomically */
    Buf pb;
    buf_init(&pb, 4096);
    buf_puts(&pb, "{\"total\":");
    buf_put_u64(&pb, curr_total_jiff);
    buf_puts(&pb, ",\"procs\":{");
    for (int i = 0; i < cj_cnt; i++) {
        if (i > 0) buf_putc(&pb, ',');
        char kbuf[24];
        snprintf(kbuf, sizeof(kbuf), "\"%d\":", curr_jiffs[i].pid);
        buf_puts(&pb, kbuf);
        buf_put_u64(&pb, curr_jiffs[i].jiff);
    }
    buf_puts(&pb, "}}");
    write_file_atomic(PROC_CPU_STATE_FILE, pb.data, pb.len);
    free(pb.data);

    if (proc_cnt > 1) qsort(procs, (size_t)proc_cnt, sizeof(ProcEntry), cmp_proc_rank);
    int limit = proc_cnt < 12 ? proc_cnt : 12;

    buf_putc(b, '[');
    for (int i = 0; i < limit; i++) {
        if (i > 0) buf_putc(b, ',');
        buf_puts(b, "{\"pid\":");
        buf_put_i64(b, procs[i].pid);
        buf_puts(b, ",\"user\":");
        buf_put_json_str(b, procs[i].user);
        buf_puts(b, ",\"command\":");
        buf_put_json_str(b, procs[i].command);
        buf_puts(b, ",\"cpuPercent\":");
        buf_put_fixed(b, procs[i].cpu_tenths, 10);
        buf_puts(b, ",\"memMb\":");
        buf_put_fixed(b, procs[i].mem_tenths, 10);
        buf_puts(b, ",\"state\":");
        buf_put_json_str(b, procs[i].state);
        buf_putc(b, '}');
    }
    buf_putc(b, ']');

    free(prev_procs);
    free(procs);
    free(curr_jiffs);
}

/* ---------------- 10. ARP, DHCP Leases, Static Leases & LuCI Paths ---------------- */

static bool file_exists_path(const char *path) {
    return access(path, F_OK) == 0;
}

static bool normalize_mac_colon(const char *raw, char out[18]) {
    if (!raw) return false;
    /* Find first xx:xx:xx:xx:xx:xx or xx-xx-xx-xx-xx-xx token */
    for (const char *p = raw; *p; p++) {
        if (!isxdigit((unsigned char)p[0])) continue;
        if (strlen(p) < 17) break;
        char sep = p[2];
        if (sep != ':' && sep != '-') continue;
        bool ok = true;
        for (int g = 0; g < 6; g++) {
            int off = g * 3;
            if (!isxdigit((unsigned char)p[off]) || !isxdigit((unsigned char)p[off + 1])) {
                ok = false; break;
            }
            if (g < 5 && p[off + 2] != sep) {
                ok = false; break;
            }
        }
        if (ok) {
            for (int g = 0; g < 6; g++) {
                int off = g * 3;
                out[off]     = (char)toupper((unsigned char)p[off]);
                out[off + 1] = (char)toupper((unsigned char)p[off + 1]);
                if (g < 5) out[off + 2] = ':';
            }
            out[17] = '\0';
            return true;
        }
    }
    return false;
}

static bool is_valid_unicast_ipv4(const char *ip) {
    unsigned a = 0, b = 0, c = 0, d = 0;
    char extra = 0;
    if (sscanf(ip, "%u.%u.%u.%u%c", &a, &b, &c, &d, &extra) != 4) return false;
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a == 0 || a == 127 || a >= 224) return false; /* unspecified, loopback, multicast/broadcast */
    if (d == 255) return false; /* subnet broadcast */
    return true;
}

/* Linux RTNETLINK ABI structs for zero-fork RTM_GETNEIGH (accurate NUD reachability) */
typedef struct {
    uint16_t nl_family;
    uint16_t nl_pad;
    uint32_t nl_pid;
    uint32_t nl_groups;
} tel_sockaddr_nl_t;

typedef struct {
    uint32_t nlmsg_len;
    uint16_t nlmsg_type;
    uint16_t nlmsg_flags;
    uint32_t nlmsg_seq;
    uint32_t nlmsg_pid;
} tel_nlmsghdr_t;

typedef struct {
    uint8_t  ndm_family;
    uint8_t  ndm_pad1;
    uint16_t ndm_pad2;
    int32_t  ndm_ifindex;
    uint16_t ndm_state;
    uint8_t  ndm_flags;
    uint8_t  ndm_type;
} tel_ndmsg_t;

typedef struct {
    uint16_t rta_len;
    uint16_t rta_type;
} tel_rtattr_t;

typedef struct {
    int32_t ifindex;
    char    name[48];
} IfIndexMap;

static int load_ifindex_map(IfIndexMap *map, int max_items) {
    int cnt = 0;
    DIR *d = opendir("/sys/class/net");
    if (!d) return 0;
    struct dirent *de;
    while ((de = readdir(d)) != NULL && cnt < max_items) {
        if (de->d_name[0] == '.') continue;
        char path[128], buf[32];
        snprintf(path, sizeof(path), "/sys/class/net/%s/ifindex", de->d_name);
        if (read_file_buf(path, buf, sizeof(buf)) <= 0) continue;
        int64_t idx = 0;
        if (parse_i64_str(buf, &idx) && idx > 0) {
            map[cnt].ifindex = (int32_t)idx;
            snprintf(map[cnt].name, sizeof(map[cnt].name), "%s", de->d_name);
            cnt++;
        }
    }
    closedir(d);
    return cnt;
}

static const char *lookup_ifindex_name(const IfIndexMap *map, int cnt, int32_t idx) {
    for (int i = 0; i < cnt; i++) {
        if (map[i].ifindex == idx) return map[i].name;
    }
    return "";
}

static const char *nud_state_name(uint16_t st) {
    if (st & 0x02U) return "REACHABLE";
    if (st & 0x08U) return "DELAY";
    if (st & 0x10U) return "PROBE";
    if (st & 0x80U) return "PERMANENT";
    if (st & 0x04U) return "STALE";
    if (st & 0x20U) return "FAILED";
    if (st & 0x01U) return "INCOMPLETE";
    if (st & 0x40U) return "NOARP";
    return "UNKNOWN";
}

static bool emit_arp_via_netlink(Buf *b) {
    int fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_ROUTE);
    if (fd < 0) return false;
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0) (void)fcntl(fd, F_SETFL, fl | O_NONBLOCK);

    tel_sockaddr_nl_t sa;
    memset(&sa, 0, sizeof(sa));
    sa.nl_family = AF_NETLINK;
    if (bind(fd, (struct sockaddr *)&sa, sizeof(sa)) != 0) {
        close(fd);
        return false;
    }

    struct {
        tel_nlmsghdr_t nh;
        tel_ndmsg_t    ndm;
    } req;
    memset(&req, 0, sizeof(req));
    req.nh.nlmsg_len = sizeof(req);
    req.nh.nlmsg_type = 30;      /* RTM_GETNEIGH */
    req.nh.nlmsg_flags = 0x0301; /* NLM_F_REQUEST | NLM_F_DUMP */
    req.nh.nlmsg_seq = 1;
    req.ndm.ndm_family = 2;      /* AF_INET */

    tel_sockaddr_nl_t kdst;
    memset(&kdst, 0, sizeof(kdst));
    kdst.nl_family = AF_NETLINK;
    if (sendto(fd, &req, sizeof(req), 0, (struct sockaddr *)&kdst, sizeof(kdst)) != (ssize_t)sizeof(req)) {
        close(fd);
        return false;
    }

    IfIndexMap ifmap[64];
    int ifcnt = load_ifindex_map(ifmap, 64);

    buf_putc(b, '[');
    int emitted = 0;
    bool done = false;
    uint8_t rbuf[16384];

    for (int iter = 0; iter < 32 && !done; iter++) {
        struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
        int pr = poll(&pfd, 1, 200);
        if (pr <= 0) {
            if (pr < 0 && errno == EINTR) continue;
            break;
        }
        ssize_t rlen = recv(fd, rbuf, sizeof(rbuf), 0);
        if (rlen <= 0) {
            if (rlen < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            break;
        }
        size_t off = 0;
        while (off + sizeof(tel_nlmsghdr_t) <= (size_t)rlen) {
            tel_nlmsghdr_t nh;
            memcpy(&nh, rbuf + off, sizeof(nh));
            if (nh.nlmsg_len < sizeof(tel_nlmsghdr_t) || off + nh.nlmsg_len > (size_t)rlen) break;
            if (nh.nlmsg_type == 3) { /* NLMSG_DONE */
                done = true;
                break;
            }
            if (nh.nlmsg_type == 2) { /* NLMSG_ERROR */
                done = true;
                break;
            }
            if (nh.nlmsg_type == 28 && nh.nlmsg_len >= sizeof(tel_nlmsghdr_t) + sizeof(tel_ndmsg_t)) { /* RTM_NEWNEIGH */
                tel_ndmsg_t ndm;
                memcpy(&ndm, rbuf + off + sizeof(tel_nlmsghdr_t), sizeof(ndm));
                if (ndm.ndm_family == 2) {
                    const char *dev = lookup_ifindex_name(ifmap, ifcnt, ndm.ndm_ifindex);
                    char ip[24] = "", mac[18] = "";
                    size_t aoff = off + sizeof(tel_nlmsghdr_t) + sizeof(tel_ndmsg_t);
                    size_t aend = off + nh.nlmsg_len;
                    while (aoff + sizeof(tel_rtattr_t) <= aend) {
                        tel_rtattr_t rta;
                        memcpy(&rta, rbuf + aoff, sizeof(rta));
                        if (rta.rta_len < sizeof(tel_rtattr_t) || aoff + rta.rta_len > aend) break;
                        const uint8_t *v = rbuf + aoff + sizeof(tel_rtattr_t);
                        size_t vlen = (size_t)(rta.rta_len - sizeof(tel_rtattr_t));
                        if (rta.rta_type == 1 && vlen == 4) { /* NDA_DST */
                            snprintf(ip, sizeof(ip), "%u.%u.%u.%u", v[0], v[1], v[2], v[3]);
                        } else if (rta.rta_type == 2 && vlen == 6) { /* NDA_LLADDR */
                            snprintf(mac, sizeof(mac), "%02X:%02X:%02X:%02X:%02X:%02X",
                                     v[0], v[1], v[2], v[3], v[4], v[5]);
                        }
                        size_t step = (size_t)((rta.rta_len + 3U) & ~3U);
                        if (step == 0) break;
                        aoff += step;
                    }
                    bool reachable = (ndm.ndm_state & (0x02U | 0x08U | 0x10U | 0x80U)) != 0;
                    const char *st_name = nud_state_name(ndm.ndm_state);
                    const char *flags_str = (reachable || (ndm.ndm_state & 0x04U)) ? "0x2" : "0x0";
                    if (dev[0] && ip[0] && is_valid_unicast_ipv4(ip) &&
                        mac[0] && strcmp(mac, "00:00:00:00:00:00") != 0 &&
                        !(ndm.ndm_state & (0x20U | 0x01U | 0x40U))) {
                        if (emitted > 0) buf_putc(b, ',');
                        buf_puts(b, "{\"ip\":");
                        buf_put_json_str(b, ip);
                        buf_puts(b, ",\"mac\":");
                        buf_put_json_str(b, mac);
                        buf_puts(b, ",\"device\":");
                        buf_put_json_str(b, dev);
                        buf_puts(b, ",\"flags\":");
                        buf_put_json_str(b, flags_str);
                        buf_puts(b, ",\"state\":");
                        buf_put_json_str(b, st_name);
                        buf_puts(b, ",\"reachable\":");
                        buf_puts(b, reachable ? "true" : "false");
                        buf_putc(b, '}');
                        emitted++;
                    }
                }
            }
            size_t step = (size_t)((nh.nlmsg_len + 3U) & ~3U);
            if (step == 0) break;
            off += step;
        }
    }

    close(fd);
    buf_putc(b, ']');
    return true;
}

static void emit_arp_json(Buf *b) {
    if (emit_arp_via_netlink(b)) return;

    buf_putc(b, '[');
    char *raw = read_file_alloc("/proc/net/arp", 131072, NULL);
    int emitted = 0;
    if (raw) {
        char *p = raw;
        bool first = true;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);
            if (first) { first = false; continue; }

            char ip[64], hwtype[16], flags[16], hwaddr[32], mask[32], dev[48];
            if (sscanf(line, "%63s %15s %15s %31s %31s %47s",
                       ip, hwtype, flags, hwaddr, mask, dev) == 6) {
                if (strcmp(flags, "0x0") == 0) continue;
                if (!is_valid_unicast_ipv4(ip)) continue;
                char mac[18];
                if (!normalize_mac_colon(hwaddr, mac)) continue;
                if (strcmp(mac, "00:00:00:00:00:00") == 0) continue;

                if (emitted > 0) buf_putc(b, ',');
                buf_puts(b, "{\"ip\":");
                buf_put_json_str(b, ip);
                buf_puts(b, ",\"mac\":");
                buf_put_json_str(b, mac);
                buf_puts(b, ",\"device\":");
                buf_put_json_str(b, dev);
                buf_puts(b, ",\"flags\":");
                buf_put_json_str(b, flags);
                buf_puts(b, ",\"state\":\"REACHABLE\",\"reachable\":true");
                buf_putc(b, '}');
                emitted++;
            }
        }
        free(raw);
    }
    buf_putc(b, ']');
}

static void emit_dhcp_leases_json(Buf *b) {
    buf_putc(b, '[');
    char *raw = read_file_alloc("/tmp/dhcp.leases", 131072, NULL);
    int emitted = 0;
    if (raw) {
        char *p = raw;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            char exp_s[32], mac_raw[32], ip[64], host[128];
            if (sscanf(line, "%31s %31s %63s %127s", exp_s, mac_raw, ip, host) >= 4) {
                uint64_t exp = 0;
                if (!parse_u64_str(exp_s, &exp)) continue;
                char mac[18];
                if (!normalize_mac_colon(mac_raw, mac)) continue;
                const char *hname = (strcmp(host, "*") == 0 || !host[0]) ? ip : host;

                if (emitted > 0) buf_putc(b, ',');
                buf_puts(b, "{\"expires\":");
                buf_put_u64(b, exp);
                buf_puts(b, ",\"mac\":");
                buf_put_json_str(b, mac);
                buf_puts(b, ",\"ip\":");
                buf_put_json_str(b, ip);
                buf_puts(b, ",\"hostname\":");
                buf_put_json_str(b, hname);
                buf_putc(b, '}');
                emitted++;
            }
        }
        free(raw);
    }
    buf_putc(b, ']');
}

static void extract_uci_value(const char *s, char *out, size_t out_sz) {
    while (*s && isspace((unsigned char)*s)) s++;
    size_t i = 0;
    if (*s == '\'') {
        s++;
        while (*s && i + 1 < out_sz) {
            if (*s == '\'') {
                if (strncmp(s, "'\\''", 4) == 0) {
                    out[i++] = '\'';
                    s += 4;
                    continue;
                }
                break;
            }
            out[i++] = *s++;
        }
    } else if (*s == '"') {
        s++;
        while (*s && *s != '"' && i + 1 < out_sz) {
            if (*s == '\\' && s[1]) s++;
            out[i++] = *s++;
        }
    } else {
        while (*s && !isspace((unsigned char)*s) && *s != '#' && i + 1 < out_sz) {
            out[i++] = *s++;
        }
    }
    out[i] = '\0';
}

typedef struct {
    char section_id[64];
    char mac[20];
    char ip[64];
    char name[96];
    bool ignore;
    char _pad[3];
} DhcpHostRec;

static void emit_dhcp_config_and_static_leases(Buf *b) {
    DhcpHostRec *hosts = (DhcpHostRec *)malloc(256 * sizeof(DhcpHostRec));
    int hcnt = 0;

    char lan_sec[64] = "";
    char first_dhcp_sec[64] = "";
    bool lan_dyn = true;
    bool first_dhcp_dyn = true;

    char *raw = read_file_alloc("/etc/config/dhcp", 131072, NULL);
    if (raw && hosts) {
        int host_idx = 0;
        int dhcp_idx = 0;
        int cur_mode = 0; /* 0=other, 1=host, 2=dhcp */
        DhcpHostRec cur_host;
        memset(&cur_host, 0, sizeof(cur_host));

        char cur_dhcp_sec[64] = "";
        char cur_dhcp_iface[64] = "";
        bool cur_dhcp_dyn = true;

        char *p = raw;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            char *t = trim_inplace(line);
            if (!*t || *t == '#') continue;

            if (strncmp(t, "config", 6) == 0 && isspace((unsigned char)t[6])) {
                /* Flush previous section */
                if (cur_mode == 1 && cur_host.mac[0] && hcnt < 256) {
                    hosts[hcnt++] = cur_host;
                } else if (cur_mode == 2 && cur_dhcp_sec[0]) {
                    if (!first_dhcp_sec[0]) {
                        snprintf(first_dhcp_sec, sizeof(first_dhcp_sec), "%s", cur_dhcp_sec);
                        first_dhcp_dyn = cur_dhcp_dyn;
                    }
                    if (!lan_sec[0] && strcmp(cur_dhcp_iface, "lan") == 0) {
                        snprintf(lan_sec, sizeof(lan_sec), "%s", cur_dhcp_sec);
                        lan_dyn = cur_dhcp_dyn;
                    }
                }

                cur_mode = 0;
                const char *q = t + 6;
                while (*q && isspace((unsigned char)*q)) q++;
                char stype[32] = "", sname[64] = "";
                size_t si = 0;
                while (*q && !isspace((unsigned char)*q) && si + 1 < sizeof(stype)) stype[si++] = *q++;
                stype[si] = '\0';
                while (*q && isspace((unsigned char)*q)) q++;
                if (*q && *q != '#') extract_uci_value(q, sname, sizeof(sname));

                if (strcmp(stype, "host") == 0) {
                    cur_mode = 1;
                    memset(&cur_host, 0, sizeof(cur_host));
                    if (sname[0]) snprintf(cur_host.section_id, sizeof(cur_host.section_id), "%s", sname);
                    else snprintf(cur_host.section_id, sizeof(cur_host.section_id), "@host[%d]", host_idx);
                    host_idx++;
                } else if (strcmp(stype, "dhcp") == 0) {
                    cur_mode = 2;
                    cur_dhcp_iface[0] = '\0';
                    cur_dhcp_dyn = true;
                    if (sname[0]) snprintf(cur_dhcp_sec, sizeof(cur_dhcp_sec), "%s", sname);
                    else snprintf(cur_dhcp_sec, sizeof(cur_dhcp_sec), "@dhcp[%d]", dhcp_idx);
                    dhcp_idx++;
                }
            } else if ((strncmp(t, "option", 6) == 0 && isspace((unsigned char)t[6])) ||
                       (strncmp(t, "list", 4) == 0 && isspace((unsigned char)t[4]))) {
                const char *q = (t[0] == 'o') ? (t + 6) : (t + 4);
                while (*q && isspace((unsigned char)*q)) q++;
                char key[32] = "", val[128] = "";
                size_t ki = 0;
                while (*q && !isspace((unsigned char)*q) && ki + 1 < sizeof(key)) key[ki++] = *q++;
                key[ki] = '\0';
                extract_uci_value(q, val, sizeof(val));

                if (cur_mode == 1) {
                    if (strcmp(key, "mac") == 0 && !cur_host.mac[0]) {
                        char mac[18];
                        if (normalize_mac_colon(val, mac)) {
                            snprintf(cur_host.mac, sizeof(cur_host.mac), "%s", mac);
                        }
                    } else if (strcmp(key, "ip") == 0) {
                        snprintf(cur_host.ip, sizeof(cur_host.ip), "%s", val);
                    } else if (strcmp(key, "name") == 0) {
                        snprintf(cur_host.name, sizeof(cur_host.name), "%s", val);
                    } else if (strcmp(key, "ignore") == 0) {
                        for (char *c = val; *c; c++) *c = (char)tolower((unsigned char)*c);
                        cur_host.ignore = (strcmp(val, "1") == 0 || strcmp(val, "true") == 0 || strcmp(val, "yes") == 0);
                    }
                } else if (cur_mode == 2) {
                    if (strcmp(key, "interface") == 0) {
                        snprintf(cur_dhcp_iface, sizeof(cur_dhcp_iface), "%s", val);
                    } else if (strcmp(key, "dynamicdhcp") == 0) {
                        cur_dhcp_dyn = (strcmp(val, "0") != 0);
                    }
                }
            }
        }
        /* Flush last section */
        if (cur_mode == 1 && cur_host.mac[0] && hcnt < 256) {
            hosts[hcnt++] = cur_host;
        } else if (cur_mode == 2 && cur_dhcp_sec[0]) {
            if (!first_dhcp_sec[0]) {
                snprintf(first_dhcp_sec, sizeof(first_dhcp_sec), "%s", cur_dhcp_sec);
                first_dhcp_dyn = cur_dhcp_dyn;
            }
            if (!lan_sec[0] && strcmp(cur_dhcp_iface, "lan") == 0) {
                snprintf(lan_sec, sizeof(lan_sec), "%s", cur_dhcp_sec);
                lan_dyn = cur_dhcp_dyn;
            }
        }
    }
    free(raw);

    const char *final_lan_sec = lan_sec[0] ? lan_sec : (first_dhcp_sec[0] ? first_dhcp_sec : "lan");
    bool final_dyn = lan_sec[0] ? lan_dyn : first_dhcp_dyn;

    /* Emit staticLeases (non-ignored hosts with mac + ip) */
    buf_puts(b, ",\"staticLeases\":[");
    int s_emitted = 0;
    for (int i = 0; i < hcnt; i++) {
        if (hosts[i].ignore || !hosts[i].ip[0]) continue;
        if (s_emitted > 0) buf_putc(b, ',');
        buf_puts(b, "{\"sectionId\":");
        buf_put_json_str(b, hosts[i].section_id);
        buf_puts(b, ",\"mac\":");
        buf_put_json_str(b, hosts[i].mac);
        buf_puts(b, ",\"ip\":");
        buf_put_json_str(b, hosts[i].ip);
        if (hosts[i].name[0]) {
            buf_puts(b, ",\"name\":");
            buf_put_json_str(b, hosts[i].name);
        }
        buf_putc(b, '}');
        s_emitted++;
    }
    buf_putc(b, ']');

    /* Emit dhcpConfig (lanSection, dynamicDhcp, ignoredHosts) to eliminate uci show/get forks */
    buf_puts(b, ",\"dhcpConfig\":{\"lanSection\":");
    buf_put_json_str(b, final_lan_sec);
    buf_puts(b, ",\"dynamicDhcp\":");
    buf_puts(b, final_dyn ? "true" : "false");
    buf_puts(b, ",\"ignoredHosts\":[");
    int ig_emitted = 0;
    for (int i = 0; i < hcnt; i++) {
        if (!hosts[i].ignore) continue;
        if (ig_emitted > 0) buf_putc(b, ',');
        buf_puts(b, "{\"sectionId\":");
        buf_put_json_str(b, hosts[i].section_id);
        buf_puts(b, ",\"mac\":");
        buf_put_json_str(b, hosts[i].mac);
        if (hosts[i].name[0]) {
            buf_puts(b, ",\"name\":");
            buf_put_json_str(b, hosts[i].name);
        }
        buf_puts(b, ",\"ignore\":true}");
        ig_emitted++;
    }
    buf_puts(b, "]}");

    free(hosts);
}

static void emit_luci_paths_json(Buf *b) {
    char *status_menu = read_file_alloc("/usr/share/luci/menu.d/luci-mod-status.json", 65536, NULL);
    char *system_menu = read_file_alloc("/usr/share/luci/menu.d/luci-mod-system.json", 65536, NULL);

    bool has_ip_pkg = file_exists_path("/usr/libexec/ip-tiny") || file_exists_path("/usr/libexec/ip-full");
    const char *routes = (status_menu && strstr(status_menu, "\"admin/status/routesj\"") && has_ip_pkg)
        ? "/cgi-bin/luci/admin/status/routesj"
        : "/cgi-bin/luci/admin/status/routes";

    const char *syslog = (status_menu && strstr(status_menu, "\"admin/status/logs/syslog\""))
        ? "/cgi-bin/luci/admin/status/logs/syslog"
        : "/cgi-bin/luci/admin/status/syslog";

    bool has_mounts = file_exists_path("/sbin/block") &&
        (!system_menu || !system_menu[0] || strstr(system_menu, "\"admin/system/mounts\"") != NULL);
    const char *mounts = has_mounts
        ? "/cgi-bin/luci/admin/system/mounts"
        : "/cgi-bin/luci/admin/system/system";

    bool has_mwan3 = file_exists_path("/usr/share/luci/menu.d/luci-app-mwan3.json");
    bool has_mm = file_exists_path("/usr/share/luci/menu.d/luci-proto-modemmanager.json") ||
                  file_exists_path("/usr/share/luci/menu.d/luci-app-modemmanager.json");
    bool has_wireless = file_exists_path("/etc/config/wireless");
    bool has_ttyd = file_exists_path("/usr/bin/ttyd");

    buf_puts(b, "{\"routes\":");          buf_put_json_str(b, routes);
    buf_puts(b, ",\"syslog\":");          buf_put_json_str(b, syslog);
    buf_puts(b, ",\"mounts\":");          buf_put_json_str(b, mounts);
    buf_puts(b, ",\"modem\":\"/cgi-bin/luci/admin/status/modemmanager\"");
    buf_puts(b, ",\"hasMounts\":");       buf_puts(b, has_mounts ? "true" : "false");
    buf_puts(b, ",\"hasMwan3\":");        buf_puts(b, has_mwan3 ? "true" : "false");
    buf_puts(b, ",\"hasModemManager\":"); buf_puts(b, has_mm ? "true" : "false");
    buf_puts(b, ",\"hasWireless\":");     buf_puts(b, has_wireless ? "true" : "false");
    buf_puts(b, ",\"hasTtyd\":");         buf_puts(b, has_ttyd ? "true" : "false");
    buf_putc(b, '}');

    free(status_menu);
    free(system_menu);
}

/* ---------------- 11. Linux Bridge FDB (Zero-Fork /sys/class/net/br-lan/brforward) ---------------- */

typedef struct {
    int port_id;
    uint16_t port_no;
    bool is_wireless;
    bool link_up;
    char device[48];
    char label[48];
} BridgeMember;

typedef struct {
    uint8_t mac_addr[6];
    uint8_t port_no;
    uint8_t is_local;
    uint32_t ageing_timer_value;
    uint8_t port_hi;
    uint8_t pad0;
    uint16_t unused;
} KernelFdbEntry;

_Static_assert(sizeof(KernelFdbEntry) == 16, "KernelFdbEntry must be 16 bytes");

static bool is_wireless_bridge_dev(const char *dev) {
    if (!dev || !dev[0]) return true;
    if (strncmp(dev, "phy", 3) == 0 ||
        strncmp(dev, "wlan", 4) == 0 ||
        strncmp(dev, "ath", 3) == 0 ||
        (strncmp(dev, "ra", 2) == 0 && isdigit((unsigned char)dev[2]))) {
        return true;
    }
    char path[128];
    snprintf(path, sizeof(path), "/sys/class/net/%s/wireless", dev);
    if (file_exists_path(path)) return true;
    snprintf(path, sizeof(path), "/sys/class/net/%s/phy80211", dev);
    if (file_exists_path(path)) return true;
    return false;
}

static void emit_bridge_fdb_json(Buf *b) {
    BridgeMember members[64];
    int mcnt = 0;

    DIR *bd = opendir("/sys/class/net/br-lan/brif");
    if (bd) {
        struct dirent *de;
        while ((de = readdir(bd)) != NULL && mcnt < 64) {
            if (de->d_name[0] == '.') continue;
            char ppath[160], pbuf[32];
            snprintf(ppath, sizeof(ppath), "/sys/class/net/br-lan/brif/%s/port_no", de->d_name);
            if (read_file_buf(ppath, pbuf, sizeof(pbuf)) <= 0) continue;

            char *endp = NULL;
            long pno = strtol(trim_inplace(pbuf), &endp, 0);
            if (endp == pbuf || pno <= 0 || pno > 65535) continue;

            BridgeMember *m = &members[mcnt++];
            memset(m, 0, sizeof(*m));
            snprintf(m->device, sizeof(m->device), "%s", de->d_name);
            m->port_no = (uint16_t)pno;
            m->is_wireless = is_wireless_bridge_dev(de->d_name);

            char cpath[160], cbuf[16];
            snprintf(cpath, sizeof(cpath), "/sys/class/net/%s/carrier", de->d_name);
            if (read_file_buf(cpath, cbuf, sizeof(cbuf)) > 0) {
                m->link_up = (strcmp(trim_inplace(cbuf), "1") == 0);
            } else {
                m->link_up = true; /* fallback if carrier sysfs unavailable */
            }

            if (strncmp(de->d_name, "eth", 3) == 0 && isdigit((unsigned char)de->d_name[3])) {
                uint64_t n = 0;
                if (parse_u64_str(de->d_name + 3, &n)) {
                    m->port_id = (int)n + 1;
                    snprintf(m->label, sizeof(m->label), "GE%d", m->port_id);
                } else {
                    m->port_id = (int)pno;
                    snprintf(m->label, sizeof(m->label), "%s", de->d_name);
                }
            } else if (strncmp(de->d_name, "lan", 3) == 0 && isdigit((unsigned char)de->d_name[3])) {
                uint64_t n = 0;
                if (parse_u64_str(de->d_name + 3, &n)) {
                    m->port_id = (int)n;
                } else {
                    m->port_id = (int)pno;
                }
                snprintf(m->label, sizeof(m->label), "%s", de->d_name);
            } else {
                m->port_id = (int)pno;
                snprintf(m->label, sizeof(m->label), "%s", de->d_name);
            }
        }
        closedir(bd);
    }

    buf_putc(b, '{');
    if (mcnt > 0) {
        int fd = open("/sys/class/net/br-lan/brforward", O_RDONLY | O_CLOEXEC);
        if (fd >= 0) {
            uint8_t seen_macs[256][6];
            int emitted = 0;
            KernelFdbEntry chunk[64];

            while (emitted < 256) {
                ssize_t r = read(fd, chunk, sizeof(chunk));
                if (r < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                if (r < (ssize_t)sizeof(KernelFdbEntry)) break;

                int nrec = (int)(r / (ssize_t)sizeof(KernelFdbEntry));
                for (int i = 0; i < nrec && emitted < 256; i++) {
                    const KernelFdbEntry *e = &chunk[i];
                    if (e->is_local != 0) continue;

                    bool all_zero = true;
                    for (int k = 0; k < 6; k++) {
                        if (e->mac_addr[k] != 0) { all_zero = false; break; }
                    }
                    if (all_zero) continue;

                    uint16_t pno = (uint16_t)e->port_no | (uint16_t)((uint16_t)e->port_hi << 8);
                    const BridgeMember *bm = NULL;
                    for (int j = 0; j < mcnt; j++) {
                        if (members[j].port_no == pno) { bm = &members[j]; break; }
                    }
                    if (!bm || bm->is_wireless || !bm->link_up) continue;

                    bool dup = false;
                    for (int s = 0; s < emitted; s++) {
                        if (memcmp(seen_macs[s], e->mac_addr, 6) == 0) { dup = true; break; }
                    }
                    if (dup) continue;
                    memcpy(seen_macs[emitted], e->mac_addr, 6);

                    char mac_str[18];
                    snprintf(mac_str, sizeof(mac_str), "%02X:%02X:%02X:%02X:%02X:%02X",
                             e->mac_addr[0], e->mac_addr[1], e->mac_addr[2],
                             e->mac_addr[3], e->mac_addr[4], e->mac_addr[5]);

                    if (emitted > 0) buf_putc(b, ',');
                    buf_put_json_str(b, mac_str);
                    buf_puts(b, ":{\"device\":");
                    buf_put_json_str(b, bm->device);
                    buf_puts(b, ",\"port\":");
                    buf_put_i64(b, bm->port_id);
                    buf_puts(b, ",\"label\":");
                    buf_put_json_str(b, bm->label);
                    buf_puts(b, ",\"ageSec\":");
                    buf_put_u64(b, (uint64_t)(e->ageing_timer_value / 100U));
                    buf_putc(b, '}');
                    emitted++;
                }
            }
            close(fd);
        }
    }
    buf_putc(b, '}');
}

/* ---------------- 12. /etc/hosts & /tmp/dashboard-wan-sources.json ---------------- */

static void emit_hosts_json(Buf *b) {
    buf_putc(b, '{');
    char *raw = read_file_alloc("/etc/hosts", 65536, NULL);
    if (raw) {
        char seen_ips[128][24];
        int emitted = 0;
        char *p = raw;
        while (*p && emitted < 128) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; }
            else p += strlen(p);

            char *hash = strchr(line, '#');
            if (hash) *hash = '\0';
            char *t = trim_inplace(line);
            if (!*t) continue;

            char ip[64], host[128];
            if (sscanf(t, "%63s %127s", ip, host) == 2) {
                if (!is_valid_unicast_ipv4(ip) || !host[0]) continue;
                bool dup = false;
                for (int i = 0; i < emitted; i++) {
                    if (strcmp(seen_ips[i], ip) == 0) { dup = true; break; }
                }
                if (dup) continue;
                snprintf(seen_ips[emitted], sizeof(seen_ips[emitted]), "%s", ip);
                if (emitted > 0) buf_putc(b, ',');
                buf_put_json_str(b, ip);
                buf_putc(b, ':');
                buf_put_json_str(b, host);
                emitted++;
            }
        }
        free(raw);
    }
    buf_putc(b, '}');
}

static void emit_wan_sources_json(Buf *b) {
    char *raw = read_file_alloc("/tmp/dashboard-wan-sources.json", 65536, NULL);
    if (raw) {
        const char *p = strstr(raw, "\"sources\"");
        if (p) {
            p = strchr(p + 9, ':');
            if (p) {
                p = json_skip_ws(p + 1);
                if (*p == '{') {
                    const char *start = p;
                    const char *end = p;
                    json_skip_value(&end);
                    if (end > start + 1 && end[-1] == '}') {
                        buf_putn(b, start, (size_t)(end - start));
                        free(raw);
                        return;
                    }
                }
            }
        }
        free(raw);
    }
    buf_puts(b, "{}");
}

static void emit_local_macs_json(Buf *b) {
    buf_putc(b, '[');
    DIR *d = opendir("/sys/class/net");
    if (d) {
        char seen[32][18];
        int emitted = 0;
        struct dirent *de;
        while ((de = readdir(d)) != NULL && emitted < 32) {
            if (de->d_name[0] == '.') continue;
            char path[128], raw[64];
            snprintf(path, sizeof(path), "/sys/class/net/%s/address", de->d_name);
            if (read_file_buf(path, raw, sizeof(raw)) <= 0) continue;
            char mac[18];
            if (!normalize_mac_colon(raw, mac)) continue;
            if (strcmp(mac, "00:00:00:00:00:00") == 0) continue;
            bool dup = false;
            for (int i = 0; i < emitted; i++) {
                if (strcmp(seen[i], mac) == 0) { dup = true; break; }
            }
            if (dup) continue;
            snprintf(seen[emitted], 18, "%s", mac);
            if (emitted > 0) buf_putc(b, ',');
            buf_put_json_str(b, mac);
            emitted++;
        }
        closedir(d);
    }
    buf_putc(b, ']');
}

static void emit_neighbors_json(Buf *b) {
    char *raw = read_file_alloc("/tmp/dashboard-neighbors.json", 131072, NULL);
    if (raw) {
        const char *p = strstr(raw, "\"neighbors\"");
        if (p) {
            p = strchr(p + 11, ':');
            if (p) {
                p = json_skip_ws(p + 1);
                if (*p == '[') {
                    const char *start = p;
                    const char *end = p;
                    json_skip_value(&end);
                    if (end > start + 1 && end[-1] == ']') {
                        buf_putn(b, start, (size_t)(end - start));
                        free(raw);
                        return;
                    }
                }
            }
        }
        free(raw);
    }
    buf_puts(b, "[]");
}

/* ---------------- Main ---------------- */

int main(void) {
    CpuInfo ci;
    collect_cpu_info(&ci);

    Buf out;
    buf_init(&out, 32768);

    buf_puts(&out, "{\"cpu\":{");
    buf_puts(&out, "\"cpuUsagePercent\":");   buf_put_i64(&out, ci.cpu_usage_percent);
    buf_puts(&out, ",\"cpuModel\":");         buf_put_json_str(&out, ci.cpu_model);
    buf_puts(&out, ",\"cpuArch\":");          buf_put_json_str(&out, ci.cpu_arch);
    buf_puts(&out, ",\"cpuPhysicalCores\":"); buf_put_i64(&out, ci.cpu_physical_cores);
    buf_puts(&out, ",\"cpuThreads\":");       buf_put_i64(&out, ci.cpu_threads);
    buf_puts(&out, ",\"cpuCores\":");         buf_put_i64(&out, ci.cpu_threads);
    buf_puts(&out, ",\"cpuFreqMhz\":");       buf_put_i64(&out, ci.cpu_freq_mhz);
    buf_puts(&out, ",\"cpuFeatures\":[");
    for (int i = 0; i < ci.feature_count; i++) {
        if (i > 0) buf_putc(&out, ',');
        buf_put_json_str(&out, ci.features[i]);
    }
    buf_puts(&out, "],\"loadAverage\":[");
    for (int i = 0; i < 3; i++) {
        if (i > 0) buf_putc(&out, ',');
        buf_put_fixed(&out, ci.load100[i], 100);
    }
    buf_puts(&out, "],\"uptimeSeconds\":");   buf_put_u64(&out, ci.uptime_sec);
    buf_putc(&out, '}');

    buf_puts(&out, ",\"time\":");
    emit_time_json(&out);

    buf_puts(&out, ",\"thermals\":");
    emit_thermals_json(&out);

    buf_puts(&out, ",\"memory\":");
    emit_memory_json(&out);

    buf_puts(&out, ",\"storage\":");
    emit_storage_json(&out);

    NetRateBps net_bps[128];
    int net_bps_cnt = 0;
    buf_puts(&out, ",\"netRates\":");
    emit_net_rates_json(&out, net_bps, &net_bps_cnt, 128);

    buf_puts(&out, ",\"switchPorts\":");
    emit_switch_ports_json(&out, net_bps, net_bps_cnt);

    buf_puts(&out, ",\"conntrack\":");
    emit_conntrack_json(&out);

    buf_puts(&out, ",\"processes\":");
    emit_processes_json(&out, ci.cpu_threads, ci.total_jiffies_all);

    buf_puts(&out, ",\"arp\":");
    emit_arp_json(&out);

    buf_puts(&out, ",\"dhcpLeases\":");
    emit_dhcp_leases_json(&out);

    emit_dhcp_config_and_static_leases(&out);

    buf_puts(&out, ",\"luciPaths\":");
    emit_luci_paths_json(&out);

    buf_puts(&out, ",\"bridgeFdb\":");
    emit_bridge_fdb_json(&out);

    buf_puts(&out, ",\"hosts\":");
    emit_hosts_json(&out);

    buf_puts(&out, ",\"wanSources\":");
    emit_wan_sources_json(&out);

    buf_puts(&out, ",\"localMacs\":");
    emit_local_macs_json(&out);

    buf_puts(&out, ",\"neighbors\":");
    emit_neighbors_json(&out);

    buf_puts(&out, "}\n");

    write_all_fd(STDOUT_FILENO, out.data, out.len);
    free(out.data);
    return 0;
}
