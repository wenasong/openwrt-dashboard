/*
 * dashboard-cgi.c - Native FTLC C23 CGI fast-path for OpenWrt Dashboard
 * Compiled with FTLC (-O3 -march=x86-64 -mno-fma -mno-avx -Wall) for x86_64
 * (Intel Atom C2358 Silvermont ISA safe: pure integer, zero libm/AVX/FMA/BMI2).
 *
 * Deployed at /www/cgi-bin/dashboard-api (with Lua backend at /usr/sbin/dashboard-api-lua):
 *   1. CORS OPTIONS preflight -> 204 No Content in <1 ms.
 *   2. GET ?action=overview (without force=1):
 *      - Verifies 64-hex session token against /tmp/dashboard-sessions/<token> in C.
 *      - If /tmp/dashboard-overview-meta.json is fresh (<= 10s), executes
 *        /usr/sbin/dashboard-telemetry (~10 ms via fork+pipe+execv, zero Lua VM),
 *        reads /tmp/dashboard-gps.json & /tmp/dashboard-ntp.json (if present),
 *        merges live metrics + fresh meta slices, and emits HTTP 200 JSON in <20 ms!
 *      - On cache miss (>10s) or any error, transparently falls back via
 *        execv("/usr/sbin/dashboard-api-lua", argv).
 *   3. All other actions/methods -> immediate transparent execv() to Lua backend.
 */

#define _GNU_SOURCE
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define LUA_BACKEND_PATH    "/usr/sbin/dashboard-api-lua"
#define TELEMETRY_BIN_PATH  "/usr/sbin/dashboard-telemetry"
#define SESSION_DIR         "/tmp/dashboard-sessions"
#define OVERVIEW_META_FILE  "/tmp/dashboard-overview-meta.json"
#define GPS_JSON_FILE       "/tmp/dashboard-gps.json"
#define NTP_JSON_FILE       "/tmp/dashboard-ntp.json"

#define META_MAX_AGE_SEC    10
#define TELEMETRY_TIMEOUT   2500   /* ms */
#define MAX_FILE_BYTES      (512 * 1024)

/* =========================================================================
 * Growable byte buffer
 * ========================================================================= */
typedef struct {
    char  *data;
    size_t len;
    size_t cap;
    bool   oom;
} buf_t;

static void buf_init(buf_t *b, size_t initial_cap) {
    b->data = (char *)malloc(initial_cap);
    b->len = 0;
    b->cap = b->data ? initial_cap : 0;
    b->oom = (b->data == NULL);
    if (b->data) {
        b->data[0] = '\0';
    }
}

static void buf_free(buf_t *b) {
    free(b->data);
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

static void buf_reserve(buf_t *b, size_t extra) {
    if (b->oom) return;
    if (b->len + extra + 1 <= b->cap) return;
    size_t ncap = b->cap ? b->cap * 2 : 4096;
    while (ncap < b->len + extra + 1) {
        ncap *= 2;
    }
    char *nd = (char *)realloc(b->data, ncap);
    if (!nd) {
        b->oom = true;
        return;
    }
    b->data = nd;
    b->cap = ncap;
}

static void buf_append_n(buf_t *b, const char *s, size_t n) {
    if (b->oom || n == 0) return;
    buf_reserve(b, n);
    if (b->oom) return;
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void buf_append(buf_t *b, const char *s) {
    if (s) buf_append_n(b, s, strlen(s));
}

static void buf_append_char(buf_t *b, char c) {
    if (b->oom) return;
    buf_reserve(b, 1);
    if (b->oom) return;
    b->data[b->len++] = c;
    b->data[b->len] = '\0';
}

/* =========================================================================
 * Transparent fallback to Lua CGI backend
 * ========================================================================= */
static void fallback_exec_lua(char **argv) {
    execv(LUA_BACKEND_PATH, argv);
    /* Only reached if Lua backend is missing/unexecutable */
    fputs("Status: 500 Internal Server Error\r\n"
          "Content-Type: application/json; charset=utf-8\r\n"
          "Cache-Control: no-store\r\n\r\n"
          "{\"error\":\"lua_backend_exec_failed\"}\n", stdout);
    _exit(1);
}

/* =========================================================================
 * CGI Headers & CORS helper
 * ========================================================================= */
static bool is_safe_header_val(const char *s) {
    if (!s || !*s) return false;
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (*p == '\r' || *p == '\n' || *p < 0x20 || *p == 0x7f) {
            return false;
        }
    }
    return true;
}

static void write_cors_headers(void) {
    const char *origin = getenv("HTTP_ORIGIN");
    if (origin && is_safe_header_val(origin)) {
        fputs("Access-Control-Allow-Origin: ", stdout);
        fputs(origin, stdout);
        fputs("\r\nAccess-Control-Allow-Credentials: true\r\n", stdout);
    } else {
        fputs("Access-Control-Allow-Origin: *\r\n", stdout);
    }
    fputs("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
          "Access-Control-Allow-Headers: Content-Type, X-Dashboard-Token\r\n", stdout);
}

static void send_options_204(void) {
    fputs("Status: 204 No Content\r\n"
          "Cache-Control: no-store\r\n", stdout);
    write_cors_headers();
    fputs("\r\n", stdout);
    fflush(stdout);
}

static void send_401_unauthorized(void) {
    fputs("Status: 401 Unauthorized\r\n"
          "Content-Type: application/json; charset=utf-8\r\n"
          "Cache-Control: no-store\r\n", stdout);
    write_cors_headers();
    fputs("\r\n{\"authenticated\":false,\"error\":\"Authentication required\"}", stdout);
    fflush(stdout);
}

/* =========================================================================
 * Query string parser (action & force)
 * ========================================================================= */
static void parse_query_params(const char *qs, char *action_out, size_t action_cap,
                               char *force_out, size_t force_cap) {
    snprintf(action_out, action_cap, "overview");
    force_out[0] = '\0';
    if (!qs || !*qs) return;

    const char *p = qs;
    while (*p) {
        const char *amp = strchr(p, '&');
        size_t plen = amp ? (size_t)(amp - p) : strlen(p);
        const char *eq = memchr(p, '=', plen);
        if (eq) {
            size_t klen = (size_t)(eq - p);
            const char *val = eq + 1;
            size_t vlen = plen - klen - 1;
            if (klen == 6 && memcmp(p, "action", 6) == 0) {
                if (vlen >= action_cap) vlen = action_cap - 1;
                memcpy(action_out, val, vlen);
                action_out[vlen] = '\0';
            } else if (klen == 5 && memcmp(p, "force", 5) == 0) {
                if (vlen >= force_cap) vlen = force_cap - 1;
                memcpy(force_out, val, vlen);
                force_out[vlen] = '\0';
            }
        }
        if (!amp) break;
        p = amp + 1;
    }
}

/* =========================================================================
 * File reader helper
 * ========================================================================= */
static char *read_entire_file(const char *path, size_t *out_len) {
    *out_len = 0;
    int fd = open(path, O_RDONLY);
    if (fd < 0) return NULL;

    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size <= 0 || st.st_size > MAX_FILE_BYTES) {
        close(fd);
        return NULL;
    }

    size_t sz = (size_t)st.st_size;
    char *buf = (char *)malloc(sz + 1);
    if (!buf) {
        close(fd);
        return NULL;
    }

    size_t got = 0;
    while (got < sz) {
        ssize_t n = read(fd, buf + got, sz - got);
        if (n > 0) {
            got += (size_t)n;
        } else if (n == 0) {
            break;
        } else if (errno == EINTR) {
            continue;
        } else {
            free(buf);
            close(fd);
            return NULL;
        }
    }
    close(fd);
    buf[got] = '\0';
    *out_len = got;
    return buf;
}

/* =========================================================================
 * Lightweight JSON slice scanner (zero allocation, raw slice extraction)
 * ========================================================================= */
typedef struct {
    const char *ptr;
    size_t      len;
} slice_t;

static inline bool slice_valid(slice_t s) {
    return s.ptr != NULL && s.len > 0;
}

static const char *skip_ws(const char *p, const char *end) {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) {
        p++;
    }
    return p;
}

static const char *skip_json_string(const char *p, const char *end) {
    if (p >= end || *p != '"') return NULL;
    p++;
    while (p < end) {
        char c = *p++;
        if (c == '\\') {
            if (p >= end) return NULL;
            p++;
        } else if (c == '"') {
            return p;
        }
    }
    return NULL;
}

static const char *skip_json_value(const char *p, const char *end) {
    p = skip_ws(p, end);
    if (p >= end) return NULL;

    char c = *p;
    if (c == '"') {
        return skip_json_string(p, end);
    }
    if (c == '{' || c == '[') {
        int depth = 0;
        while (p < end) {
            char ch = *p;
            if (ch == '"') {
                p = skip_json_string(p, end);
                if (!p) return NULL;
                continue;
            }
            if (ch == '{' || ch == '[') {
                depth++;
            } else if (ch == '}' || ch == ']') {
                depth--;
                if (depth == 0) {
                    return p + 1;
                }
            }
            p++;
        }
        return NULL;
    }
    /* Primitive: number, true, false, null */
    while (p < end) {
        char ch = *p;
        if (ch == ',' || ch == '}' || ch == ']' ||
            ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
            break;
        }
        p++;
    }
    return p;
}

/* Extract raw JSON slice for a top-level key inside a JSON object `{ ... }` */
static bool json_get_field(slice_t obj, const char *key, slice_t *out) {
    out->ptr = NULL;
    out->len = 0;
    if (!slice_valid(obj)) return false;

    const char *end = obj.ptr + obj.len;
    const char *p = skip_ws(obj.ptr, end);
    if (p >= end || *p != '{') return false;
    p++;

    size_t klen = strlen(key);
    for (;;) {
        p = skip_ws(p, end);
        if (p >= end) return false;
        if (*p == '}') return false;
        if (*p != '"') return false;

        const char *kstart = p + 1;
        const char *kend = skip_json_string(p, end);
        if (!kend) return false;
        size_t found_klen = (size_t)((kend - 1) - kstart);

        p = skip_ws(kend, end);
        if (p >= end || *p != ':') return false;
        p = skip_ws(p + 1, end);
        if (p >= end) return false;

        const char *vstart = p;
        const char *vend = skip_json_value(vstart, end);
        if (!vend) return false;

        if (found_klen == klen && memcmp(kstart, key, klen) == 0) {
            out->ptr = vstart;
            out->len = (size_t)(vend - vstart);
            return true;
        }

        p = skip_ws(vend, end);
        if (p >= end) return false;
        if (*p == ',') {
            p++;
            continue;
        }
        if (*p == '}') return false;
        return false;
    }
}

/* Verify that a buffer is a single balanced JSON object `{...}` */
static bool is_json_object(const char *data, size_t len, slice_t *out_obj) {
    const char *end = data + len;
    const char *p = skip_ws(data, end);
    if (p >= end || *p != '{') return false;
    const char *vend = skip_json_value(p, end);
    if (!vend) return false;
    const char *tail = skip_ws(vend, end);
    if (tail != end) return false;
    out_obj->ptr = p;
    out_obj->len = (size_t)(vend - p);
    return true;
}

/* Extract simple unescaped JSON string contents into a stack buffer */
static bool json_slice_to_cstr(slice_t s, char *out, size_t cap) {
    if (!slice_valid(s) || s.len < 2 || s.ptr[0] != '"' || s.ptr[s.len - 1] != '"') {
        return false;
    }
    size_t inner = s.len - 2;
    if (inner >= cap) inner = cap - 1;
    memcpy(out, s.ptr + 1, inner);
    out[inner] = '\0';
    return true;
}

/* =========================================================================
 * Session Authentication in C (/tmp/dashboard-sessions/<64hex>)
 * ========================================================================= */
static bool is_hex64(const char *s) {
    for (int i = 0; i < 64; i++) {
        char c = s[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
            return false;
        }
    }
    return true;
}

static bool extract_session_token(char token_out[65]) {
    const char *hdr = getenv("HTTP_X_DASHBOARD_TOKEN");
    if (hdr && strlen(hdr) == 64 && is_hex64(hdr)) {
        memcpy(token_out, hdr, 65);
        return true;
    }

    const char *cookie = getenv("HTTP_COOKIE");
    if (!cookie || !*cookie) return false;

    const char *p = cookie;
    while (*p) {
        while (*p == ' ' || *p == '\t' || *p == ';') p++;
        if (memcmp(p, "dash_sid=", 9) == 0) {
            const char *val = p + 9;
            size_t len = 0;
            while (val[len] && val[len] != ';' && val[len] != ' ' && val[len] != '\t') {
                len++;
            }
            if (len == 64 && is_hex64(val)) {
                memcpy(token_out, val, 64);
                token_out[64] = '\0';
                return true;
            }
        }
        const char *semi = strchr(p, ';');
        if (!semi) break;
        p = semi + 1;
    }
    return false;
}

static bool verify_session(void) {
    char token[65];
    if (!extract_session_token(token)) {
        return false;
    }

    char path[160];
    snprintf(path, sizeof(path), "%s/%s", SESSION_DIR, token);

    size_t len = 0;
    char *raw = read_entire_file(path, &len);
    if (!raw) {
        return false;
    }

    slice_t obj;
    bool ok = false;
    if (is_json_object(raw, len, &obj)) {
        slice_t user_s, exp_s;
        if (json_get_field(obj, "user", &user_s) &&
            json_get_field(obj, "expires", &exp_s) &&
            user_s.len >= 3) {
            char exp_buf[32];
            size_t elen = exp_s.len < sizeof(exp_buf) - 1 ? exp_s.len : sizeof(exp_buf) - 1;
            memcpy(exp_buf, exp_s.ptr, elen);
            exp_buf[elen] = '\0';
            long long expires = strtoll(exp_buf, NULL, 10);
            long long now = (long long)time(NULL);
            if (expires >= now) {
                ok = true;
            } else {
                (void)unlink(path);
            }
        }
    }

    free(raw);
    return ok;
}

/* =========================================================================
 * Execute /usr/sbin/dashboard-telemetry via fork + pipe + execv (no shell!)
 * ========================================================================= */
static int64_t now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)ts.tv_nsec / 1000000LL;
}

static char *run_dashboard_telemetry(size_t *out_len) {
    *out_len = 0;
    int pfd[2];
    if (pipe(pfd) != 0) return NULL;

    pid_t pid = fork();
    if (pid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        return NULL;
    }
    if (pid == 0) {
        close(pfd[0]);
        if (dup2(pfd[1], STDOUT_FILENO) < 0) _exit(127);
        close(pfd[1]);
        int devnull = open("/dev/null", O_WRONLY);
        if (devnull >= 0) {
            (void)dup2(devnull, STDERR_FILENO);
            close(devnull);
        }
        char *const args[] = { (char *)TELEMETRY_BIN_PATH, NULL };
        execv(TELEMETRY_BIN_PATH, args);
        _exit(127);
    }

    close(pfd[1]);
    int fl = fcntl(pfd[0], F_GETFL, 0);
    if (fl >= 0) (void)fcntl(pfd[0], F_SETFL, fl | O_NONBLOCK);

    buf_t out;
    buf_init(&out, 8192);

    int64_t deadline = now_ms() + TELEMETRY_TIMEOUT;
    bool timed_out = false;
    char tmp[4096];

    for (;;) {
        int64_t rem = deadline - now_ms();
        if (rem <= 0) {
            timed_out = true;
            break;
        }
        struct pollfd pf = { .fd = pfd[0], .events = POLLIN, .revents = 0 };
        int pr = poll(&pf, 1, (int)rem);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0) {
            timed_out = true;
            break;
        }
        ssize_t n = read(pfd[0], tmp, sizeof(tmp));
        if (n > 0) {
            buf_append_n(&out, tmp, (size_t)n);
            if (out.len > MAX_FILE_BYTES || out.oom) {
                timed_out = true;
                break;
            }
        } else if (n == 0) {
            break;
        } else if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
            continue;
        } else {
            break;
        }
    }

    close(pfd[0]);
    if (timed_out) {
        (void)kill(pid, SIGKILL);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}

    if (timed_out || out.oom || !WIFEXITED(status) || WEXITSTATUS(status) != 0 || out.len == 0) {
        buf_free(&out);
        return NULL;
    }

    *out_len = out.len;
    return out.data;
}

/* =========================================================================
 * JSON Merge Helpers: system & interfaces
 * ========================================================================= */
static void append_kv_slice(buf_t *out, bool *first, const char *key, slice_t val) {
    if (!slice_valid(val)) return;
    if (!*first) buf_append_char(out, ',');
    *first = false;
    buf_append_char(out, '"');
    buf_append(out, key);
    buf_append(out, "\":");
    buf_append_n(out, val.ptr, val.len);
}

static void append_kv_lit(buf_t *out, bool *first, const char *key, const char *raw_json_val) {
    if (!*first) buf_append_char(out, ',');
    *first = false;
    buf_append_char(out, '"');
    buf_append(out, key);
    buf_append(out, "\":");
    buf_append(out, raw_json_val);
}

static bool merge_system_object(buf_t *out, slice_t meta_sys,
                                slice_t tel_cpu, slice_t tel_time, slice_t tel_therm) {
    if (!slice_valid(meta_sys) || !slice_valid(tel_cpu)) {
        return false;
    }

    buf_append_char(out, '{');
    bool first = true;
    slice_t v;

    /* Static identity fields from meta.system */
    if (json_get_field(meta_sys, "hostname", &v))        append_kv_slice(out, &first, "hostname", v);
    else                                                 append_kv_lit(out, &first, "hostname", "\"OpenWrt\"");
    if (json_get_field(meta_sys, "model", &v))           append_kv_slice(out, &first, "model", v);
    else                                                 append_kv_lit(out, &first, "model", "\"OpenWrt Router\"");
    if (json_get_field(meta_sys, "targetPlatform", &v))  append_kv_slice(out, &first, "targetPlatform", v);
    else                                                 append_kv_lit(out, &first, "targetPlatform", "\"x86/64\"");
    if (json_get_field(meta_sys, "firmwareVersion", &v)) append_kv_slice(out, &first, "firmwareVersion", v);
    else                                                 append_kv_lit(out, &first, "firmwareVersion", "\"OpenWrt\"");
    if (json_get_field(meta_sys, "kernelVersion", &v))   append_kv_slice(out, &first, "kernelVersion", v);
    else                                                 append_kv_lit(out, &first, "kernelVersion", "\"\"");

    /* Live CPU identity & metrics from dashboard-telemetry */
    if (json_get_field(tel_cpu, "cpuArch", &v) || json_get_field(meta_sys, "cpuArch", &v))
        append_kv_slice(out, &first, "cpuArch", v);
    if (json_get_field(tel_cpu, "cpuModel", &v) || json_get_field(meta_sys, "cpuModel", &v))
        append_kv_slice(out, &first, "cpuModel", v);
    if (json_get_field(tel_cpu, "cpuPhysicalCores", &v) || json_get_field(meta_sys, "cpuPhysicalCores", &v))
        append_kv_slice(out, &first, "cpuPhysicalCores", v);
    if (json_get_field(tel_cpu, "cpuThreads", &v) || json_get_field(meta_sys, "cpuThreads", &v))
        append_kv_slice(out, &first, "cpuThreads", v);
    if (json_get_field(tel_cpu, "cpuFreqMhz", &v) || json_get_field(meta_sys, "cpuFreqMhz", &v))
        append_kv_slice(out, &first, "cpuFreqMhz", v);
    if (json_get_field(tel_cpu, "cpuFeatures", &v) || json_get_field(meta_sys, "cpuFeatures", &v))
        append_kv_slice(out, &first, "cpuFeatures", v);

    append_kv_lit(out, &first, "telemetryEngine", "\"ftlc-c23-cgi\"");

    if ((slice_valid(tel_time) && json_get_field(tel_time, "timezone", &v)) || json_get_field(meta_sys, "timezone", &v))
        append_kv_slice(out, &first, "timezone", v);
    if ((slice_valid(tel_time) && json_get_field(tel_time, "localTime", &v)) || json_get_field(meta_sys, "localTime", &v))
        append_kv_slice(out, &first, "localTime", v);
    if (json_get_field(tel_cpu, "uptimeSeconds", &v) || json_get_field(meta_sys, "uptimeSeconds", &v))
        append_kv_slice(out, &first, "uptimeSeconds", v);
    if ((slice_valid(tel_therm) && json_get_field(tel_therm, "temperatureC", &v)) || json_get_field(meta_sys, "temperatureC", &v))
        append_kv_slice(out, &first, "temperatureC", v);
    if ((slice_valid(tel_therm) && json_get_field(tel_therm, "thermalZones", &v)) || json_get_field(meta_sys, "thermalZones", &v))
        append_kv_slice(out, &first, "thermalZones", v);
    if (json_get_field(tel_cpu, "cpuUsagePercent", &v) || json_get_field(meta_sys, "cpuUsagePercent", &v))
        append_kv_slice(out, &first, "cpuUsagePercent", v);
    if (json_get_field(tel_cpu, "cpuCores", &v) || json_get_field(tel_cpu, "cpuThreads", &v) || json_get_field(meta_sys, "cpuCores", &v))
        append_kv_slice(out, &first, "cpuCores", v);
    if (json_get_field(tel_cpu, "loadAverage", &v) || json_get_field(meta_sys, "loadAverage", &v))
        append_kv_slice(out, &first, "loadAverage", v);
    if (json_get_field(meta_sys, "routerIp", &v))
        append_kv_slice(out, &first, "routerIp", v);
    else
        append_kv_lit(out, &first, "routerIp", "\"192.168.1.1\"");

    buf_append_char(out, '}');
    return true;
}

static bool is_netrate_key(const char *k, size_t klen) {
    return (klen == 6  && memcmp(k, "rxMbps", 6) == 0) ||
           (klen == 6  && memcmp(k, "txMbps", 6) == 0) ||
           (klen == 5  && memcmp(k, "rxBps", 5) == 0) ||
           (klen == 5  && memcmp(k, "txBps", 5) == 0) ||
           (klen == 9  && memcmp(k, "rxTotalGb", 9) == 0) ||
           (klen == 9  && memcmp(k, "txTotalGb", 9) == 0) ||
           (klen == 9  && memcmp(k, "rxPackets", 9) == 0) ||
           (klen == 9  && memcmp(k, "txPackets", 9) == 0);
}

static void merge_single_interface(buf_t *out, slice_t iface_obj, slice_t net_rates) {
    slice_t dev_s;
    char dev_name[64];
    slice_t rate_obj = { NULL, 0 };

    if (slice_valid(net_rates) &&
        json_get_field(iface_obj, "device", &dev_s) &&
        json_slice_to_cstr(dev_s, dev_name, sizeof(dev_name))) {
        (void)json_get_field(net_rates, dev_name, &rate_obj);
    }

    if (!slice_valid(rate_obj)) {
        buf_append_n(out, iface_obj.ptr, iface_obj.len);
        return;
    }

    /* Rebuild interface object replacing only the 6 rate/counter fields */
    const char *end = iface_obj.ptr + iface_obj.len;
    const char *p = skip_ws(iface_obj.ptr, end);
    if (p >= end || *p != '{') {
        buf_append_n(out, iface_obj.ptr, iface_obj.len);
        return;
    }
    p++;

    buf_append_char(out, '{');
    bool first = true;

    for (;;) {
        p = skip_ws(p, end);
        if (p >= end || *p == '}') break;
        if (*p != '"') break;

        const char *kstart = p + 1;
        const char *kend = skip_json_string(p, end);
        if (!kend) break;
        size_t klen = (size_t)((kend - 1) - kstart);

        p = skip_ws(kend, end);
        if (p >= end || *p != ':') break;
        const char *vstart = skip_ws(p + 1, end);
        const char *vend = skip_json_value(vstart, end);
        if (!vend) break;

        if (!is_netrate_key(kstart, klen)) {
            if (!first) buf_append_char(out, ',');
            first = false;
            buf_append_n(out, kstart - 1, (size_t)(kend - (kstart - 1)));
            buf_append_char(out, ':');
            buf_append_n(out, vstart, (size_t)(vend - vstart));
        }

        p = skip_ws(vend, end);
        if (p < end && *p == ',') {
            p++;
            continue;
        }
        break;
    }

    static const char *const rate_keys[8] = {
        "rxMbps", "txMbps", "rxBps", "txBps", "rxTotalGb", "txTotalGb", "rxPackets", "txPackets"
    };
    for (int i = 0; i < 8; i++) {
        slice_t rv;
        if (json_get_field(rate_obj, rate_keys[i], &rv)) {
            append_kv_slice(out, &first, rate_keys[i], rv);
        } else {
            append_kv_lit(out, &first, rate_keys[i], "0");
        }
    }

    buf_append_char(out, '}');
}

static bool merge_interfaces_array(buf_t *out, slice_t meta_ifaces, slice_t net_rates) {
    if (!slice_valid(meta_ifaces)) return false;

    const char *end = meta_ifaces.ptr + meta_ifaces.len;
    const char *p = skip_ws(meta_ifaces.ptr, end);
    if (p >= end || *p != '[') return false;
    p++;

    buf_append_char(out, '[');
    bool first = true;
    for (;;) {
        p = skip_ws(p, end);
        if (p >= end) return false;
        if (*p == ']') break;

        const char *estart = p;
        const char *eend = skip_json_value(estart, end);
        if (!eend) return false;

        if (!first) buf_append_char(out, ',');
        first = false;
        slice_t elem = { .ptr = estart, .len = (size_t)(eend - estart) };
        if (*estart == '{') {
            merge_single_interface(out, elem, net_rates);
        } else {
            buf_append_n(out, elem.ptr, elem.len);
        }

        p = skip_ws(eend, end);
        if (p >= end) return false;
        if (*p == ',') {
            p++;
            continue;
        }
        if (*p == ']') break;
        return false;
    }

    buf_append_char(out, ']');
    return true;
}

/* =========================================================================
 * Fast-path overview builder
 * ========================================================================= */
static bool try_serve_fast_overview(void) {
    /* 1. Check freshness of /tmp/dashboard-overview-meta.json (<= 10s) */
    struct stat st;
    if (stat(OVERVIEW_META_FILE, &st) != 0 || st.st_size <= 2) {
        return false;
    }
    time_t now = time(NULL);
    if (now < st.st_mtime - 60 || (now - st.st_mtime) > META_MAX_AGE_SEC) {
        return false;
    }

    size_t meta_len = 0;
    char *meta_raw = read_entire_file(OVERVIEW_META_FILE, &meta_len);
    if (!meta_raw) {
        return false;
    }

    slice_t meta_obj;
    if (!is_json_object(meta_raw, meta_len, &meta_obj)) {
        free(meta_raw);
        return false;
    }

    /* 2. Run /usr/sbin/dashboard-telemetry (~10 ms) */
    size_t tel_len = 0;
    char *tel_raw = run_dashboard_telemetry(&tel_len);
    if (!tel_raw) {
        free(meta_raw);
        return false;
    }

    slice_t tel_obj;
    if (!is_json_object(tel_raw, tel_len, &tel_obj)) {
        free(tel_raw);
        free(meta_raw);
        return false;
    }

    /* Validate core slices before building payload */
    slice_t meta_sys, meta_ifaces;
    slice_t tel_cpu, tel_time, tel_therm, tel_mem, tel_storage, tel_rates, tel_ports, tel_ct, tel_procs;
    if (!json_get_field(meta_obj, "system", &meta_sys) ||
        !json_get_field(meta_obj, "interfaces", &meta_ifaces) ||
        !json_get_field(tel_obj, "cpu", &tel_cpu) ||
        !json_get_field(tel_obj, "memory", &tel_mem)) {
        free(tel_raw);
        free(meta_raw);
        return false;
    }
    (void)json_get_field(tel_obj, "time", &tel_time);
    (void)json_get_field(tel_obj, "thermals", &tel_therm);
    (void)json_get_field(tel_obj, "storage", &tel_storage);
    (void)json_get_field(tel_obj, "netRates", &tel_rates);
    (void)json_get_field(tel_obj, "switchPorts", &tel_ports);
    (void)json_get_field(tel_obj, "conntrack", &tel_ct);
    (void)json_get_field(tel_obj, "processes", &tel_procs);

    /* 3. Read optional live /tmp/dashboard-gps.json and /tmp/dashboard-ntp.json */
    size_t gps_len = 0, ntp_len = 0;
    char *gps_raw = read_entire_file(GPS_JSON_FILE, &gps_len);
    char *ntp_raw = read_entire_file(NTP_JSON_FILE, &ntp_len);
    slice_t gps_obj = { NULL, 0 }, ntp_obj = { NULL, 0 };
    if (gps_raw && !is_json_object(gps_raw, gps_len, &gps_obj)) {
        gps_obj.ptr = NULL;
        gps_obj.len = 0;
    }
    if (ntp_raw && !is_json_object(ntp_raw, ntp_len, &ntp_obj)) {
        ntp_obj.ptr = NULL;
        ntp_obj.len = 0;
    }

    /* 4. Assemble complete overview JSON in memory */
    buf_t out;
    buf_init(&out, meta_len + tel_len + 4096);
    buf_append_char(&out, '{');
    bool first = true;
    slice_t v;

    append_kv_lit(&out, &first, "source", "\"live\"");

    if (json_get_field(meta_obj, "isp", &v))       append_kv_slice(&out, &first, "isp", v);
    if (json_get_field(meta_obj, "ispHealth", &v)) append_kv_slice(&out, &first, "ispHealth", v);
    if (json_get_field(meta_obj, "mwan3", &v))     append_kv_slice(&out, &first, "mwan3", v);
    if (json_get_field(meta_obj, "cellular", &v))  append_kv_slice(&out, &first, "cellular", v);

    /* Merged live + static system object */
    if (!first) buf_append_char(&out, ',');
    first = false;
    buf_append(&out, "\"system\":");
    if (!merge_system_object(&out, meta_sys, tel_cpu, tel_time, tel_therm)) {
        goto fail;
    }

    /* Live memory & storage */
    append_kv_slice(&out, &first, "memory", tel_mem);
    if (slice_valid(tel_storage)) {
        append_kv_slice(&out, &first, "storage", tel_storage);
    } else if (json_get_field(meta_obj, "storage", &v)) {
        append_kv_slice(&out, &first, "storage", v);
    } else {
        append_kv_lit(&out, &first, "storage", "[]");
    }

    /* Live-rate-refreshed interfaces array */
    if (!first) buf_append_char(&out, ',');
    first = false;
    buf_append(&out, "\"interfaces\":");
    if (!merge_interfaces_array(&out, meta_ifaces, tel_rates)) {
        goto fail;
    }

    /* Live switchPorts (fallback to meta if telemetry returned empty [] on swconfig routers) */
    if (slice_valid(tel_ports) && tel_ports.len > 2) {
        append_kv_slice(&out, &first, "switchPorts", tel_ports);
    } else if (json_get_field(meta_obj, "switchPorts", &v)) {
        append_kv_slice(&out, &first, "switchPorts", v);
    } else {
        append_kv_lit(&out, &first, "switchPorts", "[]");
    }

    if (json_get_field(meta_obj, "clients", &v))             append_kv_slice(&out, &first, "clients", v);
    else                                                     append_kv_lit(&out, &first, "clients", "[]");
    if (json_get_field(meta_obj, "neighbors", &v))           append_kv_slice(&out, &first, "neighbors", v);
    else                                                     append_kv_lit(&out, &first, "neighbors", "[]");
    if (json_get_field(meta_obj, "staticLeases", &v))        append_kv_slice(&out, &first, "staticLeases", v);
    else if (json_get_field(tel_obj, "staticLeases", &v))    append_kv_slice(&out, &first, "staticLeases", v);
    else                                                     append_kv_lit(&out, &first, "staticLeases", "[]");
    if (json_get_field(meta_obj, "dhcpAccessControl", &v))   append_kv_slice(&out, &first, "dhcpAccessControl", v);
    if (json_get_field(meta_obj, "clientControlStatus", &v)) append_kv_slice(&out, &first, "clientControlStatus", v);

    /* Live processes */
    if (slice_valid(tel_procs)) {
        append_kv_slice(&out, &first, "processes", tel_procs);
    } else if (json_get_field(meta_obj, "processes", &v)) {
        append_kv_slice(&out, &first, "processes", v);
    } else {
        append_kv_lit(&out, &first, "processes", "[]");
    }

    if (json_get_field(meta_obj, "logs", &v)) append_kv_slice(&out, &first, "logs", v);
    else                                      append_kv_lit(&out, &first, "logs", "[]");

    /* Live conntrack */
    if (slice_valid(tel_ct)) {
        append_kv_slice(&out, &first, "conntrack", tel_ct);
    } else if (json_get_field(meta_obj, "conntrack", &v)) {
        append_kv_slice(&out, &first, "conntrack", v);
    }

    if (json_get_field(tel_obj, "luciPaths", &v) || json_get_field(meta_obj, "luciPaths", &v)) {
        append_kv_slice(&out, &first, "luciPaths", v);
    }

    if (json_get_field(meta_obj, "servers", &v)) append_kv_slice(&out, &first, "servers", v);
    else                                         append_kv_lit(&out, &first, "servers", "[]");
    if (json_get_field(meta_obj, "cameras", &v)) append_kv_slice(&out, &first, "cameras", v);
    else                                         append_kv_lit(&out, &first, "cameras", "[]");

    /* Live GPS & NTP snapshots (prefer live /tmp/dashboard-{gps,ntp}.json over cached meta) */
    if (slice_valid(gps_obj)) {
        append_kv_slice(&out, &first, "gps", gps_obj);
    } else if (json_get_field(meta_obj, "gps", &v)) {
        append_kv_slice(&out, &first, "gps", v);
    }

    if (slice_valid(ntp_obj)) {
        append_kv_slice(&out, &first, "ntp", ntp_obj);
    } else if (json_get_field(meta_obj, "ntp", &v)) {
        append_kv_slice(&out, &first, "ntp", v);
    }

    buf_append_char(&out, '}');

    if (out.oom) {
        goto fail;
    }

    /* 5. Emit CGI HTTP 200 response */
    fputs("Status: 200 OK\r\n"
          "Content-Type: application/json; charset=utf-8\r\n"
          "Cache-Control: no-store\r\n", stdout);
    write_cors_headers();
    fputs("\r\n", stdout);
    (void)fwrite(out.data, 1, out.len, stdout);
    fflush(stdout);

    buf_free(&out);
    free(gps_raw);
    free(ntp_raw);
    free(tel_raw);
    free(meta_raw);
    return true;

fail:
    buf_free(&out);
    free(gps_raw);
    free(ntp_raw);
    free(tel_raw);
    free(meta_raw);
    return false;
}

int main(int argc, char **argv) {
    (void)argc;
    signal(SIGPIPE, SIG_IGN);

    const char *method = getenv("REQUEST_METHOD");
    if (!method || !*method) {
        method = "GET";
    }

    /* 1. Instant CORS preflight in C (<1 ms) */
    if (strcmp(method, "OPTIONS") == 0) {
        send_options_204();
        return 0;
    }

    /* 2. Fast-path ONLY for GET ?action=overview (without force=1) */
    if (strcmp(method, "GET") == 0) {
        char action[64];
        char force[16];
        parse_query_params(getenv("QUERY_STRING"), action, sizeof(action), force, sizeof(force));

        if (strcmp(action, "overview") == 0 && strcmp(force, "1") != 0) {
            if (!verify_session()) {
                send_401_unauthorized();
                return 0;
            }
            if (try_serve_fast_overview()) {
                return 0;
            }
        }
    }

    /* 3. Transparent fallback for all other actions, POSTs, force=1, or expired meta */
    fallback_exec_lua(argv);
    return 1;
}
