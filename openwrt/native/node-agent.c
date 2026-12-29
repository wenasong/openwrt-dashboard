/*
 * node-agent.c - Ultra-lightweight standalone C23 telemetry HTTP agent (<2 MB RSS)
 * Compiled with FTLC (-O3 -march=x86-64 -mno-fma -mno-avx) for Linux x86_64 servers.
 * Pure integer/SSE2 arithmetic (zero libm, zero AVX/FMA/BMI2, zero external deps).
 *
 * Matches openwrt/agent/armlogin-agent.py GET /metrics JSON schema + GET /health.
 * Usage: node-agent [--port <N>] (also reads AGENT_PORT / ARMLOGIN_AGENT_PORT env).
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/statvfs.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/utsname.h>
#include <time.h>
#include <unistd.h>

#define DEFAULT_PORT       9109
#define DOCKER_CACHE_NS    (10LL * 1000000000LL)
#define DOCKER_TIMEOUT_MS  500
#define CLIENT_TIMEOUT_SEC 2

static volatile sig_atomic_t g_running = 1;

static void handle_signal(int sig) {
    (void)sig;
    g_running = 0;
}

static int64_t now_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        return 0;
    }
    return (int64_t)ts.tv_sec * 1000000000LL + (int64_t)ts.tv_nsec;
}

static ssize_t read_small_file(const char *path, char *buf, size_t cap) {
    int fd = open(path, O_RDONLY);
    if (fd < 0) {
        return -1;
    }
    size_t total = 0;
    while (total + 1 < cap) {
        ssize_t n = read(fd, buf + total, cap - 1 - total);
        if (n > 0) {
            total += (size_t)n;
        } else if (n == 0) {
            break;
        } else if (errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
    close(fd);
    buf[total] = '\0';
    return (ssize_t)total;
}

/* JSON string escaper into fixed buffer */
typedef struct {
    char  *buf;
    size_t cap;
    size_t len;
} strbuf_t;

static void sb_append_n(strbuf_t *sb, const char *s, size_t n) {
    if (sb->len >= sb->cap - 1) return;
    size_t avail = (sb->cap - 1) - sb->len;
    if (n > avail) n = avail;
    memcpy(sb->buf + sb->len, s, n);
    sb->len += n;
    sb->buf[sb->len] = '\0';
}

static void sb_append(strbuf_t *sb, const char *s) {
    sb_append_n(sb, s, strlen(s));
}

static void sb_append_char(strbuf_t *sb, char c) {
    if (sb->len + 1 < sb->cap) {
        sb->buf[sb->len++] = c;
        sb->buf[sb->len] = '\0';
    }
}

static void sb_append_json_str(strbuf_t *sb, const char *s) {
    sb_append_char(sb, '"');
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
            unsigned char c = *p;
            switch (c) {
                case '"':  sb_append(sb, "\\\""); break;
                case '\\': sb_append(sb, "\\\\"); break;
                case '\b': sb_append(sb, "\\b");  break;
                case '\f': sb_append(sb, "\\f");  break;
                case '\n': sb_append(sb, "\\n");  break;
                case '\r': sb_append(sb, "\\r");  break;
                case '\t': sb_append(sb, "\\t");  break;
                default:
                    if (c < 0x20) {
                        char esc[8];
                        snprintf(esc, sizeof(esc), "\\u%04x", (unsigned)c);
                        sb_append(sb, esc);
                    } else {
                        sb_append_char(sb, (char)c);
                    }
                    break;
            }
        }
    }
    sb_append_char(sb, '"');
}

/* =========================================================================
 * Static host metadata (cached at startup)
 * ========================================================================= */
static char g_os_name[128] = "Linux";
static char g_kernel[128]  = "";
static char g_arch[64]     = "x86_64";
static int  g_cpu_cores    = 1;

static void trim_quotes_and_ws(char *s) {
    size_t len = strlen(s);
    while (len > 0 && (s[len - 1] == '\n' || s[len - 1] == '\r' ||
                       s[len - 1] == ' '  || s[len - 1] == '\t' ||
                       s[len - 1] == '"'  || s[len - 1] == '\'')) {
        s[--len] = '\0';
    }
    char *start = s;
    while (*start == ' ' || *start == '\t' || *start == '"' || *start == '\'') {
        start++;
    }
    if (start != s) {
        memmove(s, start, strlen(start) + 1);
    }
}

static bool extract_kv_line(const char *buf, const char *key, char *out, size_t out_cap) {
    size_t klen = strlen(key);
    const char *p = buf;
    while (*p) {
        const char *nl = strchr(p, '\n');
        size_t llen = nl ? (size_t)(nl - p) : strlen(p);
        if (llen > klen && memcmp(p, key, klen) == 0 && p[klen] == '=') {
            size_t vlen = llen - klen - 1;
            if (vlen >= out_cap) vlen = out_cap - 1;
            memcpy(out, p + klen + 1, vlen);
            out[vlen] = '\0';
            trim_quotes_and_ws(out);
            return out[0] != '\0';
        }
        if (!nl) break;
        p = nl + 1;
    }
    return false;
}

static void init_static_info(void) {
    struct utsname u;
    if (uname(&u) == 0) {
        snprintf(g_kernel, sizeof(g_kernel), "%s", u.release);
        snprintf(g_arch, sizeof(g_arch), "%s", u.machine);
        snprintf(g_os_name, sizeof(g_os_name), "%s %s", u.sysname, u.release);
    }

    char buf[4096];
    if (read_small_file("/etc/os-release", buf, sizeof(buf)) > 0) {
        if (!extract_kv_line(buf, "PRETTY_NAME", g_os_name, sizeof(g_os_name))) {
            (void)extract_kv_line(buf, "NAME", g_os_name, sizeof(g_os_name));
        }
    } else if (read_small_file("/etc/openwrt_release", buf, sizeof(buf)) > 0) {
        (void)extract_kv_line(buf, "DISTRIB_DESCRIPTION", g_os_name, sizeof(g_os_name));
    }

    long ncpu = sysconf(_SC_NPROCESSORS_ONLN);
    if (ncpu > 0 && ncpu <= 4096) {
        g_cpu_cores = (int)ncpu;
    } else {
        g_cpu_cores = 1;
    }
}

/* =========================================================================
 * Live CPU% delta (/proc/stat)
 * ========================================================================= */
typedef struct {
    uint64_t total;
    uint64_t idle;
    bool     valid;
} cpu_sample_t;

static cpu_sample_t g_prev_cpu = { 0, 0, false };
static int g_last_cpu_pct = 0;

static bool read_cpu_sample(cpu_sample_t *out) {
    char buf[512];
    if (read_small_file("/proc/stat", buf, sizeof(buf)) <= 0) {
        return false;
    }
    if (memcmp(buf, "cpu ", 4) != 0) {
        return false;
    }
    const char *p = buf + 4;
    uint64_t vals[10] = {0};
    int n = 0;
    while (*p && *p != '\n' && n < 10) {
        while (*p == ' ' || *p == '\t') p++;
        if (!isdigit((unsigned char)*p)) break;
        char *end = NULL;
        vals[n++] = strtoull(p, &end, 10);
        if (!end || end == p) break;
        p = end;
    }
    if (n < 4) {
        return false;
    }
    uint64_t total = 0;
    for (int i = 0; i < n; i++) {
        total += vals[i];
    }
    uint64_t idle = vals[3] + (n > 4 ? vals[4] : 0);
    out->total = total;
    out->idle = idle;
    out->valid = true;
    return true;
}

static int read_cpu_percent(void) {
    cpu_sample_t curr = {0};
    if (!read_cpu_sample(&curr)) {
        return g_last_cpu_pct;
    }
    if (!g_prev_cpu.valid) {
        struct timespec sp = { .tv_sec = 0, .tv_nsec = 50000000L };
        nanosleep(&sp, NULL);
        cpu_sample_t curr2 = {0};
        if (read_cpu_sample(&curr2) && curr2.total > curr.total) {
            uint64_t dt = curr2.total - curr.total;
            uint64_t di = curr2.idle >= curr.idle ? (curr2.idle - curr.idle) : 0;
            uint64_t busy = dt >= di ? (dt - di) : 0;
            int pct = (int)((busy * 100ULL + dt / 2ULL) / dt);
            if (pct < 0) pct = 0;
            if (pct > 100) pct = 100;
            g_prev_cpu = curr2;
            g_last_cpu_pct = pct;
            return pct;
        }
        g_prev_cpu = curr;
        return 0;
    }

    if (curr.total <= g_prev_cpu.total) {
        return g_last_cpu_pct;
    }
    uint64_t dt = curr.total - g_prev_cpu.total;
    uint64_t di = curr.idle >= g_prev_cpu.idle ? (curr.idle - g_prev_cpu.idle) : 0;
    uint64_t busy = dt >= di ? (dt - di) : 0;
    int pct = (int)((busy * 100ULL + dt / 2ULL) / dt);
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    g_prev_cpu = curr;
    g_last_cpu_pct = pct;
    return pct;
}

/* =========================================================================
 * Memory (/proc/meminfo), Disk (statvfs), Uptime, Loadavg
 * ========================================================================= */
static void read_mem_mb(uint64_t *used_mb, uint64_t *total_mb) {
    *used_mb = 0;
    *total_mb = 0;
    char buf[4096];
    if (read_small_file("/proc/meminfo", buf, sizeof(buf)) <= 0) {
        return;
    }

    uint64_t mem_total = 0, mem_avail = 0, mem_free = 0, buffers = 0, cached = 0;
    bool has_avail = false;

    const char *p = buf;
    while (*p) {
        const char *nl = strchr(p, '\n');
        unsigned long long v = 0;
        if (sscanf(p, "MemTotal: %llu", &v) == 1) {
            mem_total = (uint64_t)v;
        } else if (sscanf(p, "MemAvailable: %llu", &v) == 1) {
            mem_avail = (uint64_t)v;
            has_avail = true;
        } else if (sscanf(p, "MemFree: %llu", &v) == 1) {
            mem_free = (uint64_t)v;
        } else if (sscanf(p, "Buffers: %llu", &v) == 1) {
            buffers = (uint64_t)v;
        } else if (sscanf(p, "Cached: %llu", &v) == 1) {
            cached = (uint64_t)v;
        }
        if (!nl) break;
        p = nl + 1;
    }

    if (!has_avail) {
        mem_avail = mem_free + buffers + cached;
    }
    uint64_t t_mb = (mem_total + 512ULL) / 1024ULL;
    uint64_t a_mb = (mem_avail + 512ULL) / 1024ULL;
    *total_mb = t_mb;
    *used_mb = t_mb > a_mb ? (t_mb - a_mb) : 0;
}

static void read_disk_tenths_gb(uint64_t *used_tenths, uint64_t *total_tenths) {
    *used_tenths = 0;
    *total_tenths = 0;
    struct statvfs st;
    if (statvfs("/", &st) != 0 || st.f_frsize == 0) {
        return;
    }
    uint64_t total_b = (uint64_t)st.f_blocks * (uint64_t)st.f_frsize;
    uint64_t free_b  = (uint64_t)st.f_bfree * (uint64_t)st.f_frsize;
    uint64_t used_b  = total_b > free_b ? (total_b - free_b) : 0;

    /* Convert bytes -> tenths of GiB without 64-bit overflow */
    uint64_t total_mib = (total_b + (1ULL << 19)) >> 20;
    uint64_t used_mib  = (used_b  + (1ULL << 19)) >> 20;
    *total_tenths = (total_mib * 10ULL + 512ULL) / 1024ULL;
    *used_tenths  = (used_mib  * 10ULL + 512ULL) / 1024ULL;
}

static uint64_t read_uptime_seconds(void) {
    char buf[128];
    if (read_small_file("/proc/uptime", buf, sizeof(buf)) <= 0) {
        return 0;
    }
    return strtoull(buf, NULL, 10);
}

static void read_load1m_str(char *out, size_t cap) {
    char buf[128];
    if (read_small_file("/proc/loadavg", buf, sizeof(buf)) <= 0) {
        snprintf(out, cap, "0.00");
        return;
    }
    unsigned long whole = 0, frac = 0;
    const char *p = buf;
    while (*p == ' ' || *p == '\t') p++;
    char *end = NULL;
    whole = strtoul(p, &end, 10);
    if (end && *end == '.') {
        const char *fp = end + 1;
        int d1 = isdigit((unsigned char)fp[0]) ? (fp[0] - '0') : 0;
        int d2 = (isdigit((unsigned char)fp[0]) && isdigit((unsigned char)fp[1])) ? (fp[1] - '0') : 0;
        frac = (unsigned long)(d1 * 10 + d2);
    }
    snprintf(out, cap, "%lu.%02lu", whole, frac);
}

/* =========================================================================
 * Temperature (/sys/class/thermal/* + /sys/class/hwmon/*)
 * ========================================================================= */
static int parse_temp_file(const char *path) {
    char buf[64];
    if (read_small_file(path, buf, sizeof(buf)) <= 0) {
        return 0;
    }
    long v = strtol(buf, NULL, 10);
    if (v <= 0) {
        return 0;
    }
    if (v > 1000) {
        return (int)((v + 500) / 1000);
    }
    return (int)v;
}

static int read_temp_c(void) {
    /* 1. Try /sys/class/thermal/thermal_zone0..7 */
    int first_tz = 0;
    for (int i = 0; i < 8; i++) {
        char path[96];
        snprintf(path, sizeof(path), "/sys/class/thermal/thermal_zone%d/temp", i);
        int t = parse_temp_file(path);
        if (t > 0 && t < 150) {
            if (first_tz == 0) {
                first_tz = t;
            }
            char tpath[96], tname[64];
            snprintf(tpath, sizeof(tpath), "/sys/class/thermal/thermal_zone%d/type", i);
            if (read_small_file(tpath, tname, sizeof(tname)) > 0) {
                if (strstr(tname, "x86_pkg") || strstr(tname, "cpu") || strstr(tname, "soc")) {
                    return t;
                }
            }
        }
    }
    if (first_tz > 0) {
        return first_tz;
    }

    /* 2. Fallback: /sys/class/hwmon/hwmon* (Atom coretemp, k10temp, etc.) */
    DIR *hwdir = opendir("/sys/class/hwmon");
    if (!hwdir) {
        return 0;
    }
    int cpu_max = 0;
    int any_first = 0;
    struct dirent *de;
    while ((de = readdir(hwdir)) != NULL) {
        if (de->d_name[0] == '.') continue;
        char npath[192], hwname[64];
        snprintf(npath, sizeof(npath), "/sys/class/hwmon/%s/name", de->d_name);
        hwname[0] = '\0';
        (void)read_small_file(npath, hwname, sizeof(hwname));
        trim_quotes_and_ws(hwname);

        bool is_cpu = (strcmp(hwname, "coretemp") == 0 ||
                       strcmp(hwname, "k10temp") == 0 ||
                       strcmp(hwname, "zenpower") == 0 ||
                       strcmp(hwname, "acpitz") == 0);

        char dpath[192];
        snprintf(dpath, sizeof(dpath), "/sys/class/hwmon/%s", de->d_name);
        DIR *sub = opendir(dpath);
        if (!sub) continue;
        struct dirent *fe;
        while ((fe = readdir(sub)) != NULL) {
            size_t flen = strlen(fe->d_name);
            if (flen > 10 && memcmp(fe->d_name, "temp", 4) == 0 &&
                strcmp(fe->d_name + flen - 6, "_input") == 0) {
                char fpath[320];
                snprintf(fpath, sizeof(fpath), "%s/%s", dpath, fe->d_name);
                int t = parse_temp_file(fpath);
                if (t > 0 && t < 150) {
                    if (any_first == 0) any_first = t;
                    if (is_cpu && t > cpu_max) cpu_max = t;
                }
            }
        }
        closedir(sub);
    }
    closedir(hwdir);
    return cpu_max > 0 ? cpu_max : any_first;
}

/* =========================================================================
 * Docker container counts via /var/run/docker.sock (streaming O(1) memory)
 * ========================================================================= */
static int64_t g_docker_cache_ts = 0;
static int     g_docker_running  = 0;
static int     g_docker_total    = 0;

typedef struct {
    bool in_str;
    bool escape;
    int  bracket_depth;
    int  brace_depth;
    bool expect_colon;
    bool expect_state_val;
    bool capture_str;
    char str_buf[32];
    size_t str_len;
    int  total;
    int  running;
} docker_scan_t;

static void docker_scan_feed(docker_scan_t *s, const char *data, size_t len) {
    for (size_t i = 0; i < len; i++) {
        char c = data[i];
        if (s->in_str) {
            if (s->escape) {
                s->escape = false;
                continue;
            }
            if (c == '\\') {
                s->escape = true;
                continue;
            }
            if (c == '"') {
                s->in_str = false;
                s->str_buf[s->str_len] = '\0';
                if (s->capture_str) {
                    if (s->expect_state_val) {
                        if (strcmp(s->str_buf, "running") == 0) {
                            s->running++;
                        }
                        s->expect_state_val = false;
                    } else if (s->bracket_depth == 1 && s->brace_depth == 1) {
                        if (strcmp(s->str_buf, "State") == 0) {
                            s->expect_colon = true;
                        }
                    }
                    s->capture_str = false;
                }
                continue;
            }
            if (s->capture_str && s->str_len + 1 < sizeof(s->str_buf)) {
                s->str_buf[s->str_len++] = c;
            }
            continue;
        }

        if (c == '"') {
            s->in_str = true;
            s->escape = false;
            s->str_len = 0;
            s->capture_str = (s->bracket_depth == 1 && s->brace_depth == 1);
            continue;
        }

        if (s->expect_colon) {
            if (c == ':') {
                s->expect_colon = false;
                s->expect_state_val = true;
                continue;
            }
            if (c != ' ' && c != '\t' && c != '\r' && c != '\n') {
                s->expect_colon = false;
            }
        } else if (s->expect_state_val) {
            if (c != ' ' && c != '\t' && c != '\r' && c != '\n') {
                /* Non-string value for "State" */
                s->expect_state_val = false;
            }
        }

        if (c == '[') {
            s->bracket_depth++;
        } else if (c == ']') {
            if (s->bracket_depth > 0) s->bracket_depth--;
        } else if (c == '{') {
            if (s->bracket_depth == 1 && s->brace_depth == 0) {
                s->total++;
            }
            s->brace_depth++;
        } else if (c == '}') {
            if (s->brace_depth > 0) s->brace_depth--;
        }
    }
}

static void read_docker_counts(int *out_running, int *out_total) {
    int64_t now = now_ns();
    if (g_docker_cache_ts != 0 && (now - g_docker_cache_ts) < DOCKER_CACHE_NS) {
        *out_running = g_docker_running;
        *out_total = g_docker_total;
        return;
    }

    int running = 0, total = 0;
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd >= 0) {
        int fl = fcntl(fd, F_GETFL, 0);
        if (fl >= 0) (void)fcntl(fd, F_SETFL, fl | O_NONBLOCK);

        struct sockaddr_un addr;
        memset(&addr, 0, sizeof(addr));
        addr.sun_family = AF_UNIX;
        snprintf(addr.sun_path, sizeof(addr.sun_path), "/var/run/docker.sock");

        int64_t deadline = now + (int64_t)DOCKER_TIMEOUT_MS * 1000000LL;
        int rc = connect(fd, (struct sockaddr *)&addr, sizeof(addr));
        bool connected = (rc == 0);
        if (!connected && errno == EINPROGRESS) {
            struct pollfd pfd = { .fd = fd, .events = POLLOUT, .revents = 0 };
            if (poll(&pfd, 1, DOCKER_TIMEOUT_MS) > 0) {
                int err = 0;
                socklen_t elen = sizeof(err);
                if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &elen) == 0 && err == 0) {
                    connected = true;
                }
            }
        }

        if (connected) {
            static const char req[] =
                "GET /containers/json?all=1 HTTP/1.0\r\n"
                "Host: localhost\r\n"
                "Connection: close\r\n\r\n";
            size_t sent = 0;
            size_t req_len = sizeof(req) - 1;
            while (sent < req_len && now_ns() < deadline) {
                ssize_t w = send(fd, req + sent, req_len - sent, MSG_NOSIGNAL);
                if (w > 0) {
                    sent += (size_t)w;
                } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                    struct pollfd pfd = { .fd = fd, .events = POLLOUT, .revents = 0 };
                    int rem = (int)((deadline - now_ns() + 999999LL) / 1000000LL);
                    if (rem < 1 || poll(&pfd, 1, rem) <= 0) break;
                } else {
                    break;
                }
            }

            if (sent == req_len) {
                bool in_body = false;
                bool http_ok = false;
                char hdr_buf[1024];
                size_t hdr_len = 0;
                docker_scan_t scan;
                memset(&scan, 0, sizeof(scan));

                char chunk[4096];
                while (now_ns() < deadline) {
                    struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
                    int rem = (int)((deadline - now_ns() + 999999LL) / 1000000LL);
                    if (rem < 1) break;
                    int pr = poll(&pfd, 1, rem);
                    if (pr <= 0) break;

                    ssize_t r = recv(fd, chunk, sizeof(chunk), 0);
                    if (r == 0) break;
                    if (r < 0) {
                        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) continue;
                        break;
                    }

                    if (!in_body) {
                        size_t copy = (size_t)r;
                        if (hdr_len + copy >= sizeof(hdr_buf)) {
                            copy = sizeof(hdr_buf) - 1 - hdr_len;
                        }
                        memcpy(hdr_buf + hdr_len, chunk, copy);
                        size_t prev_hdr_len = hdr_len;
                        hdr_len += copy;
                        hdr_buf[hdr_len] = '\0';

                        char *sep = strstr(hdr_buf, "\r\n\r\n");
                        if (sep) {
                            http_ok = (strstr(hdr_buf, " 200 ") != NULL);
                            if (!http_ok) break;
                            in_body = true;
                            size_t sep_off = (size_t)((sep + 4) - hdr_buf);
                            if (sep_off < hdr_len) {
                                docker_scan_feed(&scan, hdr_buf + sep_off, hdr_len - sep_off);
                            }
                            size_t chunk_rem_off = sep_off > prev_hdr_len ? (sep_off - prev_hdr_len) : 0;
                            if (copy < (size_t)r && chunk_rem_off <= copy) {
                                docker_scan_feed(&scan, chunk + copy, (size_t)r - copy);
                            }
                        } else if (hdr_len >= sizeof(hdr_buf) - 1) {
                            break;
                        }
                    } else {
                        docker_scan_feed(&scan, chunk, (size_t)r);
                    }
                }
                if (http_ok) {
                    running = scan.running;
                    total = scan.total;
                }
            }
        }
        close(fd);
    }

    g_docker_cache_ts = now_ns();
    g_docker_running = running;
    g_docker_total = total;
    *out_running = running;
    *out_total = total;
}

/* =========================================================================
 * Metrics JSON builder
 * ========================================================================= */
static size_t build_metrics_json(char *out, size_t cap) {
    int64_t t0 = now_ns();

    char hostname[128] = "localhost";
    if (gethostname(hostname, sizeof(hostname) - 1) != 0) {
        snprintf(hostname, sizeof(hostname), "localhost");
    }
    hostname[sizeof(hostname) - 1] = '\0';

    int cpu_pct = read_cpu_percent();
    uint64_t mem_used = 0, mem_total = 0;
    read_mem_mb(&mem_used, &mem_total);
    uint64_t disk_used_t = 0, disk_total_t = 0;
    read_disk_tenths_gb(&disk_used_t, &disk_total_t);
    int temp_c = read_temp_c();
    char load1m[32];
    read_load1m_str(load1m, sizeof(load1m));
    uint64_t uptime_s = read_uptime_seconds();
    int c_run = 0, c_tot = 0;
    read_docker_counts(&c_run, &c_tot);

    int64_t elapsed_ns = now_ns() - t0;
    int64_t lat_tenths = elapsed_ns > 0 ? ((elapsed_ns + 50000LL) / 100000LL) : 1;
    if (lat_tenths < 1) lat_tenths = 1;

    strbuf_t sb = { .buf = out, .cap = cap, .len = 0 };
    sb.buf[0] = '\0';

    sb_append(&sb, "{\"hostname\":");
    sb_append_json_str(&sb, hostname);
    sb_append(&sb, ",\"os\":");
    sb_append_json_str(&sb, g_os_name);
    sb_append(&sb, ",\"kernel\":");
    sb_append_json_str(&sb, g_kernel);
    sb_append(&sb, ",\"arch\":");
    sb_append_json_str(&sb, g_arch);

    char num[512];
    snprintf(num, sizeof(num),
             ",\"cpuCores\":%d"
             ",\"cpuPercent\":%d"
             ",\"memUsedMb\":%llu"
             ",\"memTotalMb\":%llu"
             ",\"diskUsedGb\":%llu.%llu"
             ",\"diskTotalGb\":%llu.%llu"
             ",\"tempC\":%d"
             ",\"load1m\":%s"
             ",\"uptimeSeconds\":%llu"
             ",\"containersRunning\":%d"
             ",\"containersTotal\":%d"
             ",\"latencyMs\":%lld.%lld}",
             g_cpu_cores,
             cpu_pct,
             (unsigned long long)mem_used,
             (unsigned long long)mem_total,
             (unsigned long long)(disk_used_t / 10ULL),
             (unsigned long long)(disk_used_t % 10ULL),
             (unsigned long long)(disk_total_t / 10ULL),
             (unsigned long long)(disk_total_t % 10ULL),
             temp_c,
             load1m,
             (unsigned long long)uptime_s,
             c_run,
             c_tot,
             (long long)(lat_tenths / 10LL),
             (long long)(lat_tenths % 10LL));
    sb_append(&sb, num);
    return sb.len;
}

/* =========================================================================
 * Minimal HTTP/1.1 Server
 * ========================================================================= */
static void send_all(int fd, const char *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t w = send(fd, buf + off, len - off, MSG_NOSIGNAL);
        if (w > 0) {
            off += (size_t)w;
        } else if (w < 0 && errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
}

static void handle_client(int cfd) {
    struct timeval tv = { .tv_sec = CLIENT_TIMEOUT_SEC, .tv_usec = 0 };
    (void)setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    (void)setsockopt(cfd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    char req[2048];
    ssize_t n = recv(cfd, req, sizeof(req) - 1, 0);
    if (n <= 0) {
        return;
    }
    req[n] = '\0';

    char method[16] = {0};
    char path[256]  = {0};
    if (sscanf(req, "%15s %255s", method, path) != 2) {
        static const char bad[] =
            "HTTP/1.1 400 Bad Request\r\n"
            "Content-Length: 0\r\n"
            "Connection: close\r\n\r\n";
        send_all(cfd, bad, sizeof(bad) - 1);
        return;
    }

    /* Strip query string from path */
    char *q = strchr(path, '?');
    if (q) *q = '\0';

    if (strcmp(method, "OPTIONS") == 0) {
        static const char opt[] =
            "HTTP/1.1 204 No Content\r\n"
            "Access-Control-Allow-Origin: *\r\n"
            "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
            "Connection: close\r\n\r\n";
        send_all(cfd, opt, sizeof(opt) - 1);
        return;
    }

    bool is_get  = (strcmp(method, "GET") == 0);
    bool is_head = (strcmp(method, "HEAD") == 0);
    if (!is_get && !is_head) {
        static const char mna[] =
            "HTTP/1.1 405 Method Not Allowed\r\n"
            "Content-Length: 0\r\n"
            "Connection: close\r\n\r\n";
        send_all(cfd, mna, sizeof(mna) - 1);
        return;
    }

    char body[2048];
    size_t body_len = 0;

    if (strcmp(path, "/metrics") == 0 || strcmp(path, "/") == 0) {
        body_len = build_metrics_json(body, sizeof(body));
    } else if (strcmp(path, "/health") == 0) {
        static const char hjson[] = "{\"status\":\"ok\",\"engine\":\"ftlc-c23\"}";
        body_len = sizeof(hjson) - 1;
        memcpy(body, hjson, body_len + 1);
    } else {
        static const char nf[] =
            "HTTP/1.1 404 Not Found\r\n"
            "Content-Type: application/json\r\n"
            "Content-Length: 21\r\n"
            "Connection: close\r\n\r\n"
            "{\"error\":\"not_found\"}";
        send_all(cfd, nf, sizeof(nf) - 1);
        return;
    }

    char hdr[384];
    int hlen = snprintf(hdr, sizeof(hdr),
                        "HTTP/1.1 200 OK\r\n"
                        "Content-Type: application/json\r\n"
                        "Cache-Control: no-store\r\n"
                        "Access-Control-Allow-Origin: *\r\n"
                        "Content-Length: %zu\r\n"
                        "Connection: close\r\n\r\n",
                        body_len);
    if (hlen > 0) {
        send_all(cfd, hdr, (size_t)hlen);
        if (is_get && body_len > 0) {
            send_all(cfd, body, body_len);
        }
    }
}

static int parse_port(const char *s, int fallback) {
    if (!s || !*s) return fallback;
    char *end = NULL;
    long v = strtol(s, &end, 10);
    if (!end || *end != '\0' || v < 1 || v > 65535) {
        return fallback;
    }
    return (int)v;
}

int main(int argc, char **argv) {
    int port = DEFAULT_PORT;
    const char *env_arm = getenv("ARMLOGIN_AGENT_PORT");
    if (env_arm) port = parse_port(env_arm, port);
    const char *env_port = getenv("AGENT_PORT");
    if (env_port) port = parse_port(env_port, port);

    for (int i = 1; i < argc; i++) {
        if ((strcmp(argv[i], "--port") == 0 || strcmp(argv[i], "-p") == 0) && i + 1 < argc) {
            port = parse_port(argv[++i], port);
        } else if (strcmp(argv[i], "--help") == 0 || strcmp(argv[i], "-h") == 0) {
            fprintf(stderr, "Usage: %s [--port <N>]\n", argv[0]);
            return 0;
        }
    }

    signal(SIGPIPE, SIG_IGN);
    signal(SIGINT, handle_signal);
    signal(SIGTERM, handle_signal);

    init_static_info();
    (void)read_cpu_sample(&g_prev_cpu);

    int sfd = socket(AF_INET, SOCK_STREAM, 0);
    if (sfd < 0) {
        perror("socket");
        return 1;
    }

    int opt = 1;
    (void)setsockopt(sfd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons((uint16_t)port);

    if (bind(sfd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        perror("bind");
        close(sfd);
        return 1;
    }

    if (listen(sfd, 16) < 0) {
        perror("listen");
        close(sfd);
        return 1;
    }

    while (g_running) {
        struct pollfd pfd = { .fd = sfd, .events = POLLIN, .revents = 0 };
        int pr = poll(&pfd, 1, 500);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0) {
            continue;
        }
        if (pfd.revents & POLLIN) {
            int cfd = accept(sfd, NULL, NULL);
            if (cfd >= 0) {
                handle_client(cfd);
                close(cfd);
            }
        }
    }

    close(sfd);
    return 0;
}
