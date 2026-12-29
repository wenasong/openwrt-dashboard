/*
 * dashboard-probe.c - Zero-fork C23 parallel ICMP + TCP/HTTP probe accelerator
 * Compiled with FTLC (-O3 -march=x86-64 -mno-fma -mno-avx) for OpenWrt x86_64
 * (Intel Atom C2358 Silvermont ISA safe: pure integer/SSE2, zero libm/AVX/FMA/BMI2).
 *
 * Subcommands:
 *   dashboard-probe isp <id> <label> <host> [<id2> <label2> <host2> ...]
 *   dashboard-probe ping <ip> [timeout_ms]
 *   dashboard-probe tcp-batch   (stdin lines: <id> <ip> <port> [http_path])
 *   dashboard-probe wan-sources [--force] [id:dev ...]
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <net/if.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#ifndef SO_MARK
#define SO_MARK 36
#endif
#ifndef SO_BINDTODEVICE
#define SO_BINDTODEVICE 25
#endif
#ifndef WS_SIOCGIFFLAGS
#define WS_SIOCGIFFLAGS 0x8913UL
#endif
#ifndef WS_SIOCGIFADDR
#define WS_SIOCGIFADDR 0x8915UL
#endif
#ifndef WS_IFF_UP
#define WS_IFF_UP 0x1
#endif

typedef struct {
    char ifr_name[16];
    union {
        struct sockaddr ifr_addr;
        short           ifr_flags;
        char            pad[24];
    } u;
} ws_ifreq_t;

#define WAN_SOURCES_FILE     "/tmp/dashboard-wan-sources.json"
#define WAN_ICMP_TTL_SEC     60
#define WAN_GEOIP_TTL_SEC    300
#define WAN_GEOIP_BUDGET_MS  4000
#define MAX_WAN_SOURCES      16

#define MAX_ISP_TARGETS     32
#define ISP_ROUNDS          2
#define ISP_ROUND_TIMEOUT   1000   /* ms per round */
#define ISP_ROUND_SPACING   25     /* min ms between round 0 and round 1 */

#define MAX_BATCH_TARGETS   64
#define BATCH_BUDGET_MS     1500
#define BATCH_ICMP_WAIT_MS  900
#define HTTP_MAX_BODY       32768
#define HTTP_REQ_MAX        512
#define JSON_MAX_DEPTH      32

typedef struct {
    uint8_t  type;
    uint8_t  code;
    uint16_t checksum;
    uint16_t id;
    uint16_t seq;
} icmp_hdr_t;

static int64_t now_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        return 0;
    }
    return (int64_t)ts.tv_sec * 1000000000LL + (int64_t)ts.tv_nsec;
}

static int64_t ns_to_tenths_ms(int64_t ns) {
    if (ns <= 0) {
        return 1;
    }
    int64_t tenths = (ns + 50000LL) / 100000LL;
    return tenths < 1 ? 1 : tenths;
}

static void print_tenths_ms(int64_t tenths) {
    if (tenths <= 0) {
        fputs("0", stdout);
        return;
    }
    printf("%lld.%lld", (long long)(tenths / 10), (long long)(tenths % 10));
}

static void json_print_string(const char *s) {
    putchar('"');
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
            unsigned char c = *p;
            switch (c) {
                case '"':  fputs("\\\"", stdout); break;
                case '\\': fputs("\\\\", stdout); break;
                case '\b': fputs("\\b", stdout);  break;
                case '\f': fputs("\\f", stdout);  break;
                case '\n': fputs("\\n", stdout);  break;
                case '\r': fputs("\\r", stdout);  break;
                case '\t': fputs("\\t", stdout);  break;
                default:
                    if (c < 0x20) {
                        printf("\\u%04x", (unsigned)c);
                    } else {
                        putchar((int)c);
                    }
                    break;
            }
        }
    }
    putchar('"');
}

static uint16_t icmp_checksum(const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    uint32_t sum = 0;
    while (len >= 2) {
        uint16_t word = (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
        sum += word;
        p += 2;
        len -= 2;
    }
    if (len == 1) {
        sum += (uint32_t)((uint16_t)p[0] << 8);
    }
    while (sum >> 16) {
        sum = (sum & 0xFFFFU) + (sum >> 16);
    }
    return htons((uint16_t)(~sum & 0xFFFFU));
}

static int open_icmp_socket(bool *is_dgram) {
    *is_dgram = false;
    int fd = socket(AF_INET, SOCK_RAW, IPPROTO_ICMP);
    if (fd < 0 && (errno == EPERM || errno == EACCES)) {
        fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_ICMP);
        if (fd >= 0) {
            *is_dgram = true;
        }
    }
    if (fd < 0) {
        return -1;
    }
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
    return fd;
}

static bool send_icmp_echo(int fd, uint32_t dst_addr, uint16_t id, uint16_t seq) {
    uint8_t pkt[32];
    memset(pkt, 0, sizeof(pkt));
    icmp_hdr_t *hdr = (icmp_hdr_t *)pkt;
    hdr->type = 8; /* ICMP Echo Request */
    hdr->code = 0;
    hdr->checksum = 0;
    hdr->id = htons(id);
    hdr->seq = htons(seq);
    /* Fixed recognizable payload */
    static const char payload[24] = "openwrt-dash-ftlc-probe";
    memcpy(pkt + sizeof(icmp_hdr_t), payload, sizeof(payload));
    hdr->checksum = icmp_checksum(pkt, sizeof(pkt));

    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_addr.s_addr = dst_addr;

    ssize_t sent = sendto(fd, pkt, sizeof(pkt), 0, (struct sockaddr *)&dst, sizeof(dst));
    return sent == (ssize_t)sizeof(pkt);
}

static bool recv_icmp_reply(int fd, bool is_dgram, uint16_t expected_id,
                            uint32_t *out_src_addr, uint16_t *out_seq) {
    uint8_t buf[512];
    struct sockaddr_in from;
    socklen_t fromlen = sizeof(from);
    ssize_t n = recvfrom(fd, buf, sizeof(buf), MSG_DONTWAIT,
                         (struct sockaddr *)&from, &fromlen);
    if (n <= 0) {
        return false;
    }

    size_t off = 0;
    if (!is_dgram) {
        if (n < 28) {
            return false;
        }
        uint8_t ver = (uint8_t)(buf[0] >> 4);
        size_t ihl = (size_t)(buf[0] & 0x0FU) * 4U;
        if (ver != 4 || ihl < 20 || (size_t)n < ihl + sizeof(icmp_hdr_t)) {
            return false;
        }
        off = ihl;
    } else {
        if ((size_t)n < sizeof(icmp_hdr_t)) {
            return false;
        }
    }

    const icmp_hdr_t *hdr = (const icmp_hdr_t *)(buf + off);
    if (hdr->type != 0 || hdr->code != 0) { /* ICMP Echo Reply */
        return false;
    }
    if (!is_dgram && ntohs(hdr->id) != expected_id) {
        return false;
    }
    *out_src_addr = from.sin_addr.s_addr;
    *out_seq = ntohs(hdr->seq);
    return true;
}

/* =========================================================================
 * Strict recursive-descent JSON validator (for tcp-batch HTTP body safety)
 * ========================================================================= */
typedef struct {
    const char *p;
    const char *end;
    int depth;
} json_parser_t;

static void jp_skip_ws(json_parser_t *jp) {
    while (jp->p < jp->end) {
        char c = *jp->p;
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            jp->p++;
        } else {
            break;
        }
    }
}

static bool jp_parse_value(json_parser_t *jp);

static bool jp_parse_string(json_parser_t *jp) {
    if (jp->p >= jp->end || *jp->p != '"') {
        return false;
    }
    jp->p++;
    while (jp->p < jp->end) {
        unsigned char c = (unsigned char)*jp->p++;
        if (c == '"') {
            return true;
        }
        if (c < 0x20) {
            return false;
        }
        if (c == '\\') {
            if (jp->p >= jp->end) {
                return false;
            }
            char esc = *jp->p++;
            switch (esc) {
                case '"': case '\\': case '/': case 'b':
                case 'f': case 'n':  case 'r': case 't':
                    break;
                case 'u':
                    for (int i = 0; i < 4; i++) {
                        if (jp->p >= jp->end || !isxdigit((unsigned char)*jp->p)) {
                            return false;
                        }
                        jp->p++;
                    }
                    break;
                default:
                    return false;
            }
        }
    }
    return false;
}

static bool jp_parse_number(json_parser_t *jp) {
    if (jp->p < jp->end && *jp->p == '-') {
        jp->p++;
    }
    if (jp->p >= jp->end) {
        return false;
    }
    if (*jp->p == '0') {
        jp->p++;
    } else if (*jp->p >= '1' && *jp->p <= '9') {
        while (jp->p < jp->end && *jp->p >= '0' && *jp->p <= '9') {
            jp->p++;
        }
    } else {
        return false;
    }
    if (jp->p < jp->end && *jp->p == '.') {
        jp->p++;
        if (jp->p >= jp->end || !isdigit((unsigned char)*jp->p)) {
            return false;
        }
        while (jp->p < jp->end && isdigit((unsigned char)*jp->p)) {
            jp->p++;
        }
    }
    if (jp->p < jp->end && (*jp->p == 'e' || *jp->p == 'E')) {
        jp->p++;
        if (jp->p < jp->end && (*jp->p == '+' || *jp->p == '-')) {
            jp->p++;
        }
        if (jp->p >= jp->end || !isdigit((unsigned char)*jp->p)) {
            return false;
        }
        while (jp->p < jp->end && isdigit((unsigned char)*jp->p)) {
            jp->p++;
        }
    }
    return true;
}

static bool jp_parse_array(json_parser_t *jp) {
    if (jp->depth >= JSON_MAX_DEPTH) {
        return false;
    }
    jp->depth++;
    jp->p++; /* '[' */
    jp_skip_ws(jp);
    if (jp->p < jp->end && *jp->p == ']') {
        jp->p++;
        jp->depth--;
        return true;
    }
    for (;;) {
        if (!jp_parse_value(jp)) {
            return false;
        }
        jp_skip_ws(jp);
        if (jp->p >= jp->end) {
            return false;
        }
        if (*jp->p == ']') {
            jp->p++;
            jp->depth--;
            return true;
        }
        if (*jp->p != ',') {
            return false;
        }
        jp->p++;
        jp_skip_ws(jp);
    }
}

static bool jp_parse_object(json_parser_t *jp) {
    if (jp->depth >= JSON_MAX_DEPTH) {
        return false;
    }
    jp->depth++;
    jp->p++; /* '{' */
    jp_skip_ws(jp);
    if (jp->p < jp->end && *jp->p == '}') {
        jp->p++;
        jp->depth--;
        return true;
    }
    for (;;) {
        if (!jp_parse_string(jp)) {
            return false;
        }
        jp_skip_ws(jp);
        if (jp->p >= jp->end || *jp->p != ':') {
            return false;
        }
        jp->p++;
        jp_skip_ws(jp);
        if (!jp_parse_value(jp)) {
            return false;
        }
        jp_skip_ws(jp);
        if (jp->p >= jp->end) {
            return false;
        }
        if (*jp->p == '}') {
            jp->p++;
            jp->depth--;
            return true;
        }
        if (*jp->p != ',') {
            return false;
        }
        jp->p++;
        jp_skip_ws(jp);
    }
}

static bool jp_parse_literal(json_parser_t *jp, const char *lit, size_t n) {
    if ((size_t)(jp->end - jp->p) < n) {
        return false;
    }
    if (memcmp(jp->p, lit, n) != 0) {
        return false;
    }
    jp->p += n;
    return true;
}

static bool jp_parse_value(json_parser_t *jp) {
    jp_skip_ws(jp);
    if (jp->p >= jp->end) {
        return false;
    }
    switch (*jp->p) {
        case '{': return jp_parse_object(jp);
        case '[': return jp_parse_array(jp);
        case '"': return jp_parse_string(jp);
        case 't': return jp_parse_literal(jp, "true", 4);
        case 'f': return jp_parse_literal(jp, "false", 5);
        case 'n': return jp_parse_literal(jp, "null", 4);
        default:  return jp_parse_number(jp);
    }
}

static bool is_valid_json_container(const char *buf, size_t len) {
    if (!buf || len < 2) {
        return false;
    }
    json_parser_t jp = { .p = buf, .end = buf + len, .depth = 0 };
    jp_skip_ws(&jp);
    if (jp.p >= jp.end || (*jp.p != '{' && *jp.p != '[')) {
        return false;
    }
    if (!jp_parse_value(&jp)) {
        return false;
    }
    jp_skip_ws(&jp);
    return jp.p == jp.end;
}

/* =========================================================================
 * Subcommand 1: dashboard-probe isp <id> <label> <host> ...
 * ========================================================================= */
typedef struct {
    const char *id;
    const char *label;
    const char *host;
    uint32_t    addr;
    bool        valid;
    bool        sent[ISP_ROUNDS];
    bool        got[ISP_ROUNDS];
    int64_t     sent_ns[ISP_ROUNDS];
    int64_t     rtt_ns[ISP_ROUNDS];
} isp_target_t;

static int cmd_isp(int argc, char **argv) {
    int rem = argc - 2;
    if (rem < 3 || (rem % 3) != 0) {
        fputs("[]\n", stdout);
        return 1;
    }
    int count = rem / 3;
    if (count > MAX_ISP_TARGETS) {
        count = MAX_ISP_TARGETS;
    }

    isp_target_t targets[MAX_ISP_TARGETS];
    memset(targets, 0, sizeof(targets));
    int valid_count = 0;

    for (int i = 0; i < count; i++) {
        targets[i].id = argv[2 + i * 3];
        targets[i].label = argv[2 + i * 3 + 1];
        targets[i].host = argv[2 + i * 3 + 2];
        struct in_addr in;
        if (inet_pton(AF_INET, targets[i].host, &in) == 1) {
            targets[i].addr = in.s_addr;
            targets[i].valid = true;
            valid_count++;
        }
    }

    bool is_dgram = false;
    int fd = open_icmp_socket(&is_dgram);
    uint16_t icmp_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x5A3C);

    if (fd >= 0 && valid_count > 0) {
        for (int r = 0; r < ISP_ROUNDS; r++) {
            int64_t round_start = now_ns();
            int pending = 0;

            for (int i = 0; i < count; i++) {
                if (!targets[i].valid) {
                    continue;
                }
                uint16_t seq = (uint16_t)(((unsigned)i << 4) | (unsigned)r);
                targets[i].sent_ns[r] = now_ns();
                if (send_icmp_echo(fd, targets[i].addr, icmp_id, seq)) {
                    targets[i].sent[r] = true;
                    pending++;
                }
            }

            int64_t deadline = round_start + (int64_t)ISP_ROUND_TIMEOUT * 1000000LL;
            while (pending > 0) {
                int64_t now = now_ns();
                if (now >= deadline) {
                    break;
                }
                int wait_ms = (int)((deadline - now + 999999LL) / 1000000LL);
                if (wait_ms < 1) {
                    wait_ms = 1;
                }

                struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
                int pr = poll(&pfd, 1, wait_ms);
                if (pr < 0) {
                    if (errno == EINTR) {
                        continue;
                    }
                    break;
                }
                if (pr == 0) {
                    break;
                }
                if (pfd.revents & POLLIN) {
                    uint32_t src_addr = 0;
                    uint16_t seq = 0;
                    while (recv_icmp_reply(fd, is_dgram, icmp_id, &src_addr, &seq)) {
                        int64_t recv_t = now_ns();
                        int tidx = (int)(seq >> 4);
                        int ridx = (int)(seq & 0x0F);
                        if (tidx >= 0 && tidx < count && ridx >= 0 && ridx < ISP_ROUNDS) {
                            isp_target_t *t = &targets[tidx];
                            if (t->valid && t->addr == src_addr && t->sent[ridx] && !t->got[ridx]) {
                                t->got[ridx] = true;
                                int64_t dt = recv_t - t->sent_ns[ridx];
                                t->rtt_ns[ridx] = dt > 0 ? dt : 1;
                                if (ridx == r && pending > 0) {
                                    pending--;
                                }
                            }
                        }
                    }
                }
            }

            /* Brief spacing before next round to avoid gateway ICMP rate-limit */
            if (r + 1 < ISP_ROUNDS) {
                int64_t elapsed_ms = (now_ns() - round_start) / 1000000LL;
                if (elapsed_ms < ISP_ROUND_SPACING) {
                    struct timespec sp;
                    int64_t diff_ms = ISP_ROUND_SPACING - elapsed_ms;
                    sp.tv_sec = diff_ms / 1000;
                    sp.tv_nsec = (diff_ms % 1000) * 1000000LL;
                    nanosleep(&sp, NULL);
                }
            }
        }
        close(fd);
    }

    putchar('[');
    for (int i = 0; i < count; i++) {
        isp_target_t *t = &targets[i];
        int recv_cnt = 0;
        int64_t min_ns = 0, max_ns = 0, sum_ns = 0;
        for (int r = 0; r < ISP_ROUNDS; r++) {
            if (t->got[r]) {
                int64_t v = t->rtt_ns[r];
                if (recv_cnt == 0 || v < min_ns) min_ns = v;
                if (recv_cnt == 0 || v > max_ns) max_ns = v;
                sum_ns += v;
                recv_cnt++;
            }
        }

        int loss = ((ISP_ROUNDS - recv_cnt) * 100) / ISP_ROUNDS;
        int64_t min_t = 0, max_t = 0, avg_t = 0, jit_t = 0;
        const char *status = "down";

        if (recv_cnt > 0) {
            min_t = ns_to_tenths_ms(min_ns);
            max_t = ns_to_tenths_ms(max_ns);
            avg_t = ns_to_tenths_ms(sum_ns / recv_cnt);
            jit_t = max_t >= min_t ? (max_t - min_t) : 0;
            status = (loss == 0 && avg_t < 850) ? "healthy" : "degraded";
        }

        if (i > 0) putchar(',');
        fputs("{\"id\":", stdout);
        json_print_string(t->id);
        fputs(",\"label\":", stdout);
        json_print_string(t->label);
        fputs(",\"host\":", stdout);
        json_print_string(t->host);
        fputs(",\"avgMs\":", stdout);
        print_tenths_ms(avg_t);
        fputs(",\"minMs\":", stdout);
        print_tenths_ms(min_t);
        fputs(",\"maxMs\":", stdout);
        print_tenths_ms(max_t);
        fputs(",\"jitterMs\":", stdout);
        if (recv_cnt > 0 && jit_t == 0) {
            fputs("0.0", stdout);
        } else {
            print_tenths_ms(jit_t);
        }
        printf(",\"lossPercent\":%d,\"status\":\"%s\"}", loss, status);
    }
    fputs("]\n", stdout);
    return 0;
}

/* =========================================================================
 * Subcommand 2: dashboard-probe ping <ip> [timeout_ms]
 * ========================================================================= */
static int cmd_ping(int argc, char **argv) {
    if (argc < 3) {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
        return 1;
    }

    const char *ip = argv[2];
    int timeout_ms = 1000;
    if (argc >= 4) {
        long v = strtol(argv[3], NULL, 10);
        if (v >= 50 && v <= 10000) {
            timeout_ms = (int)v;
        }
    }

    struct in_addr in;
    if (inet_pton(AF_INET, ip, &in) != 1) {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
        return 0;
    }

    bool is_dgram = false;
    int fd = open_icmp_socket(&is_dgram);
    if (fd < 0) {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
        return 0;
    }

    uint16_t icmp_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x2F91);
    uint16_t seq = 1;
    int64_t sent_t = now_ns();
    bool reachable = false;
    int64_t rtt_tenths = 0;

    if (send_icmp_echo(fd, in.s_addr, icmp_id, seq)) {
        int64_t deadline = sent_t + (int64_t)timeout_ms * 1000000LL;
        while (!reachable) {
            int64_t now = now_ns();
            if (now >= deadline) {
                break;
            }
            int wait_ms = (int)((deadline - now + 999999LL) / 1000000LL);
            if (wait_ms < 1) wait_ms = 1;

            struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
            int pr = poll(&pfd, 1, wait_ms);
            if (pr < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (pr == 0) {
                break;
            }
            if (pfd.revents & POLLIN) {
                uint32_t src_addr = 0;
                uint16_t rseq = 0;
                while (recv_icmp_reply(fd, is_dgram, icmp_id, &src_addr, &rseq)) {
                    if (src_addr == in.s_addr && rseq == seq) {
                        int64_t dt = now_ns() - sent_t;
                        rtt_tenths = ns_to_tenths_ms(dt);
                        reachable = true;
                        break;
                    }
                }
            }
        }
    }

    close(fd);
    if (reachable) {
        fputs("{\"reachable\":true,\"latencyMs\":", stdout);
        print_tenths_ms(rtt_tenths);
        fputs("}\n", stdout);
    } else {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
    }
    return 0;
}

/* =========================================================================
 * Subcommand 3: dashboard-probe tcp-batch
 * stdin lines: <id> <ip> <port> [http_path]
 * ========================================================================= */
typedef enum {
    TCP_NONE = 0,
    TCP_CONNECTING,
    TCP_HTTP_WRITE,
    TCP_HTTP_READ,
    TCP_DONE
} tcp_state_t;

typedef struct {
    int64_t     icmp_sent_ns;
    int64_t     icmp_tenths;
    int64_t     tcp_start_ns;
    int64_t     tcp_tenths;
    size_t      req_len;
    size_t      req_off;
    char       *resp_buf;
    size_t      resp_len;
    uint32_t    addr;
    int         fd;
    tcp_state_t state;
    int         http_status;
    uint16_t    port;
    bool        valid;
    bool        has_http;
    bool        icmp_sent;
    bool        icmp_ok;
    bool        tcp_open;
    char        id[64];
    char        ip[48];
    char        http_path[256];
    char        req_buf[HTTP_REQ_MAX];
} batch_target_t;

static void close_target_tcp(batch_target_t *t) {
    if (t->fd >= 0) {
        close(t->fd);
        t->fd = -1;
    }
    t->state = TCP_DONE;
}

static void start_http_write(batch_target_t *t) {
    int n = snprintf(t->req_buf, sizeof(t->req_buf),
                     "GET %s HTTP/1.0\r\nHost: %s\r\nUser-Agent: openwrt-dashboard-probe/1.0\r\nConnection: close\r\n\r\n",
                     t->http_path, t->ip);
    if (n <= 0 || (size_t)n >= sizeof(t->req_buf)) {
        close_target_tcp(t);
        return;
    }
    t->req_len = (size_t)n;
    t->req_off = 0;
    t->resp_buf = (char *)malloc(HTTP_MAX_BODY + 1);
    t->resp_len = 0;
    if (!t->resp_buf) {
        close_target_tcp(t);
        return;
    }
    t->state = TCP_HTTP_WRITE;
}

static void parse_http_response(const batch_target_t *t, int *out_status,
                                const char **out_body, size_t *out_body_len) {
    *out_status = 0;
    *out_body = NULL;
    *out_body_len = 0;
    if (!t->resp_buf || t->resp_len < 12) {
        return;
    }
    /* Match "HTTP/1.x NNN" */
    if (memcmp(t->resp_buf, "HTTP/", 5) != 0) {
        return;
    }
    const char *sp = memchr(t->resp_buf, ' ', t->resp_len > 16 ? 16 : t->resp_len);
    if (!sp || (size_t)(sp - t->resp_buf) + 4 > t->resp_len) {
        return;
    }
    while (sp < t->resp_buf + t->resp_len && *sp == ' ') sp++;
    if ((size_t)(t->resp_buf + t->resp_len - sp) < 3 ||
        !isdigit((unsigned char)sp[0]) ||
        !isdigit((unsigned char)sp[1]) ||
        !isdigit((unsigned char)sp[2])) {
        return;
    }
    int status = (sp[0] - '0') * 100 + (sp[1] - '0') * 10 + (sp[2] - '0');
    *out_status = status;

    /* Find header/body separator */
    const char *sep = NULL;
    size_t sep_len = 0;
    for (size_t i = 0; i + 3 < t->resp_len; i++) {
        if (t->resp_buf[i] == '\r' && t->resp_buf[i + 1] == '\n' &&
            t->resp_buf[i + 2] == '\r' && t->resp_buf[i + 3] == '\n') {
            sep = t->resp_buf + i;
            sep_len = 4;
            break;
        }
    }
    if (!sep) {
        for (size_t i = 0; i + 1 < t->resp_len; i++) {
            if (t->resp_buf[i] == '\n' && t->resp_buf[i + 1] == '\n') {
                sep = t->resp_buf + i;
                sep_len = 2;
                break;
            }
        }
    }
    if (!sep) {
        return;
    }

    const char *body = sep + sep_len;
    size_t blen = (size_t)((t->resp_buf + t->resp_len) - body);
    while (blen > 0 && (*body == ' ' || *body == '\t' || *body == '\r' || *body == '\n')) {
        body++;
        blen--;
    }
    while (blen > 0 && (body[blen - 1] == ' ' || body[blen - 1] == '\t' ||
                        body[blen - 1] == '\r' || body[blen - 1] == '\n')) {
        blen--;
    }
    *out_body = body;
    *out_body_len = blen;
}

static int cmd_tcp_batch(void) {
    signal(SIGPIPE, SIG_IGN);

    batch_target_t targets[MAX_BATCH_TARGETS];
    memset(targets, 0, sizeof(targets));
    for (int i = 0; i < MAX_BATCH_TARGETS; i++) {
        targets[i].fd = -1;
        targets[i].state = TCP_NONE;
    }

    char line[512];
    int count = 0;
    while (count < MAX_BATCH_TARGETS && fgets(line, sizeof(line), stdin) != NULL) {
        char *p = line;
        while (*p && isspace((unsigned char)*p)) p++;
        if (*p == '\0' || *p == '#') {
            continue;
        }

        char id[64] = {0};
        char ip[48] = {0};
        long port_l = 0;
        char path[256] = {0};
        int fields = sscanf(p, "%63s %47s %ld %255s", id, ip, &port_l, path);
        if (fields < 3) {
            continue;
        }

        batch_target_t *t = &targets[count];
        snprintf(t->id, sizeof(t->id), "%s", id);
        snprintf(t->ip, sizeof(t->ip), "%s", ip);
        if (port_l > 0 && port_l <= 65535) {
            t->port = (uint16_t)port_l;
        }
        if (fields >= 4 && path[0] == '/') {
            snprintf(t->http_path, sizeof(t->http_path), "%s", path);
            t->has_http = true;
        }

        struct in_addr in;
        if (inet_pton(AF_INET, t->ip, &in) == 1) {
            t->addr = in.s_addr;
            t->valid = true;
        }
        count++;
    }

    if (count == 0) {
        fputs("{}\n", stdout);
        return 0;
    }

    int64_t start_ns = now_ns();
    int64_t deadline_ns = start_ns + (int64_t)BATCH_BUDGET_MS * 1000000LL;
    int64_t icmp_deadline_ns = start_ns + (int64_t)BATCH_ICMP_WAIT_MS * 1000000LL;

    bool is_dgram = false;
    int icmp_fd = open_icmp_socket(&is_dgram);
    uint16_t icmp_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x7B15);

    /* Launch all ICMP + non-blocking TCP connects concurrently */
    for (int i = 0; i < count; i++) {
        batch_target_t *t = &targets[i];
        if (!t->valid) {
            t->state = TCP_DONE;
            continue;
        }

        if (icmp_fd >= 0) {
            t->icmp_sent_ns = now_ns();
            if (send_icmp_echo(icmp_fd, t->addr, icmp_id, (uint16_t)i)) {
                t->icmp_sent = true;
            }
        }

        if (t->port == 0) {
            t->state = TCP_DONE;
            continue;
        }

        int sfd = socket(AF_INET, SOCK_STREAM, 0);
        if (sfd < 0) {
            t->state = TCP_DONE;
            continue;
        }
        int fl = fcntl(sfd, F_GETFL, 0);
        if (fl >= 0) {
            (void)fcntl(sfd, F_SETFL, fl | O_NONBLOCK);
        }

        struct sockaddr_in dst;
        memset(&dst, 0, sizeof(dst));
        dst.sin_family = AF_INET;
        dst.sin_port = htons(t->port);
        dst.sin_addr.s_addr = t->addr;

        t->tcp_start_ns = now_ns();
        int rc = connect(sfd, (struct sockaddr *)&dst, sizeof(dst));
        if (rc == 0) {
            t->fd = sfd;
            t->tcp_open = true;
            t->tcp_tenths = ns_to_tenths_ms(now_ns() - t->tcp_start_ns);
            if (t->has_http) {
                start_http_write(t);
            } else {
                close_target_tcp(t);
            }
        } else if (errno == EINPROGRESS) {
            t->fd = sfd;
            t->state = TCP_CONNECTING;
        } else {
            close(sfd);
            t->state = TCP_DONE;
        }
    }

    /* Main non-blocking poll() event loop */
    struct pollfd pfds[MAX_BATCH_TARGETS + 1];
    int pfd_target_idx[MAX_BATCH_TARGETS + 1];

    for (;;) {
        int64_t now = now_ns();
        if (now >= deadline_ns) {
            break;
        }

        int nfds = 0;
        bool need_icmp = false;
        bool need_tcp = false;

        for (int i = 0; i < count; i++) {
            batch_target_t *t = &targets[i];
            if (!t->valid) continue;

            if (t->state != TCP_DONE && t->fd >= 0) {
                need_tcp = true;
                short ev = 0;
                if (t->state == TCP_CONNECTING || t->state == TCP_HTTP_WRITE) {
                    ev = POLLOUT;
                } else if (t->state == TCP_HTTP_READ) {
                    ev = POLLIN;
                }
                pfds[nfds].fd = t->fd;
                pfds[nfds].events = ev;
                pfds[nfds].revents = 0;
                pfd_target_idx[nfds] = i;
                nfds++;
            }

            /* Wait for ICMP if:
             * - ping-only target (port == 0) and no reply yet, OR
             * - TCP failed (!tcp_open) and still within ICMP wait window, OR
             * - TCP still active (collect ICMP opportunistically alongside TCP) */
            if (icmp_fd >= 0 && t->icmp_sent && !t->icmp_ok) {
                if (t->port == 0 || t->state != TCP_DONE || (!t->tcp_open && now < icmp_deadline_ns)) {
                    need_icmp = true;
                }
            }
        }

        if (!need_tcp && !need_icmp) {
            break;
        }

        int icmp_pfd_idx = -1;
        if (need_icmp && icmp_fd >= 0) {
            icmp_pfd_idx = nfds;
            pfds[nfds].fd = icmp_fd;
            pfds[nfds].events = POLLIN;
            pfds[nfds].revents = 0;
            pfd_target_idx[nfds] = -1;
            nfds++;
        }

        int64_t next_stop = deadline_ns;
        if (!need_tcp && need_icmp) {
            /* Check if any ping-only target exists; if none, cap at icmp_deadline_ns */
            bool has_ping_only = false;
            for (int i = 0; i < count; i++) {
                if (targets[i].valid && targets[i].port == 0 && targets[i].icmp_sent && !targets[i].icmp_ok) {
                    has_ping_only = true;
                    break;
                }
            }
            if (!has_ping_only && icmp_deadline_ns < next_stop) {
                next_stop = icmp_deadline_ns;
            }
        }

        int wait_ms = (int)((next_stop - now + 999999LL) / 1000000LL);
        if (wait_ms < 1) wait_ms = 1;

        int pr = poll(pfds, (nfds_t)nfds, wait_ms);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0) {
            continue;
        }

        /* Drain ICMP replies */
        if (icmp_pfd_idx >= 0 && (pfds[icmp_pfd_idx].revents & POLLIN)) {
            uint32_t src_addr = 0;
            uint16_t seq = 0;
            while (recv_icmp_reply(icmp_fd, is_dgram, icmp_id, &src_addr, &seq)) {
                int64_t recv_t = now_ns();
                int idx = (int)seq;
                if (idx >= 0 && idx < count) {
                    batch_target_t *t = &targets[idx];
                    if (t->valid && t->addr == src_addr && t->icmp_sent && !t->icmp_ok) {
                        t->icmp_ok = true;
                        t->icmp_tenths = ns_to_tenths_ms(recv_t - t->icmp_sent_ns);
                    }
                }
            }
        }

        /* Advance TCP / HTTP state machines */
        for (int k = 0; k < nfds; k++) {
            int idx = pfd_target_idx[k];
            if (idx < 0 || pfds[k].revents == 0) {
                continue;
            }
            batch_target_t *t = &targets[idx];
            short rev = pfds[k].revents;

            if (t->state == TCP_CONNECTING) {
                int err = 0;
                socklen_t errlen = sizeof(err);
                if (getsockopt(t->fd, SOL_SOCKET, SO_ERROR, &err, &errlen) < 0 || err != 0) {
                    close_target_tcp(t);
                } else {
                    t->tcp_open = true;
                    t->tcp_tenths = ns_to_tenths_ms(now_ns() - t->tcp_start_ns);
                    if (t->has_http) {
                        start_http_write(t);
                    } else {
                        close_target_tcp(t);
                    }
                }
            } else if (t->state == TCP_HTTP_WRITE) {
                if (rev & (POLLERR | POLLHUP | POLLNVAL)) {
                    close_target_tcp(t);
                    continue;
                }
                while (t->req_off < t->req_len) {
                    ssize_t w = send(t->fd, t->req_buf + t->req_off,
                                     t->req_len - t->req_off, MSG_NOSIGNAL);
                    if (w > 0) {
                        t->req_off += (size_t)w;
                    } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                        break;
                    } else {
                        close_target_tcp(t);
                        break;
                    }
                }
                if (t->state == TCP_HTTP_WRITE && t->req_off >= t->req_len) {
                    t->state = TCP_HTTP_READ;
                }
            } else if (t->state == TCP_HTTP_READ) {
                for (;;) {
                    if (t->resp_len >= HTTP_MAX_BODY) {
                        close_target_tcp(t);
                        break;
                    }
                    ssize_t r = recv(t->fd, t->resp_buf + t->resp_len,
                                     HTTP_MAX_BODY - t->resp_len, 0);
                    if (r > 0) {
                        t->resp_len += (size_t)r;
                    } else if (r == 0) {
                        close_target_tcp(t);
                        break;
                    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
                        break;
                    } else {
                        close_target_tcp(t);
                        break;
                    }
                }
            }
        }
    }

    if (icmp_fd >= 0) {
        close(icmp_fd);
    }

    putchar('{');
    for (int i = 0; i < count; i++) {
        batch_target_t *t = &targets[i];
        close_target_tcp(t);

        int http_status = 0;
        const char *body = NULL;
        size_t body_len = 0;
        bool body_is_json = false;
        if (t->has_http && t->resp_buf && t->resp_len > 0) {
            parse_http_response(t, &http_status, &body, &body_len);
            if (http_status >= 200 && http_status < 300 && body && body_len > 0) {
                body_is_json = is_valid_json_container(body, body_len);
            }
        }

        bool reachable = t->icmp_ok || t->tcp_open;
        int64_t lat_tenths = 0;
        if (t->tcp_open) {
            lat_tenths = t->tcp_tenths;
        } else if (t->icmp_ok) {
            lat_tenths = t->icmp_tenths;
        }

        if (i > 0) putchar(',');
        json_print_string(t->id);
        printf(":{\"open\":%s,\"reachable\":%s,\"latencyMs\":",
               t->tcp_open ? "true" : "false",
               reachable ? "true" : "false");
        print_tenths_ms(lat_tenths);
        fputs(",\"icmpMs\":", stdout);
        print_tenths_ms(t->icmp_ok ? t->icmp_tenths : 0);
        printf(",\"httpStatus\":%d", http_status);
        if (body_is_json) {
            fputs(",\"body\":", stdout);
            fwrite(body, 1, body_len, stdout);
        }
        putchar('}');

        free(t->resp_buf);
        t->resp_buf = NULL;
    }
    fputs("}\n", stdout);
    return 0;
}

/* =========================================================================
 * Subcommand 4: dashboard-probe wan-sources [--force] [id:dev ...]
 * Probes every online WAN interface using SO_MARK + SO_BINDTODEVICE + bind(src_ip):
 *   - Per-WAN ICMP RTT/jitter/loss to 1.1.1.1 & 1.0.0.1 (parallel across all WANs)
 *   - Per-WAN publicIp / isp / asn via http://ip-api.com/json (5 min cache)
 * Writes /tmp/dashboard-wan-sources.json atomically and prints JSON to stdout.
 * ========================================================================= */
typedef struct {
    int64_t  ip_checked_at;
    int64_t  icmp_sent_ns[4];
    int64_t  icmp_rtt_ns[4];
    int64_t  avg_tenths;
    int64_t  jitter_tenths;
    size_t   req_len;
    size_t   req_off;
    size_t   resp_len;
    uint32_t src_addr;
    int      icmp_fd;
    int      tcp_fd;
    int      tcp_state; /* 0=none, 1=conn, 2=write, 3=read, 4=done */
    int      loss_pct;
    bool     icmp_is_dgram;
    bool     up;
    bool     need_geoip;
    bool     icmp_sent[4];
    bool     icmp_got[4];
    char     id[32];
    char     dev[32];
    char     local_ip[24];
    char     public_ip[48];
    char     isp[96];
    char     asn[32];
    char     req_buf[256];
    char     resp_buf[4096];
} wan_source_t;

static char *ws_read_file(const char *path, size_t max_bytes, size_t *out_len) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    char *buf = (char *)malloc(max_bytes + 1);
    if (!buf) { close(fd); return NULL; }
    size_t total = 0;
    while (total < max_bytes) {
        ssize_t r = read(fd, buf + total, max_bytes - total);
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

static bool ws_write_atomic(const char *path, const char *data, size_t len) {
    char tmp[256];
    snprintf(tmp, sizeof(tmp), "%s.tmp.%ld", path, (long)getpid());
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0) return false;
    size_t off = 0;
    bool ok = true;
    while (off < len) {
        ssize_t w = write(fd, data + off, len - off);
        if (w < 0) {
            if (errno == EINTR) continue;
            ok = false;
            break;
        }
        off += (size_t)w;
    }
    close(fd);
    if (ok && rename(tmp, path) == 0) return true;
    unlink(tmp);
    return false;
}

static void ws_uci_token(const char *s, char *out, size_t out_sz) {
    while (*s && isspace((unsigned char)*s)) s++;
    char q = 0;
    if (*s == '\'' || *s == '"') q = *s++;
    size_t i = 0;
    while (*s && i + 1 < out_sz) {
        if (q) {
            if (*s == q) break;
        } else {
            if (isspace((unsigned char)*s) || *s == '#') break;
        }
        out[i++] = *s++;
    }
    out[i] = '\0';
}

static bool ws_json_extract_str(const char *json, const char *key, char *out, size_t out_sz) {
    out[0] = '\0';
    if (!json || !key) return false;
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *p = strstr(json, pat);
    if (!p) return false;
    p += strlen(pat);
    while (*p && isspace((unsigned char)*p)) p++;
    if (*p != ':') return false;
    p++;
    while (*p && isspace((unsigned char)*p)) p++;
    if (*p != '"') return false;
    p++;
    size_t i = 0;
    while (*p && *p != '"' && i + 1 < out_sz) {
        if (*p == '\\' && p[1]) {
            p++;
            switch (*p) {
                case 'n': out[i++] = '\n'; break;
                case 'r': out[i++] = '\r'; break;
                case 't': out[i++] = '\t'; break;
                default:  out[i++] = *p; break;
            }
            p++;
        } else {
            out[i++] = *p++;
        }
    }
    out[i] = '\0';
    return i > 0;
}

static bool ws_json_extract_i64(const char *json, const char *key, int64_t *out) {
    if (!json || !key) return false;
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *p = strstr(json, pat);
    if (!p) return false;
    p += strlen(pat);
    while (*p && isspace((unsigned char)*p)) p++;
    if (*p != ':') return false;
    p++;
    while (*p && isspace((unsigned char)*p)) p++;
    if (!isdigit((unsigned char)*p) && *p != '-') return false;
    *out = strtoll(p, NULL, 10);
    return true;
}

static bool ws_get_iface_ipv4(const char *dev, uint32_t *out_addr, char out_ip[24]) {
    out_ip[0] = '\0';
    *out_addr = 0;
    if (!dev || !dev[0] || dev[0] == '/' || dev[0] == '@') return false;
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    if (s < 0) return false;
    ws_ifreq_t ifr;
    memset(&ifr, 0, sizeof(ifr));
    snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", dev);
    if (ioctl(s, WS_SIOCGIFFLAGS, &ifr) != 0 || !(ifr.u.ifr_flags & WS_IFF_UP)) {
        close(s);
        return false;
    }
    memset(&ifr, 0, sizeof(ifr));
    snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", dev);
    if (ioctl(s, WS_SIOCGIFADDR, &ifr) != 0) {
        close(s);
        return false;
    }
    close(s);
    struct sockaddr_in *sin = (struct sockaddr_in *)&ifr.u.ifr_addr;
    *out_addr = sin->sin_addr.s_addr;
    if (*out_addr == 0) return false;
    inet_ntop(AF_INET, &sin->sin_addr, out_ip, 24);
    return out_ip[0] != '\0';
}

static void ws_bind_socket(int fd, const char *dev, uint32_t src_addr, uint32_t mmx_mask) {
    if (mmx_mask != 0) {
        (void)setsockopt(fd, SOL_SOCKET, SO_MARK, &mmx_mask, sizeof(mmx_mask));
    }
    if (dev && dev[0]) {
        (void)setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, dev, (socklen_t)(strlen(dev) + 1));
    }
    if (src_addr != 0) {
        struct sockaddr_in local;
        memset(&local, 0, sizeof(local));
        local.sin_family = AF_INET;
        local.sin_addr.s_addr = src_addr;
        (void)bind(fd, (struct sockaddr *)&local, sizeof(local));
    }
}

static void ws_discover_from_uci(wan_source_t *wans, int *wcnt, uint32_t *out_mmx_mask) {
    *out_mmx_mask = 0x3f00U;
    /* 1. Map interface -> device from /etc/config/network */
    typedef struct { char id[32]; char dev[32]; } net_dev_t;
    net_dev_t ndevs[32];
    int ncnt = 0;
    char *ncfg = ws_read_file("/etc/config/network", 65536, NULL);
    if (ncfg) {
        char cur_sec[32] = "";
        char *p = ncfg;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; } else p += strlen(p);
            while (*line && isspace((unsigned char)*line)) line++;
            if (strncmp(line, "config", 6) == 0 && isspace((unsigned char)line[6])) {
                const char *q = line + 6;
                while (*q && isspace((unsigned char)*q)) q++;
                if (strncmp(q, "interface", 9) == 0 && isspace((unsigned char)q[9])) {
                    ws_uci_token(q + 9, cur_sec, sizeof(cur_sec));
                } else {
                    cur_sec[0] = '\0';
                }
            } else if (cur_sec[0] && strncmp(line, "option", 6) == 0 && isspace((unsigned char)line[6])) {
                const char *q = line + 6;
                while (*q && isspace((unsigned char)*q)) q++;
                if ((strncmp(q, "device", 6) == 0 && isspace((unsigned char)q[6])) ||
                    (strncmp(q, "ifname", 6) == 0 && isspace((unsigned char)q[6]))) {
                    char dev[32];
                    ws_uci_token(q + 6, dev, sizeof(dev));
                    if (dev[0] && ncnt < 32) {
                        snprintf(ndevs[ncnt].id, sizeof(ndevs[ncnt].id), "%s", cur_sec);
                        snprintf(ndevs[ncnt].dev, sizeof(ndevs[ncnt].dev), "%s", dev);
                        ncnt++;
                    }
                }
            }
        }
        free(ncfg);
    }

    /* 2. Read mmx_mask + enabled IPv4 interfaces from /etc/config/mwan3 */
    char *mcfg = ws_read_file("/etc/config/mwan3", 65536, NULL);
    if (mcfg) {
        char cur_type[24] = "", cur_name[32] = "";
        bool cur_enabled = true, cur_ipv6 = false;
        char *p = mcfg;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; } else p += strlen(p);
            while (*line && isspace((unsigned char)*line)) line++;
            if (!*line || *line == '#') continue;

            if (strncmp(line, "config", 6) == 0 && isspace((unsigned char)line[6])) {
                if (strcmp(cur_type, "interface") == 0 && cur_name[0] && cur_enabled && !cur_ipv6 && *wcnt < MAX_WAN_SOURCES) {
                    bool exists = false;
                    for (int i = 0; i < *wcnt; i++) {
                        if (strcmp(wans[i].id, cur_name) == 0) { exists = true; break; }
                    }
                    if (!exists) {
                        wan_source_t *w = &wans[*wcnt];
                        memset(w, 0, sizeof(*w));
                        w->icmp_fd = -1;
                        w->tcp_fd = -1;
                        snprintf(w->id, sizeof(w->id), "%s", cur_name);
                        for (int k = 0; k < ncnt; k++) {
                            if (strcmp(ndevs[k].id, cur_name) == 0) {
                                snprintf(w->dev, sizeof(w->dev), "%s", ndevs[k].dev);
                                break;
                            }
                        }
                        if (!w->dev[0] || w->dev[0] == '/') {
                            if (strcmp(cur_name, "wan4") == 0 || strcmp(cur_name, "wwan") == 0) {
                                snprintf(w->dev, sizeof(w->dev), "wwan0");
                            }
                        }
                        (*wcnt)++;
                    }
                }
                const char *q = line + 6;
                while (*q && isspace((unsigned char)*q)) q++;
                size_t ti = 0;
                while (*q && !isspace((unsigned char)*q) && ti + 1 < sizeof(cur_type)) cur_type[ti++] = *q++;
                cur_type[ti] = '\0';
                ws_uci_token(q, cur_name, sizeof(cur_name));
                cur_enabled = true;
                cur_ipv6 = (strlen(cur_name) > 1 && cur_name[strlen(cur_name) - 1] == '6');
            } else if (strncmp(line, "option", 6) == 0 && isspace((unsigned char)line[6])) {
                const char *q = line + 6;
                while (*q && isspace((unsigned char)*q)) q++;
                char opt[32] = "", val[64] = "";
                size_t oi = 0;
                while (*q && !isspace((unsigned char)*q) && oi + 1 < sizeof(opt)) opt[oi++] = *q++;
                opt[oi] = '\0';
                ws_uci_token(q, val, sizeof(val));
                if (strcmp(cur_type, "globals") == 0 && strcmp(opt, "mmx_mask") == 0 && val[0]) {
                    unsigned long m = strtoul(val, NULL, 0);
                    if (m > 0) *out_mmx_mask = (uint32_t)m;
                } else if (strcmp(cur_type, "interface") == 0) {
                    if (strcmp(opt, "enabled") == 0) cur_enabled = (strcmp(val, "0") != 0);
                    else if (strcmp(opt, "family") == 0) cur_ipv6 = (strcmp(val, "ipv6") == 0);
                }
            }
        }
        /* Flush last section */
        if (strcmp(cur_type, "interface") == 0 && cur_name[0] && cur_enabled && !cur_ipv6 && *wcnt < MAX_WAN_SOURCES) {
            bool exists = false;
            for (int i = 0; i < *wcnt; i++) {
                if (strcmp(wans[i].id, cur_name) == 0) { exists = true; break; }
            }
            if (!exists) {
                wan_source_t *w = &wans[*wcnt];
                memset(w, 0, sizeof(*w));
                w->icmp_fd = -1;
                w->tcp_fd = -1;
                snprintf(w->id, sizeof(w->id), "%s", cur_name);
                for (int k = 0; k < ncnt; k++) {
                    if (strcmp(ndevs[k].id, cur_name) == 0) {
                        snprintf(w->dev, sizeof(w->dev), "%s", ndevs[k].dev);
                        break;
                    }
                }
                if (!w->dev[0] || w->dev[0] == '/') {
                    if (strcmp(cur_name, "wan4") == 0 || strcmp(cur_name, "wwan") == 0) {
                        snprintf(w->dev, sizeof(w->dev), "wwan0");
                    }
                }
                (*wcnt)++;
            }
        }
        free(mcfg);
    }
}

static void ws_load_cached_geoip(const char *cached_json, wan_source_t *wans, int wcnt) {
    if (!cached_json) return;
    const char *src_pos = strstr(cached_json, "\"sources\"");
    if (!src_pos) return;
    for (int i = 0; i < wcnt; i++) {
        char kpat[40];
        snprintf(kpat, sizeof(kpat), "\"%s\":{", wans[i].id);
        const char *entry = strstr(src_pos, kpat);
        if (!entry) continue;
        const char *end = strchr(entry + strlen(kpat), '}');
        if (!end) continue;
        size_t elen = (size_t)(end - entry + 1);
        char ebuf[1024];
        if (elen >= sizeof(ebuf)) elen = sizeof(ebuf) - 1;
        memcpy(ebuf, entry, elen);
        ebuf[elen] = '\0';

        char old_local[24] = "";
        ws_json_extract_str(ebuf, "localIp", old_local, sizeof(old_local));
        if (old_local[0] && strcmp(old_local, wans[i].local_ip) == 0) {
            ws_json_extract_str(ebuf, "publicIp", wans[i].public_ip, sizeof(wans[i].public_ip));
            ws_json_extract_str(ebuf, "isp", wans[i].isp, sizeof(wans[i].isp));
            ws_json_extract_str(ebuf, "asn", wans[i].asn, sizeof(wans[i].asn));
            ws_json_extract_i64(ebuf, "ipCheckedAt", &wans[i].ip_checked_at);
        }
    }
}

/* C23-safe buffer append helpers */
typedef struct {
    char  *data;
    size_t len;
    size_t cap;
} ws_buf_t;

static void wsb_reserve(ws_buf_t *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return;
    size_t nc = b->cap ? b->cap * 2 : 4096;
    while (nc < b->len + extra + 1) nc *= 2;
    char *nb = (char *)realloc(b->data, nc);
    if (!nb) _exit(1);
    b->data = nb;
    b->cap = nc;
}

static void wsb_puts(ws_buf_t *b, const char *s) {
    size_t n = strlen(s);
    wsb_reserve(b, n);
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void wsb_putc(ws_buf_t *b, char c) {
    wsb_reserve(b, 1);
    b->data[b->len++] = c;
    b->data[b->len] = '\0';
}

static void wsb_put_jstr(ws_buf_t *b, const char *s) {
    wsb_putc(b, '"');
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
            unsigned char c = *p;
            if (c == '"') wsb_puts(b, "\\\"");
            else if (c == '\\') wsb_puts(b, "\\\\");
            else if (c == '\n') wsb_puts(b, "\\n");
            else if (c == '\r') wsb_puts(b, "\\r");
            else if (c == '\t') wsb_puts(b, "\\t");
            else if (c < 0x20) {
                char e[8];
                snprintf(e, sizeof(e), "\\u%04x", (unsigned)c);
                wsb_puts(b, e);
            } else {
                wsb_putc(b, (char)c);
            }
        }
    }
    wsb_putc(b, '"');
}

/* Direct RFC 1035 UDP DNS A-record resolver (works in static ELF without glibc NSS) */
static bool ws_dns_query_server(const char *host, uint32_t ns_ip, uint32_t *out_ip) {
    uint8_t q[128];
    memset(q, 0, sizeof(q));
    uint16_t txid = (uint16_t)((getpid() & 0xFFFF) ^ 0xA519);
    q[0] = (uint8_t)(txid >> 8);
    q[1] = (uint8_t)(txid & 0xFF);
    q[2] = 0x01; /* RD=1 */
    q[5] = 0x01; /* QDCOUNT=1 */

    size_t pos = 12;
    const char *p = host;
    while (*p && pos + 6 < sizeof(q)) {
        const char *dot = strchr(p, '.');
        size_t l = dot ? (size_t)(dot - p) : strlen(p);
        if (l == 0 || l > 63 || pos + 1 + l + 5 >= sizeof(q)) return false;
        q[pos++] = (uint8_t)l;
        memcpy(q + pos, p, l);
        pos += l;
        if (!dot) break;
        p = dot + 1;
    }
    q[pos++] = 0x00; /* root label */
    q[pos++] = 0x00; q[pos++] = 0x01; /* QTYPE=A */
    q[pos++] = 0x00; q[pos++] = 0x01; /* QCLASS=IN */

    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return false;
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0) (void)fcntl(fd, F_SETFL, fl | O_NONBLOCK);

    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_port = htons(53);
    dst.sin_addr.s_addr = ns_ip;

    bool found = false;
    if (sendto(fd, q, pos, 0, (struct sockaddr *)&dst, sizeof(dst)) == (ssize_t)pos) {
        struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
        if (poll(&pfd, 1, 1200) > 0 && (pfd.revents & POLLIN)) {
            uint8_t resp[512];
            ssize_t r = recv(fd, resp, sizeof(resp), 0);
            if (r >= 12 && resp[0] == q[0] && resp[1] == q[1]) {
                uint16_t qd = (uint16_t)((resp[4] << 8) | resp[5]);
                uint16_t an = (uint16_t)((resp[6] << 8) | resp[7]);
                size_t off = 12;
                /* Skip questions */
                for (uint16_t i = 0; i < qd && off < (size_t)r; i++) {
                    while (off < (size_t)r) {
                        uint8_t len = resp[off];
                        if (len == 0) { off++; break; }
                        if ((len & 0xC0) == 0xC0) { off += 2; break; }
                        off += 1 + len;
                    }
                    off += 4; /* QTYPE + QCLASS */
                }
                /* Scan answers for TYPE=A (1), CLASS=IN (1), RDLENGTH=4 */
                for (uint16_t i = 0; i < an && off + 12 <= (size_t)r; i++) {
                    while (off < (size_t)r) {
                        uint8_t len = resp[off];
                        if (len == 0) { off++; break; }
                        if ((len & 0xC0) == 0xC0) { off += 2; break; }
                        off += 1 + len;
                    }
                    if (off + 10 > (size_t)r) break;
                    uint16_t rtype = (uint16_t)((resp[off] << 8) | resp[off + 1]);
                    uint16_t rclass = (uint16_t)((resp[off + 2] << 8) | resp[off + 3]);
                    uint16_t rdlen = (uint16_t)((resp[off + 8] << 8) | resp[off + 9]);
                    off += 10;
                    if (off + rdlen > (size_t)r) break;
                    if (rtype == 1 && rclass == 1 && rdlen == 4) {
                        memcpy(out_ip, resp + off, 4);
                        found = (*out_ip != 0);
                        break;
                    }
                    off += rdlen;
                }
            }
        }
    }
    close(fd);
    return found;
}

static uint32_t ws_resolve_ipv4(const char *host) {
    struct in_addr in;
    if (inet_pton(AF_INET, host, &in) == 1) return in.s_addr;

    struct addrinfo hints, *res = NULL;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    if (getaddrinfo(host, "80", &hints, &res) == 0 && res) {
        uint32_t ip = ((struct sockaddr_in *)res->ai_addr)->sin_addr.s_addr;
        freeaddrinfo(res);
        if (ip != 0) return ip;
    }

    /* Try nameservers from /etc/resolv.conf, then 127.0.0.1, then 1.1.1.1 */
    uint32_t servers[6];
    int scnt = 0;
    char *rc = ws_read_file("/etc/resolv.conf", 4096, NULL);
    if (rc) {
        char *p = rc;
        while (*p && scnt < 4) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; } else p += strlen(p);
            char ns[64];
            if (sscanf(line, " nameserver %63s", ns) == 1 && inet_pton(AF_INET, ns, &in) == 1) {
                servers[scnt++] = in.s_addr;
            }
        }
        free(rc);
    }
    if (inet_pton(AF_INET, "127.0.0.1", &in) == 1 && scnt < 6) servers[scnt++] = in.s_addr;
    if (inet_pton(AF_INET, "1.1.1.1", &in) == 1 && scnt < 6) servers[scnt++] = in.s_addr;

    for (int i = 0; i < scnt; i++) {
        uint32_t ip = 0;
        if (ws_dns_query_server(host, servers[i], &ip)) return ip;
    }
    return 0;
}

static int cmd_wan_sources(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);
    bool force = false;
    wan_source_t wans[MAX_WAN_SOURCES];
    int wcnt = 0;
    uint32_t mmx_mask = 0x3f00U;

    for (int i = 2; i < argc; i++) {
        if (strcmp(argv[i], "--force") == 0) {
            force = true;
            continue;
        }
        const char *colon = strchr(argv[i], ':');
        if (colon && colon > argv[i] && colon[1] && wcnt < MAX_WAN_SOURCES) {
            wan_source_t *w = &wans[wcnt++];
            memset(w, 0, sizeof(*w));
            w->icmp_fd = -1;
            w->tcp_fd = -1;
            size_t ilen = (size_t)(colon - argv[i]);
            if (ilen >= sizeof(w->id)) ilen = sizeof(w->id) - 1;
            memcpy(w->id, argv[i], ilen);
            w->id[ilen] = '\0';
            snprintf(w->dev, sizeof(w->dev), "%s", colon + 1);
        }
    }

    /* Return cached file directly if fresh (< WAN_ICMP_TTL_SEC) and not --force */
    time_t now_s = time(NULL);
    size_t cached_len = 0;
    char *cached_raw = ws_read_file(WAN_SOURCES_FILE, 65536, &cached_len);
    if (!force && cached_raw && cached_len > 2) {
        struct stat st;
        if (stat(WAN_SOURCES_FILE, &st) == 0 && now_s >= st.st_mtime && (now_s - st.st_mtime) < WAN_ICMP_TTL_SEC) {
            fwrite(cached_raw, 1, cached_len, stdout);
            if (cached_raw[cached_len - 1] != '\n') putchar('\n');
            free(cached_raw);
            return 0;
        }
    }

    /* Also discover any additional mwan3 interfaces + mmx_mask from UCI */
    ws_discover_from_uci(wans, &wcnt, &mmx_mask);

    /* Resolve local IPv4 & UP status for each WAN */
    int up_cnt = 0;
    for (int i = 0; i < wcnt; i++) {
        wans[i].up = ws_get_iface_ipv4(wans[i].dev, &wans[i].src_addr, wans[i].local_ip);
        if (wans[i].up) up_cnt++;
    }

    /* Reuse cached publicIp/isp/asn if < 5 min old and local IP unchanged */
    if (cached_raw) {
        ws_load_cached_geoip(cached_raw, wans, wcnt);
        free(cached_raw);
        cached_raw = NULL;
    }

    int geoip_needed = 0;
    for (int i = 0; i < wcnt; i++) {
        if (!wans[i].up) continue;
        if (force || !wans[i].public_ip[0] || !wans[i].isp[0] ||
            (now_s - wans[i].ip_checked_at) >= WAN_GEOIP_TTL_SEC) {
            wans[i].need_geoip = true;
            geoip_needed++;
        }
    }

    /* 1. Per-WAN parallel ICMP RTT/jitter/loss probe (2 targets x 2 rounds = 4 pings/WAN) */
    if (up_cnt > 0) {
        uint32_t probe_ips[2];
        struct in_addr tmp_in;
        inet_pton(AF_INET, "1.1.1.1", &tmp_in); probe_ips[0] = tmp_in.s_addr;
        inet_pton(AF_INET, "1.0.0.1", &tmp_in); probe_ips[1] = tmp_in.s_addr;

        uint16_t base_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x4E2B);
        for (int i = 0; i < wcnt; i++) {
            if (!wans[i].up) continue;
            wans[i].icmp_fd = open_icmp_socket(&wans[i].icmp_is_dgram);
            if (wans[i].icmp_fd >= 0) {
                ws_bind_socket(wans[i].icmp_fd, wans[i].dev, wans[i].src_addr, mmx_mask);
            }
        }

        for (int r = 0; r < 2; r++) {
            int64_t rstart = now_ns();
            int pending = 0;
            for (int i = 0; i < wcnt; i++) {
                if (!wans[i].up || wans[i].icmp_fd < 0) continue;
                uint16_t wid = (uint16_t)(base_id + (uint16_t)i);
                for (int t = 0; t < 2; t++) {
                    int slot = r * 2 + t;
                    uint16_t seq = (uint16_t)(slot + 1);
                    wans[i].icmp_sent_ns[slot] = now_ns();
                    if (send_icmp_echo(wans[i].icmp_fd, probe_ips[t], wid, seq)) {
                        wans[i].icmp_sent[slot] = true;
                        pending++;
                    }
                }
            }

            int64_t deadline = rstart + 900LL * 1000000LL;
            while (pending > 0) {
                int64_t now = now_ns();
                if (now >= deadline) break;
                struct pollfd pfds[MAX_WAN_SOURCES];
                int pmap[MAX_WAN_SOURCES];
                int nfds = 0;
                for (int i = 0; i < wcnt; i++) {
                    if (wans[i].up && wans[i].icmp_fd >= 0) {
                        pfds[nfds].fd = wans[i].icmp_fd;
                        pfds[nfds].events = POLLIN;
                        pfds[nfds].revents = 0;
                        pmap[nfds] = i;
                        nfds++;
                    }
                }
                if (nfds == 0) break;
                int wait_ms = (int)((deadline - now + 999999LL) / 1000000LL);
                if (wait_ms < 1) wait_ms = 1;
                int pr = poll(pfds, (nfds_t)nfds, wait_ms);
                if (pr <= 0) {
                    if (pr < 0 && errno == EINTR) continue;
                    break;
                }
                for (int k = 0; k < nfds; k++) {
                    if (!(pfds[k].revents & POLLIN)) continue;
                    int idx = pmap[k];
                    uint16_t wid = (uint16_t)(base_id + (uint16_t)idx);
                    uint32_t saddr = 0;
                    uint16_t rseq = 0;
                    while (recv_icmp_reply(wans[idx].icmp_fd, wans[idx].icmp_is_dgram, wid, &saddr, &rseq)) {
                        int64_t rt = now_ns();
                        int slot = (int)rseq - 1;
                        if (slot >= 0 && slot < 4 && wans[idx].icmp_sent[slot] && !wans[idx].icmp_got[slot]) {
                            wans[idx].icmp_got[slot] = true;
                            int64_t dt = rt - wans[idx].icmp_sent_ns[slot];
                            wans[idx].icmp_rtt_ns[slot] = dt > 0 ? dt : 1;
                            if (slot / 2 == r && pending > 0) pending--;
                        }
                    }
                }
            }
            if (r == 0) {
                struct timespec sp = { .tv_sec = 0, .tv_nsec = 25000000LL };
                nanosleep(&sp, NULL);
            }
        }

        for (int i = 0; i < wcnt; i++) {
            if (wans[i].icmp_fd >= 0) { close(wans[i].icmp_fd); wans[i].icmp_fd = -1; }
            if (!wans[i].up) continue;
            int got = 0;
            int64_t min_ns = 0, max_ns = 0, sum_ns = 0;
            for (int s = 0; s < 4; s++) {
                if (wans[i].icmp_got[s]) {
                    int64_t v = wans[i].icmp_rtt_ns[s];
                    if (got == 0 || v < min_ns) min_ns = v;
                    if (got == 0 || v > max_ns) max_ns = v;
                    sum_ns += v;
                    got++;
                }
            }
            wans[i].loss_pct = ((4 - got) * 100) / 4;
            if (got > 0) {
                int64_t min_t = ns_to_tenths_ms(min_ns);
                int64_t max_t = ns_to_tenths_ms(max_ns);
                wans[i].avg_tenths = ns_to_tenths_ms(sum_ns / got);
                wans[i].jitter_tenths = (max_t >= min_t) ? (max_t - min_t) : 0;
            }
        }
    }

    /* 2. Per-WAN parallel GeoIP HTTP lookup via http://ip-api.com/json (SO_MARK + SO_BINDTODEVICE) */
    if (geoip_needed > 0) {
        uint32_t api_ip = ws_resolve_ipv4("ip-api.com");

        if (api_ip != 0) {
            static const char http_req[] =
                "GET /json?fields=status,isp,org,as,query HTTP/1.0\r\n"
                "Host: ip-api.com\r\n"
                "User-Agent: openwrt-dashboard-probe/1.0\r\n"
                "Connection: close\r\n\r\n";

            int active_tcp = 0;
            for (int i = 0; i < wcnt; i++) {
                if (!wans[i].up || !wans[i].need_geoip) continue;
                int sfd = socket(AF_INET, SOCK_STREAM, 0);
                if (sfd < 0) continue;
                int fl = fcntl(sfd, F_GETFL, 0);
                if (fl >= 0) (void)fcntl(sfd, F_SETFL, fl | O_NONBLOCK);
                ws_bind_socket(sfd, wans[i].dev, wans[i].src_addr, mmx_mask);

                snprintf(wans[i].req_buf, sizeof(wans[i].req_buf), "%s", http_req);
                wans[i].req_len = strlen(wans[i].req_buf);
                wans[i].req_off = 0;
                wans[i].resp_len = 0;

                struct sockaddr_in dst;
                memset(&dst, 0, sizeof(dst));
                dst.sin_family = AF_INET;
                dst.sin_port = htons(80);
                dst.sin_addr.s_addr = api_ip;

                int rc = connect(sfd, (struct sockaddr *)&dst, sizeof(dst));
                if (rc == 0) {
                    wans[i].tcp_fd = sfd;
                    wans[i].tcp_state = 2;
                    active_tcp++;
                } else if (errno == EINPROGRESS) {
                    wans[i].tcp_fd = sfd;
                    wans[i].tcp_state = 1;
                    active_tcp++;
                } else {
                    close(sfd);
                }
            }

            int64_t deadline = now_ns() + (int64_t)WAN_GEOIP_BUDGET_MS * 1000000LL;
            while (active_tcp > 0) {
                int64_t now = now_ns();
                if (now >= deadline) break;
                struct pollfd pfds[MAX_WAN_SOURCES];
                int pmap[MAX_WAN_SOURCES];
                int nfds = 0;
                for (int i = 0; i < wcnt; i++) {
                    if (wans[i].tcp_fd >= 0 && wans[i].tcp_state >= 1 && wans[i].tcp_state <= 3) {
                        pfds[nfds].fd = wans[i].tcp_fd;
                        pfds[nfds].events = (wans[i].tcp_state == 3) ? POLLIN : POLLOUT;
                        pfds[nfds].revents = 0;
                        pmap[nfds] = i;
                        nfds++;
                    }
                }
                if (nfds == 0) break;
                int wait_ms = (int)((deadline - now + 999999LL) / 1000000LL);
                if (wait_ms < 1) wait_ms = 1;
                int pr = poll(pfds, (nfds_t)nfds, wait_ms);
                if (pr <= 0) {
                    if (pr < 0 && errno == EINTR) continue;
                    break;
                }
                for (int k = 0; k < nfds; k++) {
                    if (!pfds[k].revents) continue;
                    wan_source_t *w = &wans[pmap[k]];
                    if (w->tcp_state == 1) {
                        int err = 0;
                        socklen_t el = sizeof(err);
                        if (getsockopt(w->tcp_fd, SOL_SOCKET, SO_ERROR, &err, &el) < 0 || err != 0) {
                            close(w->tcp_fd); w->tcp_fd = -1; w->tcp_state = 4; active_tcp--;
                        } else {
                            w->tcp_state = 2;
                        }
                    } else if (w->tcp_state == 2) {
                        while (w->req_off < w->req_len) {
                            ssize_t wr = send(w->tcp_fd, w->req_buf + w->req_off, w->req_len - w->req_off, MSG_NOSIGNAL);
                            if (wr > 0) w->req_off += (size_t)wr;
                            else if (wr < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
                            else { close(w->tcp_fd); w->tcp_fd = -1; w->tcp_state = 4; active_tcp--; break; }
                        }
                        if (w->tcp_state == 2 && w->req_off >= w->req_len) w->tcp_state = 3;
                    } else if (w->tcp_state == 3) {
                        for (;;) {
                            if (w->resp_len + 1 >= sizeof(w->resp_buf)) {
                                close(w->tcp_fd); w->tcp_fd = -1; w->tcp_state = 4; active_tcp--; break;
                            }
                            ssize_t rr = recv(w->tcp_fd, w->resp_buf + w->resp_len, sizeof(w->resp_buf) - 1 - w->resp_len, 0);
                            if (rr > 0) w->resp_len += (size_t)rr;
                            else if (rr == 0) { close(w->tcp_fd); w->tcp_fd = -1; w->tcp_state = 4; active_tcp--; break; }
                            else if (errno == EAGAIN || errno == EWOULDBLOCK) break;
                            else { close(w->tcp_fd); w->tcp_fd = -1; w->tcp_state = 4; active_tcp--; break; }
                        }
                    }
                }
            }

            for (int i = 0; i < wcnt; i++) {
                if (wans[i].tcp_fd >= 0) { close(wans[i].tcp_fd); wans[i].tcp_fd = -1; }
                if (!wans[i].up || !wans[i].need_geoip || wans[i].resp_len < 16) continue;
                wans[i].resp_buf[wans[i].resp_len] = '\0';
                const char *body = strstr(wans[i].resp_buf, "\r\n\r\n");
                if (body) body += 4;
                else {
                    body = strstr(wans[i].resp_buf, "\n\n");
                    if (body) body += 2;
                }
                if (!body) continue;
                char qip[48] = "", isp[96] = "", org[96] = "", as_raw[96] = "";
                if (ws_json_extract_str(body, "query", qip, sizeof(qip))) {
                    snprintf(wans[i].public_ip, sizeof(wans[i].public_ip), "%s", qip);
                    ws_json_extract_str(body, "isp", isp, sizeof(isp));
                    ws_json_extract_str(body, "org", org, sizeof(org));
                    snprintf(wans[i].isp, sizeof(wans[i].isp), "%s", isp[0] ? isp : (org[0] ? org : ""));
                    if (ws_json_extract_str(body, "as", as_raw, sizeof(as_raw))) {
                        char *sp = strchr(as_raw, ' ');
                        if (sp) *sp = '\0';
                        snprintf(wans[i].asn, sizeof(wans[i].asn), "%s", as_raw);
                    }
                    wans[i].ip_checked_at = (int64_t)now_s;
                }
            }
        }
    }

    /* 3. Build JSON, write atomically to /tmp/dashboard-wan-sources.json, emit to stdout */
    ws_buf_t out = { .data = (char *)malloc(4096), .len = 0, .cap = 4096 };
    if (!out.data) return 1;
    out.data[0] = '\0';

    char numbuf[128];
    snprintf(numbuf, sizeof(numbuf), "{\"updatedAt\":%lld,\"sources\":{", (long long)now_s);
    wsb_puts(&out, numbuf);

    int emitted = 0;
    for (int i = 0; i < wcnt; i++) {
        if (!wans[i].up) continue;
        if (emitted > 0) wsb_putc(&out, ',');
        wsb_put_jstr(&out, wans[i].id);
        wsb_puts(&out, ":{\"device\":");   wsb_put_jstr(&out, wans[i].dev);
        wsb_puts(&out, ",\"localIp\":");   wsb_put_jstr(&out, wans[i].local_ip);
        wsb_puts(&out, ",\"publicIp\":");  wsb_put_jstr(&out, wans[i].public_ip);
        wsb_puts(&out, ",\"isp\":");       wsb_put_jstr(&out, wans[i].isp);
        wsb_puts(&out, ",\"asn\":");       wsb_put_jstr(&out, wans[i].asn);

        snprintf(numbuf, sizeof(numbuf), ",\"latencyMs\":%lld.%lld,\"jitterMs\":%lld.%lld,\"lossPct\":%d,\"ipCheckedAt\":%lld}",
                 (long long)(wans[i].avg_tenths / 10), (long long)(wans[i].avg_tenths % 10),
                 (long long)(wans[i].jitter_tenths / 10), (long long)(wans[i].jitter_tenths % 10),
                 wans[i].loss_pct, (long long)wans[i].ip_checked_at);
        wsb_puts(&out, numbuf);
        emitted++;
    }
    wsb_puts(&out, "}}\n");

    ws_write_atomic(WAN_SOURCES_FILE, out.data, out.len);
    fwrite(out.data, 1, out.len, stdout);
    free(out.data);
    return 0;
}

static void print_usage(void) {
    fputs(
        "Usage:\n"
        "  dashboard-probe isp <id> <label> <host> [<id2> <label2> <host2> ...]\n"
        "  dashboard-probe ping <ip> [timeout_ms]\n"
        "  dashboard-probe tcp-batch   (stdin lines: <id> <ip> <port> [http_path])\n"
        "  dashboard-probe wan-sources [--force] [id:dev ...]\n",
        stderr
    );
}

int main(int argc, char **argv) {
    if (argc < 2) {
        print_usage();
        return 1;
    }
    if (strcmp(argv[1], "isp") == 0) {
        return cmd_isp(argc, argv);
    }
    if (strcmp(argv[1], "ping") == 0) {
        return cmd_ping(argc, argv);
    }
    if (strcmp(argv[1], "tcp-batch") == 0) {
        return cmd_tcp_batch();
    }
    if (strcmp(argv[1], "wan-sources") == 0) {
        return cmd_wan_sources(argc, argv);
    }
    print_usage();
    return 1;
}
